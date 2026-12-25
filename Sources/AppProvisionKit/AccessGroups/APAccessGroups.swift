import Foundation

/// Group-specific restrictions. A denied capability always wins.
public struct APAccessGroupRestrictions: Codable, Sendable, Equatable {
    public let deviceBindingRequired: Bool?
    public let allowOfflineAuthorization: Bool?
    public let minimumAppVersion: String?
    public let deniedCapabilities: [String]?

    public init(deviceBindingRequired: Bool? = nil, allowOfflineAuthorization: Bool? = nil, minimumAppVersion: String? = nil, deniedCapabilities: [String]? = nil) {
        self.deviceBindingRequired = deviceBindingRequired
        self.allowOfflineAuthorization = allowOfflineAuthorization
        self.minimumAppVersion = minimumAppVersion
        self.deniedCapabilities = deniedCapabilities
    }
}

/// A reusable access-group policy definition for local evaluation and diagnostics.
public struct APAccessGroupPolicy: Codable, Sendable, Equatable {
    public let environments: [APEnvironment]
    public let capabilities: [String]
    public let profileIds: [String]
    public let featureFlagTargets: [String]
    public let configurationTargets: [String]
    public let releaseChannelId: String?
    public let restrictions: APAccessGroupRestrictions?

    public init(environments: [APEnvironment] = APEnvironment.allCases, capabilities: [String] = [], profileIds: [String] = [], featureFlagTargets: [String] = [], configurationTargets: [String] = [], releaseChannelId: String? = nil, restrictions: APAccessGroupRestrictions? = nil) {
        self.environments = environments
        self.capabilities = capabilities
        self.profileIds = profileIds
        self.featureFlagTargets = featureFlagTargets
        self.configurationTargets = configurationTargets
        self.releaseChannelId = releaseChannelId
        self.restrictions = restrictions
    }
}

/// An application-specific (optionally organization-scoped) access group.
///
/// Group membership is authoritative on the server only. The SDK never trusts
/// client-supplied membership: active groups come from the verified snapshot's
/// authorized section, which the server computes from stored memberships.
public struct APAccessGroup: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let applicationId: String?
    public let name: String
    public let description: String?
    public let organizationId: String?
    public let environments: [APEnvironment]?
    public let capabilities: [String]?
    public let profileIds: [String]?
    public let restrictions: APAccessGroupRestrictions?
    public let featureFlagTargets: [String]?
    public let configurationTargets: [String]?
    public let releaseChannelId: String?
    public let archived: Bool?

    public init(
        id: String? = nil,
        applicationId: String? = nil,
        name: String,
        description: String? = nil,
        organizationId: String? = nil,
        environments: [APEnvironment]? = APEnvironment.allCases,
        capabilities: [String]? = nil,
        profileIds: [String]? = nil,
        restrictions: APAccessGroupRestrictions? = nil,
        featureFlagTargets: [String]? = nil,
        configurationTargets: [String]? = nil,
        releaseChannelId: String? = nil,
        archived: Bool? = false
    ) {
        self.id = id
        self.applicationId = applicationId
        self.name = name
        self.description = description
        self.organizationId = organizationId
        self.environments = environments
        self.capabilities = capabilities
        self.profileIds = profileIds
        self.restrictions = restrictions
        self.featureFlagTargets = featureFlagTargets
        self.configurationTargets = configurationTargets
        self.releaseChannelId = releaseChannelId
        self.archived = archived
    }

    /// The identifier used for membership and snapshot references.
    public var groupID: String { id ?? name }

    /// The group policy derived from this group definition.
    public var policy: APAccessGroupPolicy {
        APAccessGroupPolicy(
            environments: environments ?? APEnvironment.allCases,
            capabilities: capabilities ?? [],
            profileIds: profileIds ?? [],
            featureFlagTargets: featureFlagTargets ?? [],
            configurationTargets: configurationTargets ?? [],
            releaseChannelId: releaseChannelId,
            restrictions: restrictions
        )
    }
}

/// The membership status of an installation or identity in a group.
public enum APAccessGroupMembershipStatus: String, Codable, Sendable {
    case active
    case removed
}

/// A stored group membership record. The console is authoritative; snapshots
/// carry only the server-computed active group identifiers.
public struct APAccessGroupMembership: Codable, Sendable, Equatable {
    public let id: String?
    public let groupId: String
    public let memberType: String?
    public let memberId: String
    public let environment: APEnvironment?
    public let status: APAccessGroupMembershipStatus
    public let expiresAt: Date?
    public let addedAt: Date?

    public init(id: String? = nil, groupId: String, memberType: String? = "installation", memberId: String, environment: APEnvironment? = nil, status: APAccessGroupMembershipStatus = .active, expiresAt: Date? = nil, addedAt: Date? = nil) {
        self.id = id
        self.groupId = groupId
        self.memberType = memberType
        self.memberId = memberId
        self.environment = environment
        self.status = status
        self.expiresAt = expiresAt
        self.addedAt = addedAt
    }
}

