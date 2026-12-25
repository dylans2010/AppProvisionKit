import Foundation

/// The top-level error type thrown by AppProvisionKit public APIs.
public enum APError: Error, Sendable, Equatable, CustomStringConvertible {
    case configuration(APConfigurationError)
    case network(APNetworkError)
    case security(APSecurityError)
    case policy(APPolicyError)
    case authorization(APAuthorizationError)
    case snapshot(APSnapshotError)

    /// A short, user-safe description that never contains tokens or codes.
    public var description: String {
        switch self {
        case .configuration(let error): return "Configuration error: \(error.description)"
        case .network(let error): return "Network error: \(error.description)"
        case .security(let error): return "Security error: \(error.description)"
        case .policy(let error): return "Policy error: \(error.description)"
        case .authorization(let error): return "Authorization error: \(error.description)"
        case .snapshot(let error): return "Snapshot error: \(error.description)"
        }
    }

    /// A message safe to show in developer-owned interfaces.
    public var userFacingMessage: String {
        switch self {
        case .configuration(let error): return error.userFacingMessage
        case .network(let error): return error.userFacingMessage
        case .security(let error): return error.userFacingMessage
        case .policy(let error): return error.userFacingMessage
        case .authorization(let error): return error.userFacingMessage
        case .snapshot(let error): return error.userFacingMessage
        }
    }
}

/// Errors caused by an invalid local SDK configuration.
public enum APConfigurationError: Error, Sendable, Equatable, CustomStringConvertible {
    case missingApplicationID
    case invalidApplicationID
    case missingBundleIdentifier
    case invalidServerURL
    case insecureServerURL
    case missingSigningKey
    case invalidSigningKey(String)
    case invalidKeychainService
    case unsupportedPlatform
    case invalidRevalidationInterval
    case invalidOfflineDuration
    case invalidVersion

    public var description: String {
        switch self {
        case .missingApplicationID: return "applicationID is empty."
        case .invalidApplicationID: return "applicationID contains invalid characters."
        case .missingBundleIdentifier: return "bundleIdentifier is empty."
        case .invalidServerURL: return "serverURL is not a valid HTTPS URL."
        case .insecureServerURL: return "HTTP is allowed only in the development environment with allowsInsecureHTTP enabled."
        case .missingSigningKey: return "No trusted signing key is configured."
        case .invalidSigningKey(let key): return "Signing key '\(key)' is not a valid P-256 public key."
        case .invalidKeychainService: return "keychainService is empty."
        case .unsupportedPlatform: return "The current platform is not supported."
        case .invalidRevalidationInterval: return "revalidationIntervalOverride must be greater than zero."
        case .invalidOfflineDuration: return "maximumOfflineDurationOverride must not be negative."
        case .invalidVersion: return "appVersion and buildNumber must not be empty."
        }
    }

    public var userFacingMessage: String { "The application's provisioning configuration is invalid." }
}

/// Errors caused by network transport, HTTP responses, or decoding.
public enum APNetworkError: Error, Sendable, Equatable, CustomStringConvertible {
    case invalidURL
    case transport(String)
    case timeout
    case cancelled
    case offline
    case http(status: Int, code: String?, message: String?)
    case invalidResponse
    case decoding(String)
    case retryExhausted(attempts: Int, lastStatus: Int?)
    case responseTooLarge

    public var description: String {
        switch self {
        case .invalidURL: return "Invalid request URL."
        case .transport(let detail): return "Transport failure: \(detail)"
        case .timeout: return "The request timed out."
        case .cancelled: return "The request was cancelled."
        case .offline: return "No network connection is available."
        case .http(let status, let code, let message): return "HTTP \(status)\(code.map { " (\($0))" } ?? "")\(message.map { ": \($0)" } ?? "")"
        case .invalidResponse: return "The server response was not an HTTP response."
        case .decoding(let detail): return "The server response could not be decoded: \(detail)"
        case .retryExhausted(let attempts, let status): return "Request failed after \(attempts) attempts (last status: \(status.map(String.init) ?? "none"))."
        case .responseTooLarge: return "The server response exceeded the allowed size."
        }
    }

    public var userFacingMessage: String {
        switch self {
        case .offline, .transport, .timeout: return "The provisioning service could not be reached."
        case .http(let status, _, let message):
            if let message, !message.isEmpty { return message }
            return "The provisioning service returned an error (\(status))."
        default: return "The provisioning service returned an invalid response."
        }
    }
}

/// Errors raised by cryptographic verification, secure storage, or integrity checks.
public enum APSecurityError: Error, Sendable, Equatable, CustomStringConvertible {
    case invalidPublicKey(String)
    case missingSigningKey(String)
    case tokenMalformed
    case unsupportedAlgorithm(String)
    case signatureInvalid
    case tokenExpired
    case tokenNotYetValid
    case unexpectedTokenType
    case applicationMismatch
    case environmentMismatch
    case deviceMismatch
    case policyMismatch
    case keychainFailure(status: Int32, operation: String)
    case secureStorageFailure(String)
    case randomGenerationFailed
    case integrityFailure(String)
    case bundleIdentifierMismatch(expected: String, actual: String)

