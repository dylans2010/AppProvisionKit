import Foundation

/// A typed application capability identifier.
///
/// Capabilities are application-defined authorization privileges evaluated by
/// AppProvisionKit. They are **not** Apple code-signing entitlements and must
/// never be represented as system entitlements.
public struct APCapabilityID: RawRepresentable, Hashable, Sendable, Codable, ExpressibleByStringLiteral, CustomStringConvertible {
    public let rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }

    /// `application.access`
    public static let applicationAccess = Self("application.access")
    /// `cloud.sync`
    public static let cloudSync = Self("cloud.sync")
    /// `experimental.features`
    public static let experimentalFeatures = Self("experimental.features")
    /// `internal.diagnostics`
    public static let internalDiagnostics = Self("internal.diagnostics")
    /// `developer.tools`
    public static let developerTools = Self("developer.tools")
    /// `advanced.export`
    public static let advancedExport = Self("advanced.export")
    /// `early.access`
    public static let earlyAccess = Self("early.access")

    public var description: String { rawValue }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        rawValue = try container.decode(String.self)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

/// A registered capability definition. Registration is managed in the console;
/// the SDK uses the catalog for diagnostics and feature gating.
public struct APCapability: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let key: String
    public let name: String
    public let description: String?
    public let dependencies: [String]
    public let archived: Bool?

    public init(id: String? = nil, key: String, name: String = "", description: String? = nil, dependencies: [String] = [], archived: Bool? = false) {
        self.id = id
        self.key = key
        self.name = name
        self.description = description
        self.dependencies = dependencies
        self.archived = archived
    }

    public var capabilityID: APCapabilityID { APCapabilityID(key) }
}

/// A capability grant or deny record. Mirrors the console record; explicit
/// denies always win over conflicting grants.
public struct APCapabilityGrant: Codable, Sendable, Equatable {
    public let id: String?
    public let capabilityId: String
    public let source: String?
    public let targetId: String?
    public let environment: String?
    public let expiresAt: Date?
    public let denied: Bool?
    public let reason: String?

    public init(id: String? = nil, capabilityId: String, source: String? = nil, targetId: String? = nil, environment: String? = nil, expiresAt: Date? = nil, denied: Bool? = false, reason: String? = nil) {
        self.id = id
        self.capabilityId = capabilityId
        self.source = source
        self.targetId = targetId
        self.environment = environment
        self.expiresAt = expiresAt
        self.denied = denied
        self.reason = reason
    }
}

/// A local capability policy for deterministic evaluation and diagnostics.
public struct APCapabilityPolicy: Sendable, Equatable {
    public let grants: [APCapabilityGrant]
    public let denies: [APCapabilityGrant]

    public init(grants: [APCapabilityGrant] = [], denies: [APCapabilityGrant] = []) {
        self.grants = grants
        self.denies = denies.map { APCapabilityGrant(id: $0.id, capabilityId: $0.capabilityId, source: $0.source, targetId: $0.targetId, environment: $0.environment, expiresAt: $0.expiresAt, denied: true, reason: $0.reason) }
    }

    /// Creates a policy with individual capability grants.
    public init(granted capabilityIDs: [APCapabilityID], denied deniedIDs: [APCapabilityID] = []) {
        self.grants = capabilityIDs.map { APCapabilityGrant(capabilityId: $0.rawValue) }
        self.denies = deniedIDs.map { APCapabilityGrant(capabilityId: $0.rawValue, denied: true) }
    }
}

/// The evaluation status of a single capability.
public struct APCapabilityStatus: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable {
        case granted
        case denied
        case expired
        case notGranted = "not_granted"
        case unknown
    }

    public let capabilityId: String
    public let status: State
    public let sources: [String]
    public let expiresAt: Date?
    public let reason: String?

    public init(capabilityId: String, status: State, sources: [String] = [], expiresAt: Date? = nil, reason: String? = nil) {
        self.capabilityId = capabilityId
        self.status = status
        self.sources = sources
        self.expiresAt = expiresAt
        self.reason = reason
    }

    /// True only when the capability is granted and not denied or expired.
    public var isGranted: Bool { status == .granted }

    private enum CodingKeys: String, CodingKey {
        case capabilityId, status, sources, expiresAt, reason
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        capabilityId = try container.decode(String.self, forKey: .capabilityId)
        let raw = try container.decodeIfPresent(String.self, forKey: .status) ?? "unknown"
        status = State(rawValue: raw) ?? .unknown
        sources = try container.decodeIfPresent([String].self, forKey: .sources) ?? []
        expiresAt = try container.decodeIfPresent(Date.self, forKey: .expiresAt)
        reason = try container.decodeIfPresent(String.self, forKey: .reason)
    }
}

