import Foundation
import CryptoKit

/// A trusted P-256 signing key used to verify authorization and policy tokens.
public struct APTrustedSigningKey: Codable, Sendable, Equatable {
    /// The key identifier (`kid`) placed in token headers.
    public let keyID: String
    /// The base64-encoded uncompressed P-256 public key (65 bytes, starting with `0x04`).
    public let publicKeyBase64: String

    public init(keyID: String, publicKeyBase64: String) {
        self.keyID = keyID
        self.publicKeyBase64 = publicKeyBase64
    }

    /// Decodes the public key, throwing a configuration error when invalid.
    public func decodedKey() throws -> P256.Signing.PublicKey {
        guard !keyID.isEmpty else {
            throw APConfigurationError.invalidSigningKey("(empty key id)")
        }
        guard let data = Data(base64Encoded: publicKeyBase64), data.count == 65, data.first == 0x04 else {
            throw APConfigurationError.invalidSigningKey(keyID)
        }
        do {
            return try P256.Signing.PublicKey(x963Representation: data)
        } catch {
            throw APConfigurationError.invalidSigningKey(keyID)
        }
    }
}

/// The configuration of an `APProvisionManager`.
///
/// Create one configuration per application and environment. Select the
/// environment from build settings (for example `#if DEBUG`).
public struct APConfiguration: Sendable, Equatable {
    /// The AppProvisionKit application identifier registered in the console.
    public let applicationID: String
    /// The application's bundle identifier.
    public let bundleIdentifier: String
    /// The environment to provision against.
    public let environment: APEnvironment
    /// The base URL of the AppProvisionKit server.
    public let serverURL: URL
    /// The application version reported to the server and policy evaluator.
    public let appVersion: String
    /// The application build number reported to the server and policy evaluator.
    public let buildNumber: String
    /// The SDK version reported to the server.
    public let sdkVersion: String
    /// Enables plain HTTP only for `.development`. Never enable this in production builds.
    public let allowsInsecureHTTP: Bool
    /// Trusted verification keys. Include old keys during signing-key rotation.
    public let trustedSigningKeys: [APTrustedSigningKey]
    /// Keychain service name used for the installation identifier and authorization data.
    public let keychainService: String
    /// Enables offline authorization when the server is unreachable and the policy permits it.
    public let offlineAuthorizationEnabled: Bool
    /// Optional override for the policy's offline duration (seconds).
    public let maximumOfflineDurationOverride: TimeInterval?
    /// Optional override for the policy's revalidation interval (seconds).
    public let revalidationIntervalOverride: TimeInterval?
    /// Network behavior including timeouts and bounded retry policy.
    public let networkConfiguration: APNetworkConfiguration
    /// Logging behavior.
    public let logging: APLogConfiguration
    /// Optional developer-supplied account identifier for account-restricted policies.
    public let accountIdentity: String?
    /// When true (default), initialization registers/updates installation metadata with the server.
    public let registersDeviceOnInitialize: Bool
    /// Optional integrity provider (for example an App Attest wrapper). Not required.
    public let integrityProvider: (any APIntegrityProviding)?

