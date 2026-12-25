import Foundation
import CryptoKit

/// The trust state of an installation's device key.
public enum APDeviceTrustState: String, Codable, Sendable {
    /// No proof of possession has been verified yet.
    case unverified
    /// A challenge-response proof of possession succeeded.
    case posVerified = "pos_verified"
    /// A proof-of-possession signature failed verification.
    case invalid
    /// The installation was revoked by an administrator.
    case revoked
    /// Reserved for future platform attestation integration. Unsupported
    /// platforms are never automatically marked attested.
    case attested
}

/// A single-use server challenge for proof of possession.
public struct APChallenge: Codable, Sendable, Equatable {
    public let challengeId: String
    public let nonce: String
    public let purpose: String
    public let expiresAt: Date
    public let algorithm: String
    public let signingInputTemplate: String?

    public init(challengeId: String, nonce: String, purpose: String, expiresAt: Date, algorithm: String = "ES256", signingInputTemplate: String? = nil) {
        self.challengeId = challengeId
        self.nonce = nonce
        self.purpose = purpose
        self.expiresAt = expiresAt
        self.algorithm = algorithm
        self.signingInputTemplate = signingInputTemplate
    }
}

/// The verified result of a device challenge-response exchange.
public struct APChallengeResponse: Codable, Sendable, Equatable {
    public let verified: Bool
    public let challengeId: String
    public let deviceId: String
    public let trustState: APDeviceTrustState
    public let verifiedAt: Date
    public let proofToken: String
    public let expiresAt: Date

    public init(verified: Bool, challengeId: String, deviceId: String, trustState: APDeviceTrustState, verifiedAt: Date, proofToken: String, expiresAt: Date) {
        self.verified = verified
        self.challengeId = challengeId
        self.deviceId = deviceId
        self.trustState = trustState
        self.verifiedAt = verifiedAt
        self.proofToken = proofToken
        self.expiresAt = expiresAt
    }
}

