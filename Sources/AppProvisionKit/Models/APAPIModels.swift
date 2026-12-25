import Foundation

/// Health response from `GET /api/v1/health`.
public struct APHealthResponse: Codable, Sendable, Equatable {
    public let status: String
    public let version: String?
    public let time: String?
    public let storage: String?

    public init(status: String, version: String? = nil, time: String? = nil, storage: String? = nil) {
        self.status = status
        self.version = version
        self.time = time
        self.storage = storage
    }
}

/// Request context sent with policy, redemption, verification, and registration calls.
public struct APContextPayload: Codable, Sendable, Equatable {
    public let applicationId: String
    public let environment: APEnvironment
    public let bundleIdentifier: String
    public let appVersion: String
    public let buildNumber: String
    public let sdkVersion: String
    public let installationId: String
    public let accountId: String?
    public let requestId: String?

    public init(
        applicationID: String,
        environment: APEnvironment,
        bundleIdentifier: String,
        appVersion: String,
        buildNumber: String,
        sdkVersion: String,
        installationID: String,
        accountID: String? = nil,
        requestID: String? = nil
    ) {
        self.applicationId = applicationID
        self.environment = environment
        self.bundleIdentifier = bundleIdentifier
        self.appVersion = appVersion
        self.buildNumber = buildNumber
        self.sdkVersion = sdkVersion
        self.installationId = installationID
        self.accountId = accountID
        self.requestId = requestID
    }

    var queryItems: [URLQueryItem] {
        var items = [
            URLQueryItem(name: "applicationId", value: applicationId),
            URLQueryItem(name: "environment", value: environment.rawValue),
            URLQueryItem(name: "bundleIdentifier", value: bundleIdentifier),
            URLQueryItem(name: "appVersion", value: appVersion),
            URLQueryItem(name: "buildNumber", value: buildNumber),
            URLQueryItem(name: "sdkVersion", value: sdkVersion),
            URLQueryItem(name: "installationId", value: installationId)
        ]
        if let accountId, !accountId.isEmpty { items.append(URLQueryItem(name: "accountId", value: accountId)) }
        if let requestId, !requestId.isEmpty { items.append(URLQueryItem(name: "requestId", value: requestId)) }
        return items
    }
}

/// Signed policy response from `GET /api/v1/policy`.
public struct APPolicyResponse: Codable, Sendable, Equatable {
    public let policyToken: String
    public init(policyToken: String) { self.policyToken = policyToken }
}

/// Redeem request body.
public struct APCodeRedeemPayload: Codable, Sendable, Equatable {
    public let code: String
    public let context: APContextPayload
    public let idempotencyKey: String

    public init(code: String, context: APContextPayload, idempotencyKey: String) {
        self.code = code
        self.context = context
        self.idempotencyKey = idempotencyKey
    }
}

/// Response for successful redemption or refresh.
public struct APAuthorizationResponse: Codable, Sendable, Equatable {
    public let authorizationToken: String
    public let authorizationId: String
    public let sessionId: String
    public let expiresAt: Date
    public let policyToken: String?
    public let status: String?
}

/// Device metadata registration request.
public struct APDeviceRegisterPayload: Codable, Sendable, Equatable {
    public let context: APContextPayload
    public let platform: String
    public let osVersion: String
    /// Optional base64-encoded ES256 (P-256) public key in SPKI DER form for proof of possession.
    public let publicKey: String?

    public init(context: APContextPayload, platform: String, osVersion: String, publicKey: String? = nil) {
        self.context = context
        self.platform = platform
        self.osVersion = osVersion
        self.publicKey = publicKey
    }
}

/// Proof-of-possession challenge request body for `POST /api/v1/devices/challenge`.
public struct APDeviceChallengeRequest: Codable, Sendable, Equatable {
    public let context: APContextPayload
    public let purpose: String

    public init(context: APContextPayload, purpose: String = "proof_of_possession") {
        self.context = context
        self.purpose = purpose
    }
}

/// Proof-of-possession verification body for `POST /api/v1/devices/verify`.
public struct APDeviceChallengeVerifyRequest: Codable, Sendable, Equatable {
    public let context: APContextPayload
    public let challengeId: String
    public let signature: String

    public init(context: APContextPayload, challengeId: String, signature: String) {
        self.context = context
        self.challengeId = challengeId
        self.signature = signature
    }
}

/// Response from `POST /api/v1/devices/register`.
public struct APDeviceRegisterResponse: Codable, Sendable, Equatable {
    public let deviceId: String
    public let authorized: Bool
    public let revoked: Bool
    public let authorizedAt: Date?
    public let lastVerifiedAt: Date?
}

/// Request body carrying only the client context (used by access request claims).
public struct APSessionTokenContextPayload: Codable, Sendable, Equatable {
    public let context: APContextPayload

    public init(context: APContextPayload) {
        self.context = context
    }
}

/// Session verify/refresh request body.
public struct APSessionTokenPayload: Codable, Sendable, Equatable {
    public let token: String
    public let context: APContextPayload?
    public init(token: String, context: APContextPayload? = nil) {
        self.token = token
        self.context = context
    }
}

/// Session verify/refresh response.
public struct APSessionStatusResponse: Codable, Sendable, Equatable {
    public let status: String
    public let message: String?
    public let authorizationToken: String?
    public let authorizationId: String?
    public let sessionId: String?
    public let expiresAt: Date?
    public let policyToken: String?
    public let revalidateAfterSeconds: Int?
    public let minimumAppVersion: String?
    public let minimumBuildNumber: String?
}

/// Session revoke request body.
public struct APRevokePayload: Codable, Sendable, Equatable {
    public let token: String
    public init(token: String) { self.token = token }
}

/// Session revoke response.
public struct APRevokeResponse: Codable, Sendable, Equatable {
    public let revoked: Bool
    public let sessionId: String?
}
