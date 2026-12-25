import Foundation

/// The lifecycle state of an access request.
public enum APAccessRequestStatus: String, Codable, Sendable {
    case pending
    case approved
    case denied
    case expired
    case cancelled
    case revoked
    case completed

    /// True when an approval can be claimed to establish an authorization.
    public var isClaimable: Bool { self == .approved }

    /// True for final states that cannot change.
    public var isFinal: Bool {
        switch self {
        case .denied, .expired, .cancelled, .revoked, .completed: return true
        case .pending, .approved: return false
        }
    }
}

/// The public status of an access request as seen by the requesting installation.
public struct APAccessRequest: Codable, Sendable, Equatable {
    public let requestId: String
    public let status: APAccessRequestStatus
    public let message: String?
    public let approvalExpiresAt: Date?
    public let createdAt: Date?

    public init(requestId: String, status: APAccessRequestStatus, message: String? = nil, approvalExpiresAt: Date? = nil, createdAt: Date? = nil) {
        self.requestId = requestId
        self.status = status
        self.message = message
        self.approvalExpiresAt = approvalExpiresAt
        self.createdAt = createdAt
    }
}

/// The receipt returned when an access request is submitted. The request token
/// is shown once and stored by `APAccessRequestManager` in secure storage.
public struct APAccessRequestReceipt: Codable, Sendable, Equatable {
    public let requestId: String
    public let status: APAccessRequestStatus
    public let requestToken: String
    public let createdAt: Date?
    public let message: String?

    public init(requestId: String, status: APAccessRequestStatus, requestToken: String, createdAt: Date? = nil, message: String? = nil) {
        self.requestId = requestId
        self.status = status
        self.requestToken = requestToken
        self.createdAt = createdAt
        self.message = message
    }
}

/// The server-side access request configuration. The console is authoritative;
/// the SDK models the configuration so developers can inspect which fields the
/// server will collect. The SDK never collects fields that are not configured.
public struct APAccessRequestConfiguration: Codable, Sendable, Equatable {
    public let enabled: Bool?
    public let collectDisplayName: Bool?
    public let collectEmail: Bool?
    public let collectReason: Bool?
    public let metadataFields: [String]?
    public let requiresManualApproval: Bool?
    public let approvalExpirationSeconds: Int?
    public let defaultProfileIds: [String]?
    public let defaultGroupIds: [String]?
    public let defaultCapabilityGrants: [String]?
    public let defaultAuthorizationDurationSeconds: Int?
    public let requireProofOfPossession: Bool?
    public let maxRequestsPerInstallationPerHour: Int?
    public let maxRequestsPerIpPerHour: Int?

    public init(enabled: Bool? = nil, collectDisplayName: Bool? = nil, collectEmail: Bool? = nil, collectReason: Bool? = nil, metadataFields: [String]? = nil, requiresManualApproval: Bool? = nil, approvalExpirationSeconds: Int? = nil, defaultProfileIds: [String]? = nil, defaultGroupIds: [String]? = nil, defaultCapabilityGrants: [String]? = nil, defaultAuthorizationDurationSeconds: Int? = nil, requireProofOfPossession: Bool? = nil, maxRequestsPerInstallationPerHour: Int? = nil, maxRequestsPerIpPerHour: Int? = nil) {
        self.enabled = enabled
        self.collectDisplayName = collectDisplayName
        self.collectEmail = collectEmail
        self.collectReason = collectReason
        self.metadataFields = metadataFields
        self.requiresManualApproval = requiresManualApproval
        self.approvalExpirationSeconds = approvalExpirationSeconds
        self.defaultProfileIds = defaultProfileIds
        self.defaultGroupIds = defaultGroupIds
        self.defaultCapabilityGrants = defaultCapabilityGrants
        self.defaultAuthorizationDurationSeconds = defaultAuthorizationDurationSeconds
        self.requireProofOfPossession = requireProofOfPossession
        self.maxRequestsPerInstallationPerHour = maxRequestsPerInstallationPerHour
        self.maxRequestsPerIpPerHour = maxRequestsPerIpPerHour
    }
}

