import Foundation

/// The high-level access mode of a policy.
public enum APPolicyMode: String, Codable, Sendable, CaseIterable, Equatable {
    /// Anyone can use the application.
    case publicAccess = "public"
    /// A valid access code or existing authorization is required.
    case accessCodeRequired = "access_code_required"
    /// Only installations explicitly authorized are allowed.
    case authorizedDevicesOnly = "authorized_devices_only"
    /// Access is limited to accounts in the policy's allowed account list.
    case accountRestricted = "account_restricted"
    /// The application shows a maintenance message.
    case maintenance = "maintenance"
    /// Only supported application versions can use the application.
    case versionRestricted = "version_restricted"
    /// Only previously authorized installations keep access. New redemptions are disabled.
    case privateAccess = "private"
    /// All access is blocked with a lockdown message.
    case emergencyLockdown = "emergency_lockdown"

    public var displayName: String {
        switch self {
        case .publicAccess: return "Public"
        case .accessCodeRequired: return "Access code required"
        case .authorizedDevicesOnly: return "Authorized devices only"
        case .accountRestricted: return "Account restricted"
        case .maintenance: return "Maintenance"
        case .versionRestricted: return "Version restricted"
        case .privateAccess: return "Private"
        case .emergencyLockdown: return "Emergency lockdown"
        }
    }
}

/// Version and build constraints for an application.
public struct APVersionPolicy: Sendable, Equatable, Codable {
    public let minimumAppVersion: String?
    public let minimumBuildNumber: String?

    public init(minimumAppVersion: String? = nil, minimumBuildNumber: String? = nil) {
        self.minimumAppVersion = minimumAppVersion
        self.minimumBuildNumber = minimumBuildNumber
    }

    /// Evaluates whether a version and build satisfy the constraints.
    public func isSatisfied(byAppVersion version: String, buildNumber build: String) -> Bool {
        if let minimumAppVersion, !minimumAppVersion.isEmpty {
            guard APVersionComparison.compare(version, minimumAppVersion) >= 0 else { return false }
        }
        if let minimumBuildNumber, !minimumBuildNumber.isEmpty {
            guard APVersionComparison.compareBuild(build, minimumBuildNumber) >= 0 else { return false }
        }
        return true
    }
}

/// The complete remote access policy for one application and environment.
public struct APAccessPolicy: Codable, Sendable, Equatable {
    public let schemaVersion: Int
    public let applicationID: String
    public let environment: APEnvironment
    public let mode: APPolicyMode
    public let provisioningEnabled: Bool
    public let keepAuthorizedUsersAuthorized: Bool
    public let allowNewAuthorizations: Bool
    public let requireSessionRevalidation: Bool
    public let minimumAppVersion: String?
    public let minimumBuildNumber: String?
    public let maximumOfflineAuthorizationDurationSeconds: Int
    public let allowOfflineAuthorization: Bool
    public let sessionDurationSeconds: Int
    public let revalidationIntervalSeconds: Int
    public let deviceBindingRequired: Bool
    public let allowedAccountIds: [String]
    public let customMessage: String?
    public let maintenanceMessage: String?
    public let revision: Int
    public let authorizationGeneration: Int
    public let updatedAt: Date

    enum CodingKeys: String, CodingKey {
        case schemaVersion
        case applicationID = "applicationId"
        case environment
        case mode
        case provisioningEnabled
        case keepAuthorizedUsersAuthorized
        case allowNewAuthorizations
        case requireSessionRevalidation
        case minimumAppVersion
        case minimumBuildNumber
        case maximumOfflineAuthorizationDurationSeconds
        case allowOfflineAuthorization
        case sessionDurationSeconds
        case revalidationIntervalSeconds
        case deviceBindingRequired
        case allowedAccountIds
        case customMessage
        case maintenanceMessage
        case revision
        case authorizationGeneration
        case updatedAt
    }

    public init(
        schemaVersion: Int = APCapabilities.policySchemaVersion,
        applicationID: String,
        environment: APEnvironment,
        mode: APPolicyMode,
        provisioningEnabled: Bool = true,
        keepAuthorizedUsersAuthorized: Bool = true,
        allowNewAuthorizations: Bool = true,
        requireSessionRevalidation: Bool = false,
        minimumAppVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        maximumOfflineAuthorizationDurationSeconds: Int = 86_400,
        allowOfflineAuthorization: Bool = true,
        sessionDurationSeconds: Int = 2_592_000,
        revalidationIntervalSeconds: Int = 3_600,
        deviceBindingRequired: Bool = true,
        allowedAccountIds: [String] = [],
        customMessage: String? = nil,
        maintenanceMessage: String? = nil,
        revision: Int = 1,
        authorizationGeneration: Int = 1,
        updatedAt: Date = Date()
    ) {
        self.schemaVersion = schemaVersion
        self.applicationID = applicationID
        self.environment = environment
        self.mode = mode
        self.provisioningEnabled = provisioningEnabled
        self.keepAuthorizedUsersAuthorized = keepAuthorizedUsersAuthorized
        self.allowNewAuthorizations = allowNewAuthorizations
        self.requireSessionRevalidation = requireSessionRevalidation
        self.minimumAppVersion = minimumAppVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.maximumOfflineAuthorizationDurationSeconds = maximumOfflineAuthorizationDurationSeconds
        self.allowOfflineAuthorization = allowOfflineAuthorization
        self.sessionDurationSeconds = sessionDurationSeconds
        self.revalidationIntervalSeconds = revalidationIntervalSeconds
        self.deviceBindingRequired = deviceBindingRequired
        self.allowedAccountIds = allowedAccountIds
        self.customMessage = customMessage
        self.maintenanceMessage = maintenanceMessage
        self.revision = revision
        self.authorizationGeneration = authorizationGeneration
        self.updatedAt = updatedAt
    }