/// Pure group evaluation. Memberships must come from authoritative records or
/// signed snapshot data, never from client-supplied values.
public struct APAccessGroupEvaluator: Sendable {
    public init() {}

    /// Returns the sorted active group identifiers for a set of stored memberships.
    public func activeGroupIDs(groups: [APAccessGroup], memberships: [APAccessGroupMembership], environment: APEnvironment, now: Date) -> [String] {
        let byID = Dictionary(groups.map { ($0.groupID, $0) }, uniquingKeysWith: { first, _ in first })
        var result = Set<String>()
        for membership in memberships {
            guard membership.status == .active else { continue }
            if let expiresAt = membership.expiresAt, expiresAt <= now { continue }
            if let membershipEnvironment = membership.environment, membershipEnvironment != environment { continue }
            guard let group = byID[membership.groupId], group.archived != true else { continue }
            if let environments = group.environments, !environments.contains(environment) { continue }
            result.insert(group.groupID)
        }
        return result.sorted()
    }

    /// Applies group capability effects for the active group identifiers.
    /// Group denied capabilities always win over group capability grants.
    public func evaluateCapabilities(groups: [APAccessGroup], activeGroupIDs: [String], policies: [APAccessGroupPolicy] = []) -> [String: APCapabilityStatus] {
        let byID = Dictionary(groups.map { ($0.groupID, $0) }, uniquingKeysWith: { first, _ in first })
        var result: [String: APCapabilityStatus] = [:]
        var denied = Set<String>()
        for groupID in activeGroupIDs {
            guard let group = byID[groupID] else { continue }
            for capability in group.restrictions?.deniedCapabilities ?? [] { denied.insert(capability) }
        }
        for policy in policies {
            for capability in policy.restrictions?.deniedCapabilities ?? [] { denied.insert(capability) }
        }
        for groupID in activeGroupIDs {
            guard let group = byID[groupID] else { continue }
            for capability in group.capabilities ?? [] {
                if denied.contains(capability) {
                    result[capability] = APCapabilityStatus(capabilityId: capability, status: .denied, sources: ["group:\(groupID)"], expiresAt: nil, reason: "explicit_deny")
                } else if result[capability]?.status != .granted {
                    result[capability] = APCapabilityStatus(capabilityId: capability, status: .granted, sources: ["group:\(groupID)"], expiresAt: nil, reason: nil)
                }
            }
        }
        for capability in denied where result[capability]?.status != .granted || result[capability] == nil {
            result[capability] = APCapabilityStatus(capabilityId: capability, status: .denied, sources: [], expiresAt: nil, reason: "explicit_deny")
        }
        return result
    }
}

/// Reads server-authoritative group membership from the verified snapshot and
/// evaluates locally configured group catalogs.
public actor APAccessGroupManager {
    private var authorizedGroups: [APSnapshotGroupRef]?
    private var catalog: [APAccessGroup] = []
    private var memberships: [APAccessGroupMembership] = []
    private let evaluator = APAccessGroupEvaluator()

    public init() {}

    func apply(_ snapshot: APApplicationSnapshot) {
        authorizedGroups = snapshot.authorized?.groups
    }

    /// The active groups from the verified snapshot's authorized section.
    public var activeGroups: [APSnapshotGroupRef] {
        authorizedGroups ?? []
    }

    /// The active group identifiers from the verified snapshot.
    public var activeGroupIDs: [String] {
        activeGroups.map(\.id)
    }

    /// True when the current installation is an active member of the group in the verified snapshot.
    public func isMember(of groupID: String) -> Bool {
        activeGroups.contains { $0.id == groupID }
    }

    /// Sets a local catalog for deterministic evaluation and diagnostics. It is never an authorization source.
    public func configure(groups: [APAccessGroup], memberships: [APAccessGroupMembership] = []) {
        catalog = groups
        self.memberships = memberships
    }

    /// Updates local membership records for evaluation (for example from a server export).
    public func setMemberships(_ memberships: [APAccessGroupMembership]) {
        self.memberships = memberships
    }

    /// Evaluates active group identifiers for an installation from local records.
    public func evaluateActiveGroupIDs(installationID: String, environment: APEnvironment, now: Date = Date()) -> [String] {
        let relevant = memberships.filter { $0.memberId == installationID }
        return evaluator.activeGroupIDs(groups: catalog, memberships: relevant, environment: environment, now: now)
    }

    /// The policy of a configured group.
    public func policy(for groupID: String) -> APAccessGroupPolicy? {
        catalog.first { $0.groupID == groupID }?.policy
    }

    /// Re-evaluates and returns the active groups.
    @discardableResult
    public func refresh() -> [APSnapshotGroupRef] {
        activeGroups
    }
}
