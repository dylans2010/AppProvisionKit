import Foundation

/// Emergency controls delivered through a verified snapshot. Emergency
/// restrictions apply when the client receives and verifies the applicable
/// policy. Offline clients cannot receive immediate remote revocation updates.
public struct APEmergencyPolicy: Codable, Sendable, Equatable {
    public let suspendRedemptions: Bool
    public let suspendAccessRequests: Bool
    public let revokeAuthorizations: Bool
    public let reason: String?

    public init(suspendRedemptions: Bool = false, suspendAccessRequests: Bool = false, revokeAuthorizations: Bool = false, reason: String? = nil) {
        self.suspendRedemptions = suspendRedemptions
        self.suspendAccessRequests = suspendAccessRequests
        self.revokeAuthorizations = revokeAuthorizations
        self.reason = reason
    }

    private enum CodingKeys: String, CodingKey {
        case suspendRedemptions, suspendAccessRequests, revokeAuthorizations, reason
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        suspendRedemptions = try container.decodeIfPresent(Bool.self, forKey: .suspendRedemptions) ?? false
        suspendAccessRequests = try container.decodeIfPresent(Bool.self, forKey: .suspendAccessRequests) ?? false
        revokeAuthorizations = try container.decodeIfPresent(Bool.self, forKey: .revokeAuthorizations) ?? false
        reason = try container.decodeIfPresent(String.self, forKey: .reason)
    }
}

/// A maintenance policy definition used for local evaluation and diagnostics.
/// The server evaluator is authoritative for snapshots.
public struct APMaintenancePolicy: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let name: String?
    public let reason: String?
    public let message: String?
    public let supportURL: String?
    public let environment: APEnvironment?
    public let platforms: [String]
    public let channelKeys: [String]
    public let versions: [String]
    public let startsAt: Date?
    public let expectedEndAt: Date?
    public let restrictedAccess: Bool
    public let allowedProfileIds: [String]
    public let allowedInstallationIds: [String]
    public let enabled: Bool

    public init(
        id: String? = nil,
        name: String? = nil,
        reason: String? = nil,
        message: String? = nil,
        supportURL: String? = nil,
        environment: APEnvironment? = nil,
        platforms: [String] = [],
        channelKeys: [String] = [],
        versions: [String] = [],
        startsAt: Date? = nil,
        expectedEndAt: Date? = nil,
        restrictedAccess: Bool = false,
        allowedProfileIds: [String] = [],
        allowedInstallationIds: [String] = [],
        enabled: Bool = true
    ) {
        self.id = id
        self.name = name
        self.reason = reason
        self.message = message
        self.supportURL = supportURL
        self.environment = environment
        self.platforms = platforms
        self.channelKeys = channelKeys
        self.versions = versions
        self.startsAt = startsAt
        self.expectedEndAt = expectedEndAt
        self.restrictedAccess = restrictedAccess
        self.allowedProfileIds = allowedProfileIds
        self.allowedInstallationIds = allowedInstallationIds
        self.enabled = enabled
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, reason, message, supportURL, environment, platforms, channelKeys, versions, startsAt, expectedEndAt, restrictedAccess, allowedProfileIds, allowedInstallationIds, enabled
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name)
        reason = try container.decodeIfPresent(String.self, forKey: .reason)
        message = try container.decodeIfPresent(String.self, forKey: .message)
        supportURL = try container.decodeIfPresent(String.self, forKey: .supportURL)
        environment = try container.decodeIfPresent(APEnvironment.self, forKey: .environment)
        platforms = try container.decodeIfPresent([String].self, forKey: .platforms) ?? []
        channelKeys = try container.decodeIfPresent([String].self, forKey: .channelKeys) ?? []
        versions = try container.decodeIfPresent([String].self, forKey: .versions) ?? []
        startsAt = try container.decodeIfPresent(Date.self, forKey: .startsAt)
        expectedEndAt = try container.decodeIfPresent(Date.self, forKey: .expectedEndAt)
        restrictedAccess = try container.decodeIfPresent(Bool.self, forKey: .restrictedAccess) ?? false
        allowedProfileIds = try container.decodeIfPresent([String].self, forKey: .allowedProfileIds) ?? []
        allowedInstallationIds = try container.decodeIfPresent([String].self, forKey: .allowedInstallationIds) ?? []
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }
}

/// The evaluated maintenance state carried in snapshots.
public struct APMaintenanceState: Codable, Sendable, Equatable {
    public let active: Bool
    public let message: String?
    public let reason: String?
    public let supportURL: String?
    public let expectedEndAt: Date?
    public let restrictedAccess: Bool
    public let emergency: APEmergencyPolicy?