    /// The version constraints encoded by this policy.
    public var versionPolicy: APVersionPolicy {
        APVersionPolicy(minimumAppVersion: minimumAppVersion, minimumBuildNumber: minimumBuildNumber)
    }

    /// Validates basic invariants of a decoded policy.
    public func validate() throws {
        guard schemaVersion == APCapabilities.policySchemaVersion else {
            throw APPolicyError.unsupportedSchema(schemaVersion)
        }
        guard !applicationID.isEmpty else { throw APPolicyError.invalidPolicy("missing applicationId") }
        guard revision >= 1 else { throw APPolicyError.invalidPolicy("revision must be >= 1") }
        guard authorizationGeneration >= 1 else {
            throw APPolicyError.invalidPolicy("authorizationGeneration must be >= 1")
        }
        guard maximumOfflineAuthorizationDurationSeconds >= 0 else {
            throw APPolicyError.invalidPolicy("maximumOfflineAuthorizationDurationSeconds must not be negative")
        }
        guard sessionDurationSeconds > 0 else {
            throw APPolicyError.invalidPolicy("sessionDurationSeconds must be greater than zero")
        }
        guard revalidationIntervalSeconds > 0 else {
            throw APPolicyError.invalidPolicy("revalidationIntervalSeconds must be greater than zero")
        }
        if let minimumAppVersion, !minimumAppVersion.isEmpty,
           !APVersionComparison.isValidVersion(minimumAppVersion) {
            throw APPolicyError.invalidPolicy("minimumAppVersion is not a dotted numeric version")
        }
        if let minimumBuildNumber, !minimumBuildNumber.isEmpty,
           !APVersionComparison.isValidVersion(minimumBuildNumber) {
            throw APPolicyError.invalidPolicy("minimumBuildNumber is not numeric")
        }
    }
}

/// Outcome of evaluating a policy locally.
public enum APPolicyOutcome: Sendable, Equatable {
    case unrestricted
    case requiresAuthorization
    case maintenance(message: String)
    case lockedDown(message: String)
    case versionRestricted
    case accountRestricted
}

/// The result of evaluating a policy against the local app, device, and account.
public struct APPolicyEvaluation: Sendable, Equatable {
    public let outcome: APPolicyOutcome
    public let message: String?
    public let requiresAuthorization: Bool
    public let allowsNewAuthorizations: Bool
    public let allowsOfflineAuthorization: Bool
    public let maximumOfflineDuration: TimeInterval
    public let sessionDuration: TimeInterval
    public let revalidationInterval: TimeInterval
    public let deviceBindingRequired: Bool
    public let keepAuthorizedUsersAuthorized: Bool

    public init(
        outcome: APPolicyOutcome,
        message: String?,
        requiresAuthorization: Bool,
        allowsNewAuthorizations: Bool,
        allowsOfflineAuthorization: Bool,
        maximumOfflineDuration: TimeInterval,
        sessionDuration: TimeInterval,
        revalidationInterval: TimeInterval,
        deviceBindingRequired: Bool,
        keepAuthorizedUsersAuthorized: Bool
    ) {
        self.outcome = outcome
        self.message = message
        self.requiresAuthorization = requiresAuthorization
        self.allowsNewAuthorizations = allowsNewAuthorizations
        self.allowsOfflineAuthorization = allowsOfflineAuthorization
        self.maximumOfflineDuration = maximumOfflineDuration
        self.sessionDuration = sessionDuration
        self.revalidationInterval = revalidationInterval
        self.deviceBindingRequired = deviceBindingRequired
        self.keepAuthorizedUsersAuthorized = keepAuthorizedUsersAuthorized
    }
}

/// Pure policy evaluation. No network, storage, or UI side effects.
public struct APPolicyEvaluator: Sendable {
    public init() {}