/// A set of capability identifiers.
public struct APCapabilitySet: Sendable, Equatable, ExpressibleByArrayLiteral, Sequence, Codable {
    public var ids: Set<APCapabilityID>

    public init(_ ids: Set<APCapabilityID> = []) {
        self.ids = ids
    }

    public init(_ ids: [APCapabilityID]) {
        self.ids = Set(ids)
    }

    public init(arrayLiteral elements: APCapabilityID...) {
        self.ids = Set(elements)
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let values = try container.decode([String].self)
        self.ids = Set(values.map { APCapabilityID($0) })
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(ids.map(\.rawValue).sorted())
    }

    public func contains(_ capability: APCapabilityID) -> Bool { ids.contains(capability) }
    public mutating func insert(_ capability: APCapabilityID) { ids.insert(capability) }
    public mutating func remove(_ capability: APCapabilityID) { ids.remove(capability) }
    public var isEmpty: Bool { ids.isEmpty }
    public var count: Int { ids.count }
    public func makeIterator() -> Set<APCapabilityID>.Iterator { ids.makeIterator() }
}

/// Deterministic capability evaluation with explicit-deny precedence.
///
/// Denies come from capability policy records (`denied == true`), group
/// restrictions, and profile capability denies. A denied capability is never
/// granted, even when another source grants it or it was never granted at all.
public struct APCapabilityEvaluator: Sendable {
    public init() {}

    /// Evaluates capability status from grants, groups, and profiles.
    public func evaluate(
        grants: [APCapabilityGrant],
        profiles: [APProvisioningProfile] = [],
        groups: [APAccessGroup] = [],
        groupIDs: [String] = [],
        profileIDs: [String] = [],
        environment: String,
        now: Date
    ) -> [String: APCapabilityStatus] {
        var denySources: [String: [String]] = [:]
        func addDeny(_ capabilityID: String, _ source: String) {
            denySources[capabilityID, default: []].append(source)
        }
        for grant in grants where grant.denied == true {
            addDeny(grant.capabilityId, "policy:\(grant.id ?? grant.capabilityId)")
        }
        let groupById = Dictionary(groups.map { ($0.id ?? $0.name, $0) }, uniquingKeysWith: { first, _ in first })
        for groupID in groupIDs {
            guard let group = groupById[groupID], let denied = group.restrictions?.deniedCapabilities else { continue }
            for capabilityID in denied { addDeny(capabilityID, "group:\(groupID)") }
        }
        let profileById = Dictionary(profiles.compactMap { profile in profile.id.map { ($0, profile) } }, uniquingKeysWith: { first, _ in first })
        for profileID in profileIDs {
            guard let profile = profileById[profileID] else { continue }
            for capabilityID in profile.capabilityDenies { addDeny(capabilityID, "profile:\(profileID)") }
        }

        var result: [String: APCapabilityStatus] = [:]
        func seed(_ capabilityID: String, source: String, expiresAt: Date?) {
            if let deny = denySources[capabilityID], !deny.isEmpty {
                let existing = result[capabilityID]
                let sources = Array(Set((existing?.sources ?? []) + [source] + deny)).sorted()
                result[capabilityID] = APCapabilityStatus(capabilityId: capabilityID, status: .denied, sources: sources, expiresAt: expiresAt, reason: "explicit_deny")
                return
            }
            let existing = result[capabilityID]
            if existing?.status == .granted { return }
            if let expiresAt, expiresAt <= now {
                let sources = Array(Set((existing?.sources ?? []) + [source])).sorted()
                result[capabilityID] = APCapabilityStatus(capabilityId: capabilityID, status: .expired, sources: sources, expiresAt: expiresAt, reason: "expired")
                return
            }
            result[capabilityID] = APCapabilityStatus(capabilityId: capabilityID, status: .granted, sources: [source], expiresAt: expiresAt, reason: nil)
        }

        for grant in grants where grant.denied != true {
            if let grantEnvironment = grant.environment, grantEnvironment != environment { continue }
            let prefix = grant.source.map { "direct:\($0):" } ?? "direct:"
            seed(grant.capabilityId, source: prefix + (grant.id ?? grant.capabilityId), expiresAt: grant.expiresAt)
        }
        for groupID in groupIDs {
            guard let group = groupById[groupID] else { continue }
            if let environments = group.environments, !environments.map(\.rawValue).contains(environment) { continue }
            for capabilityID in group.capabilities ?? [] {
                seed(capabilityID, source: "group:\(groupID)", expiresAt: nil)
            }
        }
        for profileID in profileIDs {
            guard let profile = profileById[profileID] else { continue }
            for capabilityID in profile.capabilityGrants {
                seed(capabilityID, source: "profile:\(profileID)", expiresAt: nil)
            }
        }
        for (capabilityID, sources) in denySources where result[capabilityID] == nil {
            result[capabilityID] = APCapabilityStatus(capabilityId: capabilityID, status: .denied, sources: Array(Set(sources)).sorted(), expiresAt: nil, reason: "explicit_deny")
        }
        return result
    }