/// Manages the installation-specific P-256 key pair used for proof of possession.
///
/// On supported devices the key is generated inside the Secure Enclave and its
/// opaque data representation is stored in the Keychain. When the Secure
/// Enclave is unavailable, a software P-256 key (CryptoKit) is stored in the
/// Keychain with `ThisDeviceOnly` protection. `hardwareBacked` reports true
/// only when a Secure Enclave key is actually in use; it is never assumed.
///
/// No custom cryptographic primitives are implemented: key generation and
/// ECDSA signatures use CryptoKit, and storage uses the injected `APSecureStore`.
public actor APDeviceKeyManager {
    private enum Backend: String {
        case none
        case software
        case secureEnclave
    }

    private static let spkiPrefix: [UInt8] = [
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08,
        0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
    ]

    private let store: any APSecureStore
    private let softwareKeyName: String
    private let secureEnclaveKeyName: String
    private var backend: Backend = .none
    private var softwareKey: P256.Signing.PrivateKey?
    #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
    private var secureEnclaveKey: SecureEnclave.P256.Signing.PrivateKey?
    #endif

    public init(store: any APSecureStore, keyTag: String = "device_pop_key") {
        self.store = store
        self.softwareKeyName = "\(keyTag)_software"
        self.secureEnclaveKeyName = "\(keyTag)_secure_enclave"
    }

    /// True only when the loaded or generated key is backed by the Secure Enclave.
    public var hardwareBacked: Bool {
        backend == .secureEnclave
    }

    /// True when the current platform offers a Secure Enclave for P-256 keys.
    public static var secureEnclaveAvailable: Bool {
        #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
        return SecureEnclave.isAvailable
        #else
        return false
        #endif
    }

    private static func spkiBase64(from x963: Data) -> String {
        var der = Data(spkiPrefix)
        der.append(x963)
        return der.base64EncodedString()
    }

    private func loadKeyIfNeeded() throws {
        if backend != .none { return }
        #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
        if SecureEnclave.isAvailable, let data = try? store.data(forKey: secureEnclaveKeyName) {
            do {
                let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: data)
                secureEnclaveKey = key
                backend = .secureEnclave
                return
            } catch {
                // Fall through to a software key when the Secure Enclave key cannot be loaded.
            }
        }
        #endif
        if let data = try? store.data(forKey: softwareKeyName) {
            do {
                softwareKey = try P256.Signing.PrivateKey(rawRepresentation: data)
                backend = .software
                return
            } catch {
                // Corrupt key material is treated as absent; a new key is generated on demand.
            }
        }
        backend = .none
    }

    private func generateKeyIfNeeded() throws {
        try loadKeyIfNeeded()
        if backend != .none { return }
        #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
        if SecureEnclave.isAvailable {
            do {
                let key = try SecureEnclave.P256.Signing.PrivateKey()
                do {
                    try store.set(key.dataRepresentation, forKey: secureEnclaveKeyName)
                    secureEnclaveKey = key
                    backend = .secureEnclave
                    return
                } catch {
                    // If secure storage fails, fall through to software storage? No: fail closed.
                    throw APError.security(.secureStorageFailure("The device key could not be stored securely."))
                }
            } catch let error as APError {
                throw error
            } catch {
                // Secure Enclave generation failed; fall back to a software key.
            }
        }
        #endif
        let key = P256.Signing.PrivateKey()
        do {
            try store.set(key.rawRepresentation, forKey: softwareKeyName)
        } catch {
            throw APError.security(.secureStorageFailure("The device key could not be stored securely."))
        }
        softwareKey = key
        backend = .software
    }

    /// Returns the installation public key in SPKI DER form, base64 encoded,
    /// generating the key pair on first use.
    public func publicKeyBase64() throws -> String {
        try generateKeyIfNeeded()
        switch backend {
        case .secureEnclave:
            #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
            if let key = secureEnclaveKey {
                return Self.spkiBase64(from: key.publicKey.x963Representation)
            }
            #endif
        case .software:
            if let key = softwareKey {
                return Self.spkiBase64(from: key.publicKey.x963Representation)
            }
        case .none:
            break
        }
        throw APError.security(.secureStorageFailure("The device key is unavailable."))
    }

    /// Returns the existing public key without generating a new key, when one is stored.
    public func existingPublicKeyBase64() -> String? {
        try? loadKeyIfNeeded()
        guard backend != .none else { return nil }
        return try? publicKeyBase64()
    }

    /// Signs data with the installation private key, returning a DER-encoded ECDSA signature.
    public func sign(_ data: Data) throws -> Data {
        try generateKeyIfNeeded()
        switch backend {
        case .secureEnclave:
            #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
            if let key = secureEnclaveKey {
                return try key.signature(for: data).derRepresentation
            }
            #endif
        case .software:
            if let key = softwareKey {
                return try key.signature(for: data).derRepresentation
            }
        case .none:
            break
        }
        throw APError.security(.secureStorageFailure("The device key is unavailable."))
    }

    /// Deletes the stored device key pair. Existing authorizations bound to the old key must be re-registered.
    public func deleteKey() throws {
        try? store.remove(forKey: softwareKeyName)
        try? store.remove(forKey: secureEnclaveKeyName)
        softwareKey = nil
        #if os(iOS) || os(macOS) || os(watchOS) || os(visionOS)
        secureEnclaveKey = nil
        #endif
        backend = .none
    }

    /// A short, non-secret description of the key backend for diagnostics.
    public func keyDescription() -> String {
        try? loadKeyIfNeeded()
        switch backend {
        case .secureEnclave: return "P-256 key in Secure Enclave"
        case .software: return "P-256 software key in Keychain"
        case .none: return "No device key generated"
        }
    }
}