    public var description: String {
        switch self {
        case .invalidPublicKey(let key): return "Invalid public key \(key)."
        case .missingSigningKey(let kid): return "Untrusted or unknown signing key \(kid)."
        case .tokenMalformed: return "Malformed token."
        case .unsupportedAlgorithm(let alg): return "Unsupported token algorithm \(alg)."
        case .signatureInvalid: return "Token signature verification failed."
        case .tokenExpired: return "Token is expired."
        case .tokenNotYetValid: return "Token is not valid yet."
        case .unexpectedTokenType: return "Unexpected token type."
        case .applicationMismatch: return "Token application binding mismatch."
        case .environmentMismatch: return "Token environment binding mismatch."
        case .deviceMismatch: return "Token installation binding mismatch."
        case .policyMismatch: return "Token policy generation mismatch."
        case .keychainFailure(let status, let operation): return "Keychain \(operation) failed with status \(status)."
        case .secureStorageFailure(let detail): return "Secure storage failure: \(detail)."
        case .randomGenerationFailed: return "Secure random generation failed."
        case .integrityFailure(let detail): return "Integrity check failed: \(detail)."
        case .bundleIdentifierMismatch(let expected, let actual): return "Bundle identifier \(actual) does not match configured \(expected)."
        }
    }

    public var userFacingMessage: String {
        "The application could not verify the provisioning data securely."
    }
}

/// Errors raised while evaluating or validating a provisioning policy.
public enum APPolicyError: Error, Sendable, Equatable, CustomStringConvertible {
    case invalidPolicy(String)
    case unsupportedSchema(Int)
    case missingCachedPolicy
    case evaluationFailed(String)

    public var description: String {
        switch self {
        case .invalidPolicy(let detail): return "Invalid policy: \(detail)."
        case .unsupportedSchema(let version): return "Unsupported policy schema version \(version)."
        case .missingCachedPolicy: return "No cached policy is available."
        case .evaluationFailed(let detail): return "Policy evaluation failed: \(detail)."
        }
    }

    public var userFacingMessage: String { "The access policy could not be evaluated." }
}

/// Errors raised during code redemption and authorization operations.
public enum APAuthorizationError: Error, Sendable, Equatable, CustomStringConvertible {
    case invalidCodeFormat
    case invalidCode
    case codeExpired
    case codeRevoked
    case codeDisabled
    case codeNotYetActive
    case codeLimitReached
    case rateLimited
    case newAuthorizationsDisabled
    case provisioningDisabled
    case redemptionsDisabled
    case accountRestricted
    case maintenance(message: String?)
    case versionRestricted(minimumVersion: String?, minimumBuild: String?)
    case sessionExpired
    case sessionRevoked
    case deviceRevoked
    case deviceNotAuthorized
    case policyChanged
    case revalidationRequired
    case codeRequired
    case notAuthorized
    case serverRejected(code: String, message: String?)

    public var description: String {
        switch self {
        case .invalidCodeFormat: return "The access code format is not valid."
        case .invalidCode: return "The access code is not valid."
        case .codeExpired: return "The access code has expired."
        case .codeRevoked: return "The access code has been revoked."
        case .codeDisabled: return "The access code is disabled."
        case .codeNotYetActive: return "The access code is not active yet."
        case .codeLimitReached: return "The access code has reached its redemption limit."
        case .rateLimited: return "Too many attempts. Try again later."
        case .newAuthorizationsDisabled: return "New authorizations are disabled."
        case .provisioningDisabled: return "Provisioning is disabled for this application."
        case .redemptionsDisabled: return "Code redemption is disabled for this application."
        case .accountRestricted: return "This account is not allowed to access the application."
        case .maintenance(let message): return message ?? "The application is in maintenance mode."
        case .versionRestricted(let version, let build):
            var detail: [String] = []
            if let version { detail.append("minimum version \(version)") }
            if let build { detail.append("minimum build \(build)") }
            return "This application version is not supported" + (detail.isEmpty ? "" : " (\(detail.joined(separator: ", ")))") + "."
        case .sessionExpired: return "The authorization session has expired."
        case .sessionRevoked: return "The authorization session has been revoked."
        case .deviceRevoked: return "This installation is not authorized."
        case .deviceNotAuthorized: return "This installation is not authorized."
        case .policyChanged: return "The access policy changed and the authorization is no longer valid."
        case .revalidationRequired: return "Authorization must be renewed with access provisioning."
        case .codeRequired: return "An access code is required."
        case .notAuthorized: return "The application is not authorized."
        case .serverRejected(let code, let message): return message ?? "The provisioning service rejected the request (\(code))."
        }
    }

    public var userFacingMessage: String { description }
}