    /// Evaluates a local `APCapabilityPolicy` against a context.
    public func evaluate(policy: APCapabilityPolicy, context: APFeatureFlagContext, profiles: [APProvisioningProfile] = [], groups: [APAccessGroup] = [], profileIDs: [String] = []) -> [String: APCapabilityStatus] {
        let effectiveProfileIDs = profileIDs.isEmpty ? context.profileIDs : profileIDs
        return evaluate(
            grants: policy.grants + policy.denies,
            profiles: profiles,
            groups: groups,
            groupIDs: context.groupIDs,
            profileIDs: effectiveProfileIDs,
            environment: context.environment.rawValue,
            now: context.now
        )
    }
}

/// Reads capabilities from the verified snapshot and provides typed access.
///
/// Capabilities are verified against authoritative, signed snapshot data.
/// Locally modified values are never trusted: if no verified snapshot with an
/// authorized section is present, no capability is granted.
public actor APCapabilityManager {
    private var active: Set<APCapabilityID> = []
    private var statuses: [String: APCapabilityStatus] = [:]
    private var known: [String] = []
    private var catalog: [String: APCapability] = [:]

    public init() {}

    func apply(_ snapshot: APApplicationSnapshot) {
        known = snapshot.publicState.capabilitiesKnown
        guard let authorized = snapshot.authorized else {
            active = []
            statuses = [:]
            return
        }
        statuses = authorized.capabilities
        let revoked = Set(authorized.capabilities.filter { $0.value.status == .denied || $0.value.status == .expired }.map(\.key))
        active = Set(authorized.activeCapabilities.map { APCapabilityID($0) }).subtracting(revoked.map { APCapabilityID($0) })
    }

    /// The active capabilities from the verified snapshot. Denied or expired capabilities are never included.
    public var activeCapabilities: Set<APCapabilityID> { active }

    /// The active capabilities as a typed set.
    public var activeCapabilitySet: APCapabilitySet { APCapabilitySet(active) }

    /// The capability keys registered in the console.
    public var knownCapabilities: [APCapabilityID] { known.map { APCapabilityID($0) } }

    /// True when the capability is granted by the verified snapshot and not denied.
    public func has(_ capability: APCapabilityID) -> Bool {
        if let status = statuses[capability.rawValue] {
            if status.status == .granted { return true }
            if status.status == .denied || status.status == .expired { return false }
        }
        return active.contains(capability)
    }

    /// True when the capability is granted. String literals convert automatically.
    public func has(_ capability: String) -> Bool {
        has(APCapabilityID(capability))
    }

    /// The evaluated status of a capability.
    public func status(of capability: APCapabilityID) -> APCapabilityStatus {
        if let status = statuses[capability.rawValue] {
            if status.status == .denied { return status }
            if active.contains(capability), status.status != .granted {
                return APCapabilityStatus(capabilityId: capability.rawValue, status: .granted, sources: ["snapshot"], expiresAt: status.expiresAt, reason: nil)
            }
            return status
        }
        if active.contains(capability) {
            return APCapabilityStatus(capabilityId: capability.rawValue, status: .granted, sources: ["snapshot"], expiresAt: nil, reason: nil)
        }
        return APCapabilityStatus(capabilityId: capability.rawValue, status: .notGranted, sources: [], expiresAt: nil, reason: nil)
    }

    /// The full status map from the verified snapshot.
    public var allStatuses: [String: APCapabilityStatus] { statuses }

    /// True when the capability has an explicit deny in the verified snapshot.
    public func isDenied(_ capability: APCapabilityID) -> Bool {
        statuses[capability.rawValue]?.status == .denied
    }

    /// Registers capability metadata locally (for diagnostics; does not grant anything).
    public func register(_ capability: APCapability) {
        catalog[capability.key] = capability
    }

    /// Locally registered capability metadata.
    public var registeredCapabilities: [APCapability] {
        catalog.values.sorted { $0.key < $1.key }
    }

    /// Re-evaluates and returns the active capability set.
    @discardableResult
    public func refresh() -> Set<APCapabilityID> {
        active
    }

    /// Evaluates a local capability policy with `APCapabilityEvaluator`.
    public func evaluateLocal(policy: APCapabilityPolicy, context: APFeatureFlagContext, profiles: [APProvisioningProfile] = [], groups: [APAccessGroup] = []) -> [String: APCapabilityStatus] {
        APCapabilityEvaluator().evaluate(policy: policy, context: context, profiles: profiles, groups: groups)
    }
}
