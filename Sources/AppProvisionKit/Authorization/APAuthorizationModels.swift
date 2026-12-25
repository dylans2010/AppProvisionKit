import Foundation

/// The status of the current authorization without exposing raw tokens.
public enum APAuthorizationStatus: String, Codable, Sendable, Equatable {
    case unknown
    case unrestricted
    case valid
    case expired
    case revoked
    case invalid
    case required
    case offlineAuthorized
}

/// Developer-supplied facts for one authorization operation.
public struct APAuthorizationContext: Sendable, Equatable {
    public let identity: APApplicationIdentity
    public let installationID: String
    public let accountID: String?
    public let requestID: String?
    public let idempotencyKey: String?

    public init(
        identity: APApplicationIdentity,
        installationID: String,
        accountID: String? = nil,
        requestID: String? = nil,
        idempotencyKey: String? = nil
    ) {
        self.identity = identity
        self.installationID = installationID
        self.accountID = accountID
        self.requestID = requestID
        self.idempotencyKey = idempotencyKey
    }
}

/// The result of an authorization operation.
public struct APAuthorizationResult: Sendable, Equatable {
    public let state: APAccessState
    public let status: APAuthorizationStatus
    public let token: APAuthorizationToken?
    public let summary: APAccessSummary
    public let failure: APAuthorizationFailure?

    public init(
        state: APAccessState,
        status: APAuthorizationStatus,
        token: APAuthorizationToken?,
        summary: APAccessSummary,
        failure: APAuthorizationFailure? = nil
    ) {
        self.state = state
        self.status = status
        self.token = token
        self.summary = summary
        self.failure = failure
    }
}

/// A safe failure description with a machine-readable code.
public struct APAuthorizationFailure: Sendable, Equatable {
    public let code: String
    public let message: String
    public let isRetryable: Bool

    public init(code: String, message: String, isRetryable: Bool = false) {
        self.code = code
        self.message = message
        self.isRetryable = isRetryable
    }
}

/// A request to redeem an access code through the SDK's code validation layer.
public struct APCodeRedemptionRequest: Sendable, Equatable {
    public let code: String
    public let context: APAuthorizationContext

    public init(code: String, context: APAuthorizationContext) {
        self.code = code
        self.context = context
    }
}

/// The result of a code redemption attempt.
public struct APCodeRedemptionResult: Sendable, Equatable {
    public let succeeded: Bool
    public let authorizationToken: APAuthorizationToken?
    public let authorizationID: String?
    public let sessionID: String?
    public let expiresAt: Date?
    public let failure: APAuthorizationFailure?

    public init(
        succeeded: Bool,
        authorizationToken: APAuthorizationToken? = nil,
        authorizationID: String? = nil,
        sessionID: String? = nil,
        expiresAt: Date? = nil,
        failure: APAuthorizationFailure? = nil
    ) {
        self.succeeded = succeeded
        self.authorizationToken = authorizationToken
        self.authorizationID = authorizationID
        self.sessionID = sessionID
        self.expiresAt = expiresAt
        self.failure = failure
    }
}

/// Client-side access-code format validation. The server remains authoritative.
public struct APCodeValidator: Sendable {
    public let minimumLength: Int
    public let maximumLength: Int

    public init(minimumLength: Int = 4, maximumLength: Int = 128) {
        self.minimumLength = max(1, minimumLength)
        self.maximumLength = max(self.minimumLength, maximumLength)
    }

    /// Validates the shape of a code before sending it to the server.
    public func validate(_ code: String) -> APCodeValidationResult {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .invalid("Enter an access code.")
        }
        guard trimmed.count >= minimumLength else {
            return .invalid("The access code is too short.")
        }
        guard trimmed.count <= maximumLength else {
            return .invalid("The access code is too long.")
        }
        guard !trimmed.contains(where: { $0.isWhitespace || $0.isNewline }) else {
            return .invalid("The access code contains whitespace.")
        }
        guard trimmed.unicodeScalars.allSatisfy({ $0.value >= 33 && $0.value <= 126 }) else {
            return .invalid("The access code contains unsupported characters.")
        }
        return APCodeValidationResult(isValid: true, reason: nil, normalized: trimmed)
    }
}

/// The result of validating an access code format.
public struct APCodeValidationResult: Sendable, Equatable {
    public let isValid: Bool
    public let reason: String?
    public let normalized: String?

    public init(isValid: Bool, reason: String?, normalized: String?) {
        self.isValid = isValid
        self.reason = reason
        self.normalized = normalized
    }

    public static func invalid(_ reason: String) -> APCodeValidationResult {
        APCodeValidationResult(isValid: false, reason: reason, normalized: nil)
    }
}

/// Safe access-code metadata that never contains the plaintext secret or digest.
public struct APCodeMetadata: Codable, Sendable, Equatable {
    public let codeID: String
    public let applicationID: String
    public let environment: APEnvironment
    public let label: String?
    public let prefix: String?
    public let hint: String
    public let status: String
    public let createdAt: Date
    public let expiresAt: Date?
    public let activationAt: Date?
    public let redemptionCount: Int
    public let maximumRedemptions: Int?
    public let deviceBindingRequired: Bool
    public let authorizationDurationSeconds: Int

    public init(
        codeID: String,
        applicationID: String,
        environment: APEnvironment,
        label: String?,
        prefix: String?,
        hint: String,
        status: String,
        createdAt: Date,
        expiresAt: Date?,
        activationAt: Date?,
        redemptionCount: Int,
        maximumRedemptions: Int?,
        deviceBindingRequired: Bool,
        authorizationDurationSeconds: Int
    ) {
        self.codeID = codeID
        self.applicationID = applicationID
        self.environment = environment
        self.label = label
        self.prefix = prefix
        self.hint = hint
        self.status = status
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.activationAt = activationAt
        self.redemptionCount = redemptionCount
        self.maximumRedemptions = maximumRedemptions
        self.deviceBindingRequired = deviceBindingRequired
        self.authorizationDurationSeconds = authorizationDurationSeconds
    }
}