/// Coordinates challenge-response proof of possession with the server.
///
/// The signed message is the exact server-defined string
/// `apk-pop-v1|challengeId|nonce|applicationId|environment|installationId|purpose`.
/// Challenges are single-use and short-lived; the server consumes each
/// challenge atomically, protecting against replay. The SDK never reuses a
/// challenge and never exposes raw private keys.
public actor APProofOfPossessionManager {
    private let configuration: APConfiguration
    private let keyManager: APDeviceKeyManager
    private let apiClient: APAPIClient?
    private let clock: any APClock

    public init(configuration: APConfiguration, keyManager: APDeviceKeyManager, apiClient: APAPIClient?, clock: any APClock = APSystemClock()) {
        self.configuration = configuration
        self.keyManager = keyManager
        self.apiClient = apiClient
        self.clock = clock
    }

    /// Builds the server-defined challenge signing input.
    public static func signingInput(challengeID: String, nonce: String, applicationID: String, environment: APEnvironment, installationID: String, purpose: String) -> String {
        "apk-pop-v1|\(challengeID)|\(nonce)|\(applicationID)|\(environment.rawValue)|\(installationID)|\(purpose)"
    }

    /// Builds the challenge signing input from a challenge and request context.
    public static func signingInput(challenge: APChallenge, context: APContextPayload) -> String {
        signingInput(
            challengeID: challenge.challengeId,
            nonce: challenge.nonce,
            applicationID: context.applicationId,
            environment: context.environment,
            installationID: context.installationId,
            purpose: challenge.purpose
        )
    }

    /// The base64 SPKI DER public key for this installation, generating a key pair if needed.
    public func publicKeyBase64() async throws -> String {
        try await keyManager.publicKeyBase64()
    }

    /// True when the device key is backed by the Secure Enclave.
    public func isHardwareBacked() async -> Bool {
        await keyManager.hardwareBacked
    }

    private func unavailable() -> APError {
        .authorization(.serverRejected(code: "proof_of_possession_unavailable", message: "Proof of possession requires a configured connection to the provisioning server."))
    }

    /// Signs a challenge locally without contacting the server. Used for tests and diagnostics.
    public func signChallenge(_ challenge: APChallenge, context: APContextPayload) async throws -> String {
        guard challenge.algorithm == "ES256" else {
            throw APError.security(.unsupportedAlgorithm(challenge.algorithm))
        }
        guard challenge.expiresAt > clock.now() else {
            throw APError.security(.tokenExpired)
        }
        let input = Self.signingInput(challenge: challenge, context: context)
        let signature = try await keyManager.sign(Data(input.utf8))
        return signature.base64EncodedString()
    }

    /// Requests a single-use challenge from the server.
    public func requestChallenge(context: APContextPayload, purpose: String = "proof_of_possession") async throws -> APChallenge {
        guard let apiClient else { throw unavailable() }
        return try await apiClient.requestDeviceChallenge(context: context, purpose: purpose)
    }

    /// Signs a challenge and submits the signature for verification. Returns the
    /// verified response including the short-lived proof token.
    public func respond(to challenge: APChallenge, context: APContextPayload) async throws -> APChallengeResponse {
        guard let apiClient else { throw unavailable() }
        let signature = try await signChallenge(challenge, context: context)
        return try await apiClient.verifyDeviceChallenge(challengeID: challenge.challengeId, signature: signature, context: context)
    }

    /// Requests a challenge and completes the full proof-of-possession exchange.
    public func verify(context: APContextPayload, purpose: String = "proof_of_possession") async throws -> APChallengeResponse {
        let challenge = try await requestChallenge(context: context, purpose: purpose)
        return try await respond(to: challenge, context: context)
    }
}