    /// Evaluates a policy for the supplied local facts.
    public func evaluate(
        policy: APAccessPolicy,
        appVersion: String,
        buildNumber: String,
        accountID: String? = nil,
        offlineAuthorizationEnabled: Bool = true,
        maximumOfflineDurationOverride: TimeInterval? = nil,
        revalidationIntervalOverride: TimeInterval? = nil
    ) -> APPolicyEvaluation {
        let maxOffline = maximumOfflineDurationOverride ?? TimeInterval(policy.maximumOfflineAuthorizationDurationSeconds)
        let revalidation = revalidationIntervalOverride ?? TimeInterval(policy.revalidationIntervalSeconds)
        let keep = policy.keepAuthorizedUsersAuthorized && policy.provisioningEnabled
        let allowsOffline = policy.allowOfflineAuthorization && offlineAuthorizationEnabled && maxOffline > 0
        let allowsNew = policy.allowNewAuthorizations
            && policy.provisioningEnabled
            && policy.mode != .privateAccess
            && policy.mode != .maintenance
            && policy.mode != .emergencyLockdown
            && policy.mode != .publicAccess
            && policy.mode != .versionRestricted

        func make(
            _ outcome: APPolicyOutcome,
            message: String?,
            requiresAuthorization: Bool,
            allowsNewAuthorizations: Bool? = nil
        ) -> APPolicyEvaluation {
            APPolicyEvaluation(
                outcome: outcome,
                message: message,
                requiresAuthorization: requiresAuthorization,
                allowsNewAuthorizations: allowsNewAuthorizations ?? allowsNew,
                allowsOfflineAuthorization: allowsOffline,
                maximumOfflineDuration: maxOffline,
                sessionDuration: TimeInterval(policy.sessionDurationSeconds),
                revalidationInterval: revalidation,
                deviceBindingRequired: policy.deviceBindingRequired,
                keepAuthorizedUsersAuthorized: keep
            )
        }

        switch policy.mode {
        case .maintenance:
            return make(.maintenance(message: policy.maintenanceMessage ?? policy.customMessage ?? "The application is in maintenance mode."), message: policy.maintenanceMessage ?? policy.customMessage, requiresAuthorization: false)
        case .emergencyLockdown:
            let message = policy.maintenanceMessage ?? policy.customMessage ?? "Access is temporarily locked down."
            return make(.lockedDown(message: message), message: message, requiresAuthorization: false)
        default:
            break
        }

        if !policy.versionPolicy.isSatisfied(byAppVersion: appVersion, buildNumber: buildNumber) {
            let message = policy.customMessage ?? "This application version is no longer supported."
            return make(.versionRestricted, message: message, requiresAuthorization: false)
        }

        switch policy.mode {
        case .publicAccess, .versionRestricted:
            return make(.unrestricted, message: policy.customMessage, requiresAuthorization: false)
        case .accountRestricted:
            if let accountID, !accountID.isEmpty,
               !policy.allowedAccountIds.isEmpty,
               policy.allowedAccountIds.contains(accountID) {
                return make(.requiresAuthorization, message: policy.customMessage, requiresAuthorization: true)
            }
            if let accountID, !accountID.isEmpty, policy.allowedAccountIds.isEmpty {
                return make(.requiresAuthorization, message: policy.customMessage, requiresAuthorization: true)
            }
            let message = policy.customMessage ?? "This account is not allowed to access the application."
            return make(.accountRestricted, message: message, requiresAuthorization: true, allowsNewAuthorizations: false)
        case .privateAccess:
            return make(.requiresAuthorization, message: policy.customMessage, requiresAuthorization: true, allowsNewAuthorizations: false)
        case .accessCodeRequired, .authorizedDevicesOnly:
            return make(.requiresAuthorization, message: policy.customMessage, requiresAuthorization: true)
        case .maintenance, .emergencyLockdown:
            return make(.requiresAuthorization, message: policy.customMessage, requiresAuthorization: true)
        }
    }
}

/// Numeric version and build comparison helpers.
public enum APVersionComparison {
    /// True when the string is a dotted numeric version such as `1.2.3`.
    public static func isValidVersion(_ value: String) -> Bool {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard !parts.isEmpty else { return false }
        return parts.allSatisfy { part in
            !part.isEmpty && part.allSatisfy { $0.isASCII && $0.isNumber }
        }
    }

    /// Compares dotted numeric versions. Missing trailing components count as zero.
    public static func compare(_ lhs: String, _ rhs: String) -> Int {
        let left = lhs.split(separator: ".").map { Int($0) ?? 0 }
        let right = rhs.split(separator: ".").map { Int($0) ?? 0 }
        let count = max(left.count, right.count)
        for index in 0..<count {
            let a = index < left.count ? left[index] : 0
            let b = index < right.count ? right[index] : 0
            if a != b { return a < b ? -1 : 1 }
        }
        return 0
    }

    /// Compares build numbers numerically when both are numeric, otherwise lexicographically.
    public static func compareBuild(_ lhs: String, _ rhs: String) -> Int {
        if let a = Int(lhs), let b = Int(rhs) {
            return a == b ? 0 : (a < b ? -1 : 1)
        }
        if lhs == rhs { return 0 }
        return lhs < rhs ? -1 : 1
    }
}
