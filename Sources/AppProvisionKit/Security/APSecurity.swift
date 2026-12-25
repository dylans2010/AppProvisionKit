import Foundation
import CryptoKit

/// An optional integrity provider, for example a wrapper around App Attest.
/// The SDK never requires integrity attestation on unsupported platforms.
public protocol APIntegrityProviding: Sendable {
    /// Returns an opaque integrity token to include in redemption requests, or nil when unavailable.
    func integrityToken(for applicationID: String, installationID: String) async throws -> String?
}

/// Integrity validation for local application facts.
public struct APIntegrityValidator: Sendable {
    public init() {}

    /// Checks that the running bundle identifier matches the configuration when one is present.
    public func validate(configuration: APConfiguration, currentBundleIdentifier: String?) throws {
        guard let currentBundleIdentifier, !currentBundleIdentifier.isEmpty else { return }
        if currentBundleIdentifier != configuration.bundleIdentifier {
            throw APError.security(.bundleIdentifierMismatch(expected: configuration.bundleIdentifier, actual: currentBundleIdentifier))
        }
    }

    /// Asks an optional integrity provider for a token. Returns nil when no provider is configured.
    public func integrityToken(
        configuration: APConfiguration,
        installationID: String
    ) async throws -> String? {
        guard let provider = configuration.integrityProvider else { return nil }
        do {
            return try await provider.integrityToken(for: configuration.applicationID, installationID: installationID)
        } catch {
            throw APError.security(.integrityFailure(error.localizedDescription))
        }
    }
}

/// Configuration for the security engine.
public struct APSecurityConfiguration: Sendable, Equatable {
    /// Trusted keys indexed by key identifier.
    public let trustedKeys: [String: APTrustedSigningKey]
    /// Clock leeway when checking `issuedAt` timestamps.
    public let clockSkewSeconds: TimeInterval

    public init(trustedKeys: [APTrustedSigningKey], clockSkewSeconds: TimeInterval = 60) {
        var map: [String: APTrustedSigningKey] = [:]
        for key in trustedKeys { map[key.keyID] = key }
        self.trustedKeys = map
        self.clockSkewSeconds = clockSkewSeconds
    }
}

/// Wraps ECDSA P-256 raw signature verification (JWS ES256).
public struct APSignatureVerifier: Sendable {
    public init() {}

    /// Verifies a JWS ES256 signature over the signing input (`header.payload`).
    public func verify(signingInput: Data, signature: Data, publicKey: P256.Signing.PublicKey) throws {
        guard let sig = try? P256.Signing.ECDSASignature(rawRepresentation: signature) else {
            throw APSecurityError.signatureInvalid
        }
        guard publicKey.isValidSignature(sig, for: signingInput) else {
            throw APSecurityError.signatureInvalid
        }
    }
}

/// A verified authorization token with its decoded claims.
public struct APAuthorizationToken: Sendable, Equatable {
    /// The compact JWS serialization.
    public let rawValue: String
    /// The verified claims.
    public let claims: APAuthorizationClaims
    /// The signing key identifier from the header.
    public let keyID: String

    public init(rawValue: String, claims: APAuthorizationClaims, keyID: String) {
        self.rawValue = rawValue
        self.claims = claims
        self.keyID = keyID
    }
}

/// The claims carried in a signed authorization token.
public struct APAuthorizationClaims: Codable, Sendable, Equatable {
    public let typ: String
    public let applicationID: String
    public let environment: APEnvironment
    public let authorizationID: String
    public let sessionID: String
    public let installationID: String?
    public let deviceBound: Bool
    public let issuedAt: Date
    public let expiresAt: Date
    public let policyRevision: Int
    public let authorizationGeneration: Int

    public init(
        applicationID: String,
        environment: APEnvironment,
        authorizationID: String,
        sessionID: String,
        installationID: String?,
        deviceBound: Bool,
        issuedAt: Date,
        expiresAt: Date,
        policyRevision: Int,
        authorizationGeneration: Int
    ) {
        self.typ = "ap-authorization"
        self.applicationID = applicationID
        self.environment = environment
        self.authorizationID = authorizationID
        self.sessionID = sessionID
        self.installationID = installationID
        self.deviceBound = deviceBound
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.policyRevision = policyRevision
        self.authorizationGeneration = authorizationGeneration
    }