    public init(active: Bool, message: String? = nil, reason: String? = nil, supportURL: String? = nil, expectedEndAt: Date? = nil, restrictedAccess: Bool = false, emergency: APEmergencyPolicy? = nil) {
        self.active = active
        self.message = message
        self.reason = reason
        self.supportURL = supportURL
        self.expectedEndAt = expectedEndAt
        self.restrictedAccess = restrictedAccess
        self.emergency = emergency
    }

    /// A state that is not in maintenance.
    public static let inactive = APMaintenanceState(active: false)
}

/// Interprets emergency policies received in a verified snapshot.
public struct APEmergencyAccessController: Sendable, Equatable {
    public let policy: APEmergencyPolicy?

    public init(policy: APEmergencyPolicy?) {
        self.policy = policy
    }

    /// True when new code redemptions are temporarily suspended.
    public var suspendsRedemptions: Bool { policy?.suspendRedemptions ?? false }

    /// True when new access requests are temporarily suspended.
    public var suspendsAccessRequests: Bool { policy?.suspendAccessRequests ?? false }

    /// True when existing authorizations must be invalidated.
    public var revokesAuthorizations: Bool { policy?.revokeAuthorizations ?? false }

    /// True when a stored session issued before the revocation cutoff must be treated as revoked.
    public func shouldRevokeAuthorization(issuedAt: Date, revocationCutoff: Date?) -> Bool {
        guard revokesAuthorizations, let revocationCutoff else { return false }
        return issuedAt < revocationCutoff
    }
}

/// The last verified maintenance state, plus local evaluation helpers.
public actor APMaintenanceManager {
    private var publicState: APMaintenanceState = .inactive
    private var authorizedState: APMaintenanceState?
    private var policies: [APMaintenancePolicy] = []
    private let clock: any APClock

    public init(clock: any APClock = APSystemClock()) {
        self.clock = clock
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        publicState = snapshot.publicState.maintenance
        authorizedState = snapshot.authorized?.maintenance
    }

    /// The current verified maintenance state (authorized state preferred).
    public var state: APMaintenanceState {
        authorizedState ?? publicState
    }

    /// True when the verified snapshot places this installation in maintenance.
    public var isActive: Bool { state.active }

    /// The emergency access controller for the current state.
    public var emergencyController: APEmergencyAccessController {
        APEmergencyAccessController(policy: state.emergency)
    }

    /// Sets a local maintenance policy catalog for diagnostics and simulation.
    public func configure(policies: [APMaintenancePolicy]) {
        self.policies = policies
    }

    /// Evaluates local maintenance policies using the same rules as the server.
    public func evaluateLocal(context: APFeatureFlagContext, profileIDs: [String] = []) -> APMaintenanceState {
        let now = context.now
        let active = policies.filter { policy in
            guard policy.enabled else { return false }
            if let environment = policy.environment, environment != context.environment { return false }
            if let startsAt = policy.startsAt, startsAt > now { return false }
            if let endsAt = policy.expectedEndAt, endsAt <= now { return false }
            if !policy.platforms.isEmpty {
                guard let platform = context.platform?.lowercased(), policy.platforms.map({ $0.lowercased() }).contains(platform) else { return false }
            }
            if !policy.channelKeys.isEmpty {
                guard let channelKey = context.channelKey, policy.channelKeys.contains(channelKey) else { return false }
            }
            if !policy.versions.isEmpty, !policy.versions.contains(context.appVersion) { return false }
            return true
        }
        guard let first = active.first else { return .inactive }
        let allowedProfiles = Set(active.flatMap { $0.allowedProfileIds })
        let allowedInstallations = Set(active.flatMap { $0.allowedInstallationIds })
        let restricted = active.contains { $0.restrictedAccess }
        let allowedForTarget = restricted && (profileIDs.contains(where: { allowedProfiles.contains($0) }) || allowedInstallations.contains(context.installationID))
        return APMaintenanceState(
            active: !allowedForTarget,
            message: (first.message?.isEmpty ?? true) ? nil : first.message,
            reason: (first.reason?.isEmpty ?? true) ? nil : first.reason,
            supportURL: first.supportURL,
            expectedEndAt: first.expectedEndAt,
            restrictedAccess: restricted,
            emergency: state.emergency
        )
    }

    /// Re-evaluates and returns the current state.
    @discardableResult
    public func refresh() -> APMaintenanceState {
        state
    }
}