    public init(
        applicationID: String,
        bundleIdentifier: String,
        environment: APEnvironment,
        serverURL: URL,
        trustedSigningKeys: [APTrustedSigningKey],
        appVersion: String? = nil,
        buildNumber: String? = nil,
        allowsInsecureHTTP: Bool = false,
        keychainService: String? = nil,
        offlineAuthorizationEnabled: Bool = true,
        maximumOfflineDurationOverride: TimeInterval? = nil,
        revalidationIntervalOverride: TimeInterval? = nil,
        networkConfiguration: APNetworkConfiguration = APNetworkConfiguration(),
        logging: APLogConfiguration = APLogConfiguration(),
        accountIdentity: String? = nil,
        registersDeviceOnInitialize: Bool = true,
        integrityProvider: (any APIntegrityProviding)? = nil
    ) {
        self.applicationID = applicationID
        self.bundleIdentifier = bundleIdentifier
        self.environment = environment
        self.serverURL = serverURL
        self.appVersion = appVersion ?? (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0")
        self.buildNumber = buildNumber ?? (Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1")
        self.sdkVersion = APCapabilities.sdkVersion
        self.allowsInsecureHTTP = allowsInsecureHTTP
        self.trustedSigningKeys = trustedSigningKeys
        self.keychainService = keychainService ?? "com.appprovisionkit.\(applicationID).\(environment.rawValue)"
        self.offlineAuthorizationEnabled = offlineAuthorizationEnabled
        self.maximumOfflineDurationOverride = maximumOfflineDurationOverride
        self.revalidationIntervalOverride = revalidationIntervalOverride
        self.networkConfiguration = networkConfiguration
        self.logging = logging
        self.accountIdentity = accountIdentity
        self.registersDeviceOnInitialize = registersDeviceOnInitialize
        self.integrityProvider = integrityProvider
    }

    public static func == (lhs: APConfiguration, rhs: APConfiguration) -> Bool {
        lhs.applicationID == rhs.applicationID
            && lhs.bundleIdentifier == rhs.bundleIdentifier
            && lhs.environment == rhs.environment
            && lhs.serverURL == rhs.serverURL
            && lhs.appVersion == rhs.appVersion
            && lhs.buildNumber == rhs.buildNumber
            && lhs.sdkVersion == rhs.sdkVersion
            && lhs.allowsInsecureHTTP == rhs.allowsInsecureHTTP
            && lhs.trustedSigningKeys == rhs.trustedSigningKeys
            && lhs.keychainService == rhs.keychainService
            && lhs.offlineAuthorizationEnabled == rhs.offlineAuthorizationEnabled
            && lhs.maximumOfflineDurationOverride == rhs.maximumOfflineDurationOverride
            && lhs.revalidationIntervalOverride == rhs.revalidationIntervalOverride
            && lhs.networkConfiguration == rhs.networkConfiguration
            && lhs.logging == rhs.logging
            && lhs.accountIdentity == rhs.accountIdentity
            && lhs.registersDeviceOnInitialize == rhs.registersDeviceOnInitialize
    }

    /// The application identity described by this configuration.
    public var applicationIdentity: APApplicationIdentity {
        APApplicationIdentity(
            applicationID: applicationID,
            bundleIdentifier: bundleIdentifier,
            environment: environment,
            appVersion: appVersion,
            buildNumber: buildNumber
        )
    }

    /// Validates the configuration. Throws `APError.configuration` on failure.
    public func validate() throws {
        do {
            try validateRaw()
        } catch let error as APConfigurationError {
            throw APError.configuration(error)
        }
    }

    private func validateRaw() throws {
        guard !applicationID.isEmpty else { throw APConfigurationError.missingApplicationID }
        guard applicationID.count <= 128,
              applicationID.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" || $0 == ".") })
        else {
            throw APConfigurationError.invalidApplicationID
        }
        guard !bundleIdentifier.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw APConfigurationError.missingBundleIdentifier
        }
        guard let scheme = serverURL.scheme?.lowercased(),
              let host = serverURL.host, !host.isEmpty
        else {
            throw APConfigurationError.invalidServerURL
        }
        if scheme == "http" {
            guard environment == .development, allowsInsecureHTTP else {
                throw APConfigurationError.insecureServerURL
            }
        } else if scheme != "https" {
            throw APConfigurationError.invalidServerURL
        }
        guard !trustedSigningKeys.isEmpty else {
            throw APConfigurationError.missingSigningKey
        }
        var seenKeyIDs = Set<String>()
        for key in trustedSigningKeys {
            guard !seenKeyIDs.contains(key.keyID) else {
                throw APConfigurationError.invalidSigningKey(key.keyID)
            }
            seenKeyIDs.insert(key.keyID)
            _ = try key.decodedKey()
        }
        guard !keychainService.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw APConfigurationError.invalidKeychainService
        }
        guard !appVersion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !buildNumber.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw APConfigurationError.invalidVersion
        }
        if let override = revalidationIntervalOverride, override <= 0 {
            throw APConfigurationError.invalidRevalidationInterval
        }
        if let override = maximumOfflineDurationOverride, override < 0 {
            throw APConfigurationError.invalidOfflineDuration
        }
    }
}