    enum CodingKeys: String, CodingKey {
        case typ, applicationID, environment, authorizationID, sessionID, installationID
        case deviceBound, issuedAt, expiresAt, policyRevision, authorizationGeneration
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        typ = try container.decode(String.self, forKey: .typ)
        applicationID = try container.decode(String.self, forKey: .applicationID)
        environment = try container.decode(APEnvironment.self, forKey: .environment)
        authorizationID = try container.decode(String.self, forKey: .authorizationID)
        sessionID = try container.decode(String.self, forKey: .sessionID)
        installationID = try container.decodeIfPresent(String.self, forKey: .installationID)
        deviceBound = try container.decode(Bool.self, forKey: .deviceBound)
        issuedAt = Date(timeIntervalSince1970: try container.decode(Double.self, forKey: .issuedAt))
        expiresAt = Date(timeIntervalSince1970: try container.decode(Double.self, forKey: .expiresAt))
        policyRevision = try container.decode(Int.self, forKey: .policyRevision)
        authorizationGeneration = try container.decode(Int.self, forKey: .authorizationGeneration)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(typ, forKey: .typ)
        try container.encode(applicationID, forKey: .applicationID)
        try container.encode(environment, forKey: .environment)
        try container.encode(authorizationID, forKey: .authorizationID)
        try container.encode(sessionID, forKey: .sessionID)
        try container.encodeIfPresent(installationID, forKey: .installationID)
        try container.encode(deviceBound, forKey: .deviceBound)
        try container.encode(issuedAt.timeIntervalSince1970, forKey: .issuedAt)
        try container.encode(expiresAt.timeIntervalSince1970, forKey: .expiresAt)
        try container.encode(policyRevision, forKey: .policyRevision)
        try container.encode(authorizationGeneration, forKey: .authorizationGeneration)
    }
}

/// A verified, signed policy and its metadata.
public struct APSignedPolicy: Sendable, Equatable {
    public let token: String
    public let policy: APAccessPolicy
    public let issuedAt: Date
    public let expiresAt: Date
    public let keyID: String

    public init(token: String, policy: APAccessPolicy, issuedAt: Date, expiresAt: Date, keyID: String) {
        self.token = token
        self.policy = policy
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.keyID = keyID
    }
}

/// Token header shared by authorization and policy tokens.
public struct APTokenHeader: Codable, Sendable, Equatable {
    public let alg: String
    public let kid: String
    public let typ: String?
}

/// The payload of a signed policy token.
public struct APPolicyTokenClaims: Codable, Sendable, Equatable {
    public let typ: String
    public let applicationID: String
    public let environment: APEnvironment
    public let issuedAt: Date
    public let expiresAt: Date
    public let policy: APAccessPolicy

    public init(applicationID: String, environment: APEnvironment, issuedAt: Date, expiresAt: Date, policy: APAccessPolicy) {
        self.typ = "ap-policy"
        self.applicationID = applicationID
        self.environment = environment
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.policy = policy
    }

    enum CodingKeys: String, CodingKey {
        case typ, applicationID, environment, issuedAt, expiresAt, policy
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        typ = try container.decode(String.self, forKey: .typ)
        applicationID = try container.decode(String.self, forKey: .applicationID)
        environment = try container.decode(APEnvironment.self, forKey: .environment)
        issuedAt = Date(timeIntervalSince1970: try container.decode(Double.self, forKey: .issuedAt))
        expiresAt = Date(timeIntervalSince1970: try container.decode(Double.self, forKey: .expiresAt))
        policy = try container.decode(APAccessPolicy.self, forKey: .policy)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(typ, forKey: .typ)
        try container.encode(applicationID, forKey: .applicationID)
        try container.encode(environment, forKey: .environment)
        try container.encode(issuedAt.timeIntervalSince1970, forKey: .issuedAt)
        try container.encode(expiresAt.timeIntervalSince1970, forKey: .expiresAt)
        try container.encode(policy, forKey: .policy)
    }
}

/// Verifies signed authorization and policy tokens using trusted P-256 public keys.
public struct APTokenVerifier: Sendable {
    private let keys: [String: P256.Signing.PublicKey]
    private let signatureVerifier = APSignatureVerifier()
    private let clockSkewSeconds: TimeInterval

    public init(configuration: APSecurityConfiguration) throws {
        var decoded: [String: P256.Signing.PublicKey] = [:]
        for (keyID, key) in configuration.trustedKeys {
            do {
                decoded[keyID] = try key.decodedKey()
            } catch {
                throw APError.configuration(.invalidSigningKey(keyID))
            }
        }
        self.keys = decoded
        self.clockSkewSeconds = configuration.clockSkewSeconds
    }

    private func decodeSegments(_ raw: String) throws -> (APTokenHeader, Data, Data, Data) {
        let segments = raw.split(separator: ".", omittingEmptySubsequences: false)
        guard segments.count == 3 else { throw APSecurityError.tokenMalformed }
        guard let headerData = APBase64URL.decode(String(segments[0])),
              let payloadData = APBase64URL.decode(String(segments[1])),
              let signatureData = APBase64URL.decode(String(segments[2]))
        else {
            throw APSecurityError.tokenMalformed
        }
        let header: APTokenHeader
        do {
            header = try APJSON.decoder.decode(APTokenHeader.self, from: headerData)
        } catch {
            throw APSecurityError.tokenMalformed
        }
        guard header.alg == "ES256" else {
            throw APSecurityError.unsupportedAlgorithm(header.alg)
        }
        guard let key = keys[header.kid] else {
            throw APSecurityError.missingSigningKey(header.kid)
        }
        let signingInput = Data("\(segments[0]).\(segments[1])".utf8)
        try signatureVerifier.verify(signingInput: signingInput, signature: signatureData, publicKey: key)
        return (header, payloadData, signatureData, signingInput)
    }