/// Local developer policy that controls how the SDK submits and polls access requests.
public struct APAccessRequestPolicy: Sendable, Equatable {
    /// When false, the SDK refuses to submit requests even if the server enables them.
    public let allowsSubmission: Bool
    /// When false, the SDK refuses to cancel pending requests.
    public let allowsCancellation: Bool
    /// When true, `APAccessRequestResult.status` polling can auto-claim an approved request.
    public let automaticallyClaimApproved: Bool
    /// Suggested polling interval for `status` checks.
    public let pollInterval: TimeInterval

    public init(allowsSubmission: Bool = true, allowsCancellation: Bool = true, automaticallyClaimApproved: Bool = false, pollInterval: TimeInterval = 15) {
        self.allowsSubmission = allowsSubmission
        self.allowsCancellation = allowsCancellation
        self.automaticallyClaimApproved = automaticallyClaimApproved
        self.pollInterval = max(5, pollInterval)
    }
}

/// The result of submitting, polling, cancelling, or claiming an access request.
public struct APAccessRequestResult: Sendable, Equatable {
    public let requestID: String
    public let status: APAccessRequestStatus
    public let requestToken: String?
    public let authorizationToken: String?
    public let authorizationID: String?
    public let sessionID: String?
    public let expiresAt: Date?
    public let policyToken: String?
    public let message: String?

    public init(requestID: String, status: APAccessRequestStatus, requestToken: String? = nil, authorizationToken: String? = nil, authorizationID: String? = nil, sessionID: String? = nil, expiresAt: Date? = nil, policyToken: String? = nil, message: String? = nil) {
        self.requestID = requestID
        self.status = status
        self.requestToken = requestToken
        self.authorizationToken = authorizationToken
        self.authorizationID = authorizationID
        self.sessionID = sessionID
        self.expiresAt = expiresAt
        self.policyToken = policyToken
        self.message = message
    }

    /// True when the approval was claimed and tokens are present.
    public var isAuthorized: Bool { authorizationToken != nil && authorizationID != nil && sessionID != nil }

    /// A safe description that never includes tokens.
    public var description: String {
        "APAccessRequestResult(requestID: \(requestID), status: \(status.rawValue))"
    }
}

/// The JSON body sent to `POST /api/v1/access-requests`.
public struct APAccessRequestPayload: Codable, Sendable, Equatable {
    public let context: APContextPayload
    public let displayName: String?
    public let email: String?
    public let reason: String?
    public let metadata: [String: String]?

    public init(context: APContextPayload, displayName: String? = nil, email: String? = nil, reason: String? = nil, metadata: [String: String]? = nil) {
        self.context = context
        self.displayName = displayName
        self.email = email
        self.reason = reason
        self.metadata = metadata
    }
}