/// High-level device trust manager exposed as `manager.provision.devices`.
///
/// Register the public key during device registration, then complete
/// challenge-response verification for sensitive operations. The server marks
/// the installation `pos_verified` only after a valid signature over a fresh
/// challenge. Revoked installations fail closed.
public actor APDeviceTrustManager {
    private let keyManager: APDeviceKeyManager
    private let proofOfPossession: APProofOfPossessionManager
    private let apiClient: APAPIClient?
    private var lastTrustState: APDeviceTrustState = .unverified

    public init(configuration: APConfiguration, apiClient: APAPIClient?, secureStore: any APSecureStore, clock: any APClock = APSystemClock(), keyTag: String? = nil) {
        let tag = keyTag ?? "com.appprovisionkit.pop.\(configuration.applicationID).\(configuration.environment.rawValue)"
        let keyManager = APDeviceKeyManager(store: secureStore, keyTag: tag)
        self.keyManager = keyManager
        self.apiClient = apiClient
        self.proofOfPossession = APProofOfPossessionManager(configuration: configuration, keyManager: keyManager, apiClient: apiClient, clock: clock)
    }

    /// The last observed trust state. Starts as `unverified`; never assumed trusted.
    public var trustState: APDeviceTrustState { lastTrustState }

    /// The installation public key, generating a key pair on first use.
    public func publicKeyBase64() async throws -> String {
        try await keyManager.publicKeyBase64()
    }

    /// True only when the device key is actually backed by the Secure Enclave.
    public func isHardwareBacked() async -> Bool {
        await keyManager.hardwareBacked
    }

    /// Registers the installation and its public key with the server.
    /// Registration alone does not mark the device trusted; complete proof of possession for that.
    public func register(context: APContextPayload, platform: String? = nil, osVersion: String? = nil) async throws -> APDeviceRegisterResponse {
        guard let apiClient else {
            throw APError.authorization(.serverRejected(code: "device_registration_unavailable", message: "Device registration requires a configured connection to the provisioning server."))
        }
        let publicKey = try await keyManager.publicKeyBase64()
        let resolvedPlatform = platform ?? Self.defaultPlatformName
        let resolvedOS = osVersion ?? ProcessInfo.processInfo.operatingSystemVersionString
        let payload = APDeviceRegisterPayload(context: context, platform: resolvedPlatform, osVersion: resolvedOS, publicKey: publicKey)
        let response = try await apiClient.registerDevice(request: payload)
        if response.revoked { lastTrustState = .revoked }
        return response
    }

    /// Requests a challenge from the server.
    public func requestChallenge(context: APContextPayload, purpose: String = "proof_of_possession") async throws -> APChallenge {
        try await proofOfPossession.requestChallenge(context: context, purpose: purpose)
    }

    /// Signs and submits a challenge, updating the trust state from the verified response.
    public func respond(to challenge: APChallenge, context: APContextPayload) async throws -> APChallengeResponse {
        do {
            let response = try await proofOfPossession.respond(to: challenge, context: context)
            lastTrustState = response.verified ? response.trustState : .invalid
            return response
        } catch let error as APError {
            if case .network(.http(let status, let code, _)) = error, status == 401 || status == 403, code == "invalid_device_signature" || code == "invalid_proof_token" {
                lastTrustState = .invalid
            }
            throw error
        }
    }

    /// Requests a challenge and completes the full proof-of-possession exchange.
    @discardableResult
    public func verifyProofOfPossession(context: APContextPayload, purpose: String = "proof_of_possession") async throws -> APChallengeResponse {
        let challenge = try await requestChallenge(context: context, purpose: purpose)
        return try await respond(to: challenge, context: context)
    }

    /// Records that the server reported this installation as revoked.
    public func markRevoked() {
        lastTrustState = .revoked
    }

    /// Deletes the device key and resets the trust state. The installation must register a new key.
    public func reset() async throws {
        try await keyManager.deleteKey()
        lastTrustState = .unverified
    }

    /// A short, non-secret key description for diagnostics.
    public func keyDescription() async -> String {
        await keyManager.keyDescription()
    }

    static var defaultPlatformName: String {
        #if os(iOS)
        return "ios"
        #elseif os(macOS)
        return "macos"
        #elseif os(tvOS)
        return "tvos"
        #elseif os(watchOS)
        return "watchos"
        #elseif os(visionOS)
        return "visionos"
        #else
        return "unknown"
        #endif
    }
}