    /// Verifies the ES256 signature of a signed payload with any token type and
    /// returns the decoded payload plus header. Callers validate type,
    /// application, environment, and time claims.
    public func verifySignedPayload<T: Decodable>(_ raw: String, as type: T.Type) throws -> (header: APTokenHeader, payload: T) {
        let (header, payloadData, _, _) = try decodeSegments(raw)
        let payload: T
        do {
            payload = try APJSON.decoder.decode(T.self, from: payloadData)
        } catch {
            throw APSecurityError.tokenMalformed
        }
        return (header, payload)
    }

    /// Verifies an authorization token and validates its time and binding claims.
    public func verifyAuthorizationToken(
        _ raw: String,
        configuration: APConfiguration,
        installationID: String?,
        now: Date,
        allowExpired: Bool = false
    ) throws -> APAuthorizationToken {
        let (header, payloadData, _, _) = try decodeSegments(raw)
        let claims: APAuthorizationClaims
        do {
            claims = try APJSON.decoder.decode(APAuthorizationClaims.self, from: payloadData)
        } catch {
            throw APSecurityError.tokenMalformed
        }
        guard claims.typ == "ap-authorization" else { throw APSecurityError.unexpectedTokenType }
        guard claims.applicationID == configuration.applicationID else {
            throw APSecurityError.applicationMismatch
        }
        guard claims.environment == configuration.environment else {
            throw APSecurityError.environmentMismatch
        }
        if claims.issuedAt.timeIntervalSince(now) > clockSkewSeconds {
            throw APSecurityError.tokenNotYetValid
        }
        if !allowExpired && claims.expiresAt <= now {
            throw APSecurityError.tokenExpired
        }
        if claims.deviceBound {
            guard let installationID, let bound = claims.installationID, bound == installationID else {
                throw APSecurityError.deviceMismatch
            }
        }
        return APAuthorizationToken(rawValue: raw, claims: claims, keyID: header.kid)
    }

    /// Verifies a policy token and validates its time and application binding.
    public func verifyPolicyToken(
        _ raw: String,
        configuration: APConfiguration,
        now: Date,
        allowExpired: Bool = false
    ) throws -> APSignedPolicy {
        let (header, payloadData, _, _) = try decodeSegments(raw)
        let claims: APPolicyTokenClaims
        do {
            claims = try APJSON.decoder.decode(APPolicyTokenClaims.self, from: payloadData)
        } catch {
            throw APSecurityError.tokenMalformed
        }
        guard claims.typ == "ap-policy" else { throw APSecurityError.unexpectedTokenType }
        guard claims.applicationID == configuration.applicationID,
              claims.policy.applicationID == configuration.applicationID
        else {
            throw APSecurityError.applicationMismatch
        }
        guard claims.environment == configuration.environment,
              claims.policy.environment == configuration.environment
        else {
            throw APSecurityError.environmentMismatch
        }
        guard claims.issuedAt.timeIntervalSince(now) <= clockSkewSeconds else {
            throw APSecurityError.tokenNotYetValid
        }
        if !allowExpired && claims.expiresAt <= now {
            throw APSecurityError.tokenExpired
        }
        do {
            try claims.policy.validate()
        } catch {
            throw APError.policy(.invalidPolicy(String(describing: error)))
        }
        return APSignedPolicy(
            token: raw,
            policy: claims.policy,
            issuedAt: claims.issuedAt,
            expiresAt: claims.expiresAt,
            keyID: header.kid
        )
    }
}

/// Coordinates token verification, policy verification, and binding validation.
public struct APSecurityEngine: Sendable {
    public let verifier: APTokenVerifier
    public let integrityValidator: APIntegrityValidator

    public init(configuration: APConfiguration) throws {
        let securityConfiguration = APSecurityConfiguration(trustedKeys: configuration.trustedSigningKeys)
        self.verifier = try APTokenVerifier(configuration: securityConfiguration)
        self.integrityValidator = APIntegrityValidator()
    }

    /// Verifies an authorization token for this configuration and installation.
    public func verifyAuthorization(
        token: String,
        configuration: APConfiguration,
        installationID: String?,
        now: Date,
        allowExpired: Bool = false
    ) throws -> APAuthorizationToken {
        do {
            return try verifier.verifyAuthorizationToken(
                token,
                configuration: configuration,
                installationID: installationID,
                now: now,
                allowExpired: allowExpired
            )
        } catch let error as APSecurityError {
            throw APError.security(error)
        }
    }

    /// Verifies a policy token for this configuration.
    public func verifyPolicy(token: String, configuration: APConfiguration, now: Date, allowExpired: Bool = false) throws -> APSignedPolicy {
        do {
            return try verifier.verifyPolicyToken(token, configuration: configuration, now: now, allowExpired: allowExpired)
        } catch let error as APSecurityError {
            throw APError.security(error)
        } catch let error as APPolicyError {
            throw APError.policy(error)
        }
    }
}
