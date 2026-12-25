import Foundation

/// The deployment environment of an application. Policies, codes, devices and
/// sessions are isolated per environment.
public enum APEnvironment: String, Codable, Sendable, Hashable, CaseIterable {
    case development
    case beta
    case production

    /// A display-friendly environment name.
    public var displayName: String {
        switch self {
        case .development: return "Development"
        case .beta: return "Beta"
        case .production: return "Production"
        }
    }
}

/// Identifies the application, its installation and its environment.
public struct APApplicationIdentity: Sendable, Equatable, Codable {
    /// The AppProvisionKit application identifier (for example `ap_app_...`).
    public let applicationID: String
    /// The application's bundle identifier.
    public let bundleIdentifier: String
    /// The selected environment.
    public let environment: APEnvironment
    /// The installed application version.
    public let appVersion: String
    /// The installed build number.
    public let buildNumber: String

    public init(
        applicationID: String,
        bundleIdentifier: String,
        environment: APEnvironment,
        appVersion: String,
        buildNumber: String
    ) {
        self.applicationID = applicationID
        self.bundleIdentifier = bundleIdentifier
        self.environment = environment
        self.appVersion = appVersion
        self.buildNumber = buildNumber
    }
}

/// Constant capabilities of the SDK build.
public struct APCapabilities: Sendable, Equatable {
    /// The AppProvisionKit SDK version reported to the server.
    public static let sdkVersion = "1.0.0"
    /// The token format implemented by this SDK.
    public static let tokenFormat = "JWS-ES256"
    /// The policy schema version understood by this SDK.
    public static let policySchemaVersion = 1
    /// Whether this platform provides Keychain Services.
    public static let supportsKeychain = true
    /// Whether the SDK currently provides an App Attest integrity hook on this platform.
    #if os(iOS) || os(macOS) || os(tvOS) || os(watchOS) || os(visionOS)
    public static let supportsAttestationHook = true
    #else
    public static let supportsAttestationHook = false
    #endif

    public init() {}
}

/// The observable lifecycle state of authorization for an application.
public enum APAccessState: String, Codable, Sendable, Equatable, CaseIterable {
    /// No initialization has run yet.
    case uninitialized
    /// The SDK is loading stored authorization and configuration.
    case initializing
    /// The SDK is retrieving and verifying the remote policy.
    case checkingPolicy
    /// The policy allows access without an access code.
    case unrestricted
    /// The application requires an access code and no valid authorization exists.
    case authorizationRequired
    /// The SDK is redeeming an access code with the server.
    case validatingCode
    /// A valid, signed authorization session exists.
    case authorized
    /// A previously valid authorization has expired.
    case authorizationExpired
    /// An authorization or session was revoked by an administrator or policy.
    case authorizationRevoked
    /// This installation may not access the application.
    case deviceRestricted
    /// The installed application version or build is not supported.
    case versionRestricted
    /// The application is in maintenance mode or emergency lockdown.
    case maintenance
    /// The network is unavailable and offline authorization is not allowed or not valid.
    case offlineRestricted
    /// The local SDK configuration is invalid or the application is not registered.
    case configurationError
    /// The provisioning service is unavailable and no usable local state exists.
    case unavailable

    /// True when the application should let the user continue.
    public var allowsAccess: Bool {
        self == .unrestricted || self == .authorized
    }

    /// True when the developer should show an access-code interface.
    public var requiresAccessCode: Bool {
        self == .authorizationRequired || self == .validatingCode
    }
}

/// A safe snapshot of the current authorization state, policy, and session.
public struct APAccessSummary: Sendable, Equatable {
    public let state: APAccessState
    public let message: String?
    public let policyRevision: Int?
    public let policyMode: APPolicyMode?
    public let authorizationID: String?
    public let sessionID: String?
    public let authorizationExpiresAt: Date?
    public let lastVerifiedAt: Date?
    public let isOfflineAuthorized: Bool
    public let requiredMinimumVersion: String?
    public let requiredMinimumBuild: String?
    public let updatedAt: Date

    public init(
        state: APAccessState,
        message: String? = nil,
        policyRevision: Int? = nil,
        policyMode: APPolicyMode? = nil,
        authorizationID: String? = nil,
        sessionID: String? = nil,
        authorizationExpiresAt: Date? = nil,
        lastVerifiedAt: Date? = nil,
        isOfflineAuthorized: Bool = false,
        requiredMinimumVersion: String? = nil,
        requiredMinimumBuild: String? = nil,
        updatedAt: Date = Date()
    ) {
        self.state = state
        self.message = message
        self.policyRevision = policyRevision
        self.policyMode = policyMode
        self.authorizationID = authorizationID
        self.sessionID = sessionID
        self.authorizationExpiresAt = authorizationExpiresAt
        self.lastVerifiedAt = lastVerifiedAt
        self.isOfflineAuthorized = isOfflineAuthorized
        self.requiredMinimumVersion = requiredMinimumVersion
        self.requiredMinimumBuild = requiredMinimumBuild
        self.updatedAt = updatedAt
    }

    /// True when the policy allows access without an access code.
    public var allowsAccess: Bool { state.allowsAccess }
    /// True when an access code must be redeemed.
    public var requiresAccessCode: Bool { state.requiresAccessCode }
}

/// A lifecycle snapshot useful for diagnostics and health screens.
public struct APProvisioningState: Sendable, Equatable {
    public let accessState: APAccessState
    public let isInitialized: Bool
    public let hasStoredAuthorization: Bool
    public let hasCachedPolicy: Bool
    public let lastUpdatedAt: Date

    public init(
        accessState: APAccessState,
        isInitialized: Bool,
        hasStoredAuthorization: Bool,
        hasCachedPolicy: Bool,
        lastUpdatedAt: Date
    ) {
        self.accessState = accessState
        self.isInitialized = isInitialized
        self.hasStoredAuthorization = hasStoredAuthorization
        self.hasCachedPolicy = hasCachedPolicy
        self.lastUpdatedAt = lastUpdatedAt
    }
}