/// Manages access requests for installations without an access code.
///
/// Requests are bound to the installation identity. The request token is stored
/// only in secure storage and sent to the server in the `x-ap-request-token`
/// header. A foreign installation receives a generic not-found error.
public actor APAccessRequestManager {
    private let configuration: APConfiguration
    private let apiClient: APAPIClient?
    private let store: any APSecureStore
    private let policy: APAccessRequestPolicy
    private let clock: any APClock
    private let tokenPrefix = "access_request_token_"
    private let authorizationPrefix = "access_request_authorization_"

    public init(
        configuration: APConfiguration,
        apiClient: APAPIClient?,
        store: any APSecureStore,
        policy: APAccessRequestPolicy = APAccessRequestPolicy(),
        clock: any APClock = APSystemClock()
    ) {
        self.configuration = configuration
        self.apiClient = apiClient
        self.store = store
        self.policy = policy
        self.clock = clock
    }

    private func unavailable() -> APError {
        .authorization(.serverRejected(code: "access_requests_unavailable", message: "Access requests are not available until the SDK is configured and connected."))
    }

    /// Submits an access request. Only supply display name, email, reason, or
    /// metadata that the server configuration collects; the server rejects
    /// unconfigured fields. The request token is stored securely and shown once.
    public func submit(context: APContextPayload, displayName: String? = nil, email: String? = nil, reason: String? = nil, metadata: [String: String]? = nil) async throws -> APAccessRequestResult {
        guard policy.allowsSubmission else {
            throw APError.authorization(.serverRejected(code: "access_request_submission_disabled", message: "Access request submission is disabled by the local policy."))
        }
        guard let apiClient else { throw unavailable() }
        let payload = APAccessRequestPayload(context: context, displayName: displayName, email: email, reason: reason, metadata: metadata)
        let receipt = try await apiClient.submitAccessRequest(payload: payload)
        try? store.set(Data(receipt.requestToken.utf8), forKey: tokenPrefix + receipt.requestId)
        return APAccessRequestResult(requestID: receipt.requestId, status: receipt.status, requestToken: receipt.requestToken, message: receipt.message)
    }

    /// Returns the stored request token for a request submitted by this installation.
    public func requestToken(for requestID: String) -> String? {
        guard let data = try? store.data(forKey: tokenPrefix + requestID) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func requireToken(for requestID: String) throws -> String {
        guard let token = requestToken(for: requestID) else {
            throw APError.authorization(.serverRejected(code: "missing_request_token", message: "No request token is stored for this access request. Submit the request again."))
        }
        return token
    }

    /// Polls the status of a submitted request. The server returns a generic not-found for foreign installations.
    public func status(requestID: String, context: APContextPayload) async throws -> APAccessRequest {
        guard let apiClient else { throw unavailable() }
        let token = try requireToken(for: requestID)
        return try await apiClient.accessRequestStatus(requestID: requestID, context: context, requestToken: token)
    }

    /// Cancels a pending request.
    public func cancel(requestID: String, context: APContextPayload) async throws -> APAccessRequestResult {
        guard policy.allowsCancellation else {
            throw APError.authorization(.serverRejected(code: "access_request_cancellation_disabled", message: "Access request cancellation is disabled by the local policy."))
        }
        guard let apiClient else { throw unavailable() }
        let token = try requireToken(for: requestID)
        let response = try await apiClient.cancelAccessRequest(requestID: requestID, context: context, requestToken: token)
        return APAccessRequestResult(requestID: response.requestId, status: response.status)
    }

    /// Claims an approved request and returns the signed authorization session tokens.
    /// The request token is removed from secure storage after a successful claim.
    public func claim(requestID: String, context: APContextPayload) async throws -> APAccessRequestResult {
        guard let apiClient else { throw unavailable() }
        let token = try requireToken(for: requestID)
        let response = try await apiClient.claimAccessRequest(requestID: requestID, context: context, requestToken: token)
        try? store.remove(forKey: tokenPrefix + requestID)
        let status: APAccessRequestStatus = response.status == "authorized" ? .completed : .approved
        return APAccessRequestResult(
            requestID: requestID,
            status: status,
            authorizationToken: response.authorizationToken,
            authorizationID: response.authorizationId,
            sessionID: response.sessionId,
            expiresAt: response.expiresAt,
            policyToken: response.policyToken
        )
    }

    /// Polls the request status and, when the local policy enables it, claims an approved request.
    public func poll(requestID: String, context: APContextPayload) async throws -> APAccessRequestResult {
        let current = try await status(requestID: requestID, context: context)
        if current.status == .approved, policy.automaticallyClaimApproved {
            return try await claim(requestID: requestID, context: context)
        }
        return APAccessRequestResult(requestID: current.requestId, status: current.status, expiresAt: current.approvalExpiresAt, message: current.message)
    }

    /// Removes a stored request token without contacting the server.
    public func forget(requestID: String) {
        try? store.remove(forKey: tokenPrefix + requestID)
        try? store.remove(forKey: authorizationPrefix + requestID)
    }
}
