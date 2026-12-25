import Foundation

/// A typed feature flag identifier. String literals convert automatically:
/// `await manager.provision.features.isEnabled("new.search.engine", default: false)`.
public struct APFeatureFlagID: RawRepresentable, Hashable, Sendable, Codable, ExpressibleByStringLiteral, CustomStringConvertible {
    public let rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }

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

/// The value type of a feature flag as configured in the console.
public enum APFeatureFlagType: String, Codable, Sendable {
    case boolean
    case string
    case integer
    case number
    case json

    init(serverType: String) {
        self = APFeatureFlagType(rawValue: serverType) ?? .json
    }
}

/// A feature flag value: Boolean, String, Integer, Double, or structured JSON.
public enum APFeatureFlagValue: Codable, Sendable, Equatable {
    case boolean(Bool)
    case string(String)
    case integer(Int)
    case double(Double)
    case json(APJSONValue)

    public init(from decoder: Decoder) throws {
        let value = try APJSONValue(from: decoder)
        self = APFeatureFlagValue(json: value)
    }

    public func encode(to encoder: Encoder) throws {
        try jsonValue.encode(to: encoder)
    }

    /// Creates a value from raw JSON without losing its structure.
    public init(json: APJSONValue) {
        switch json {
        case .bool(let value): self = .boolean(value)
        case .int(let value): self = .integer(value)
        case .double(let value): self = .double(value)
        case .string(let value): self = .string(value)
        default: self = .json(json)
        }
    }

    /// The value as raw JSON.
    public var jsonValue: APJSONValue {
        switch self {
        case .boolean(let value): return .bool(value)
        case .string(let value): return .string(value)
        case .integer(let value): return .int(value)
        case .double(let value): return .double(value)
        case .json(let value): return value
        }
    }

    public var boolValue: Bool? {
        if case .boolean(let value) = self { return value }
        return nil
    }

    public var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    public var integerValue: Int? {
        if case .integer(let value) = self { return value }
        if case .double(let value) = self, value.isFinite, value == value.rounded(), abs(value) <= Double(Int.max) { return Int(value) }
        return nil
    }

    public var doubleValue: Double? {
        switch self {
        case .double(let value): return value
        case .integer(let value): return Double(value)
        default: return nil
        }
    }

    /// True when this value is valid for the specified flag type.
    public func isValid(for type: APFeatureFlagType) -> Bool {
        switch type {
        case .boolean:
            if case .boolean = self { return true }
            return false
        case .string:
            if case .string = self { return true }
            return false
        case .integer:
            if case .integer = self { return true }
            return false
        case .number:
            switch self {
            case .double, .integer: return true
            default: return false
            }
        case .json:
            return true
        }
    }
}

/// The source of an evaluated feature flag value.
public enum APFeatureFlagSource: String, Codable, Sendable {
    case `default` = "default"
    case flagDefault = "flag_default"
    case rule = "rule"
    case channelOverride = "channel_override"
    case fallback = "fallback"
    case snapshot = "snapshot"
}

/// An evaluated feature flag entry as carried in an application snapshot.
public struct APFeatureFlagSnapshot: Codable, Sendable, Equatable {
    public let value: APJSONValue
    public let type: String
    public let revision: Int
    public let source: String
    public let reason: String?

    public init(value: APJSONValue, type: String, revision: Int, source: String, reason: String? = nil) {
        self.value = value
        self.type = type
        self.revision = revision
        self.source = source
        self.reason = reason
    }

    public var flagType: APFeatureFlagType { APFeatureFlagType(serverType: type) }
    public var flagSource: APFeatureFlagSource { APFeatureFlagSource(rawValue: source) ?? .fallback }
}

/// The result of reading a feature flag.
public struct APFeatureFlagAssignment: Sendable, Equatable {
    public let flagID: APFeatureFlagID
    public let value: APFeatureFlagValue?
    public let source: APFeatureFlagSource
    public let revision: Int?
    public let reason: String?
    public let usedDefault: Bool

    public init(flagID: APFeatureFlagID, value: APFeatureFlagValue?, source: APFeatureFlagSource, revision: Int? = nil, reason: String? = nil, usedDefault: Bool = false) {
        self.flagID = flagID
        self.value = value
        self.source = source
        self.revision = revision
        self.reason = reason
        self.usedDefault = usedDefault
    }
}

/// A change notification for a feature flag value.
public struct APFeatureFlagUpdate: Sendable, Equatable {
    public let flagID: APFeatureFlagID
    public let previousValue: APFeatureFlagValue?
    public let value: APFeatureFlagValue?
    public let revision: Int?
    public let changedAt: Date

    public init(flagID: APFeatureFlagID, previousValue: APFeatureFlagValue?, value: APFeatureFlagValue?, revision: Int? = nil, changedAt: Date = Date()) {
        self.flagID = flagID
        self.previousValue = previousValue
        self.value = value
        self.revision = revision
        self.changedAt = changedAt
    }
}

/// Targeting conditions shared by feature flag rules, rollouts, and targeted
/// configuration overrides. Mirrors the console record field names.
public struct APFeatureTargetingRules: Codable, Sendable, Equatable {
    public let environments: [APEnvironment]?
    public let platforms: [String]?
    public let groupIds: [String]?
    public let capabilityIds: [String]?
    public let profileIds: [String]?
    public let channelIds: [String]?
    public let installationIds: [String]?
    public let minimumAppVersion: String?
    public let maximumAppVersion: String?
    public let minimumBuildNumber: String?
    public let percentage: Double?
    public let rolloutId: String?

    public init(
        environments: [APEnvironment]? = nil,
        platforms: [String]? = nil,
        groupIds: [String]? = nil,
        capabilityIds: [String]? = nil,
        profileIds: [String]? = nil,
        channelIds: [String]? = nil,
        installationIds: [String]? = nil,
        minimumAppVersion: String? = nil,
        maximumAppVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        percentage: Double? = nil,
        rolloutId: String? = nil
    ) {
        self.environments = environments
        self.platforms = platforms
        self.groupIds = groupIds
        self.capabilityIds = capabilityIds
        self.profileIds = profileIds
        self.channelIds = channelIds
        self.installationIds = installationIds
        self.minimumAppVersion = minimumAppVersion
        self.maximumAppVersion = maximumAppVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.percentage = percentage
        self.rolloutId = rolloutId
    }
}

/// A single feature flag targeting rule. Higher `priority` wins; ties break by `id`.
public struct APFeatureFlagRule: Codable, Sendable, Equatable {
    public let id: String
    public let description: String?
    public let priority: Int
    public let conditions: APFeatureTargetingRules
    public let value: APJSONValue?

    public init(id: String, description: String? = nil, priority: Int = 0, conditions: APFeatureTargetingRules, value: APJSONValue?) {
        self.id = id
        self.description = description
        self.priority = priority
        self.conditions = conditions
        self.value = value
    }
}

/// A feature flag definition used for local evaluation in tests and diagnostics.
public struct APFeatureFlag: Codable, Sendable, Equatable {
    public let id: String?
    public let key: String
    public let name: String?
    public let description: String?
    public let type: APFeatureFlagType
    public let defaultValue: APJSONValue?
    public let rules: [APFeatureFlagRule]
    public let rollout: APFeatureTargetingRules
    public let enabled: Bool
    public let archived: Bool
    public let activationAt: Date?
    public let expiresAt: Date?
    public let revision: Int?

    public init(
        id: String? = nil,
        key: String,
        name: String? = nil,
        description: String? = nil,
        type: APFeatureFlagType = .boolean,
        defaultValue: APJSONValue? = nil,
        rules: [APFeatureFlagRule] = [],
        rollout: APFeatureTargetingRules = APFeatureTargetingRules(),
        enabled: Bool = true,
        archived: Bool = false,
        activationAt: Date? = nil,
        expiresAt: Date? = nil,
        revision: Int? = nil
    ) {
        self.id = id
        self.key = key
        self.name = name
        self.description = description
        self.type = type
        self.defaultValue = defaultValue
        self.rules = rules
        self.rollout = rollout
        self.enabled = enabled
        self.archived = archived
        self.activationAt = activationAt
        self.expiresAt = expiresAt
        self.revision = revision
    }

    private enum CodingKeys: String, CodingKey {
        case id, key, name, description, type, defaultValue, rules, rollout, enabled, archived, activationAt, expiresAt, revision
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        key = try container.decode(String.self, forKey: .key)
        name = try container.decodeIfPresent(String.self, forKey: .name)
        description = try container.decodeIfPresent(String.self, forKey: .description)
        type = APFeatureFlagType(rawValue: try container.decodeIfPresent(String.self, forKey: .type) ?? "boolean") ?? .boolean
        defaultValue = try container.decodeIfPresent(APJSONValue.self, forKey: .defaultValue)
        rules = try container.decodeIfPresent([APFeatureFlagRule].self, forKey: .rules) ?? []
        rollout = try container.decodeIfPresent(APFeatureTargetingRules.self, forKey: .rollout) ?? APFeatureTargetingRules()
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        archived = try container.decodeIfPresent(Bool.self, forKey: .archived) ?? false
        activationAt = try container.decodeIfPresent(Date.self, forKey: .activationAt)
        expiresAt = try container.decodeIfPresent(Date.self, forKey: .expiresAt)
        revision = try container.decodeIfPresent(Int.self, forKey: .revision)
    }
}

/// The context used for local feature flag and targeting evaluation.
public struct APFeatureFlagContext: Sendable, Equatable {
    public let applicationID: String
    public let environment: APEnvironment
    public let installationID: String
    public let platform: String?
    public let appVersion: String
    public let buildNumber: String
    public let accountID: String?
    public let groupIDs: [String]
    public let capabilityIDs: [String]
    public let profileIDs: [String]
    public let channelKey: String?
    public let now: Date

    public init(
        applicationID: String,
        environment: APEnvironment,
        installationID: String,
        platform: String? = nil,
        appVersion: String = "1.0.0",
        buildNumber: String = "1",
        accountID: String? = nil,
        groupIDs: [String] = [],
        capabilityIDs: [String] = [],
        profileIDs: [String] = [],
        channelKey: String? = nil,
        now: Date = Date()
    ) {
        self.applicationID = applicationID
        self.environment = environment
        self.installationID = installationID
        self.platform = platform
        self.appVersion = appVersion
        self.buildNumber = buildNumber
        self.accountID = accountID
        self.groupIDs = groupIDs
        self.capabilityIDs = capabilityIDs
        self.profileIDs = profileIDs
        self.channelKey = channelKey
        self.now = now
    }

    /// Builds a context from the manager's configuration and installation identity.
    public init(configuration: APConfiguration, installationID: String, platform: String? = nil, channelKey: String? = nil, now: Date = Date()) {
        self.init(
            applicationID: configuration.applicationID,
            environment: configuration.environment,
            installationID: installationID,
            platform: platform,
            appVersion: configuration.appVersion,
            buildNumber: configuration.buildNumber,
            accountID: configuration.accountIdentity,
            channelKey: channelKey,
            now: now
        )
    }
}

/// The complete set of evaluated feature values for the current snapshot.
public struct APFeatureFlagSnapshotCollection: Codable, Sendable, Equatable {
    public let values: [String: APFeatureFlagSnapshot]

    public init(values: [String: APFeatureFlagSnapshot]) {
        self.values = values
    }
}

/// Pure feature flag evaluation for local configurations. The rules match the
/// server evaluator: missing, archived, disabled, before activation, or after
/// expiry flags use the caller default; a malformed rule value falls back to
/// the caller default; otherwise the highest-priority matching rule wins.
///
/// Feature flags are product configuration only. They never grant access or
/// override a denied capability.
public struct APFeatureFlagEvaluator: Sendable {
    public init() {}

    /// Returns true when the targeting conditions match the context.
    public func matches(_ rules: APFeatureTargetingRules, context: APFeatureFlagContext, rollouts: [String: APRollout] = [:]) -> Bool {
        if let environments = rules.environments, !environments.isEmpty, !environments.contains(context.environment) { return false }
        if let platforms = rules.platforms, !platforms.isEmpty {
            guard let platform = context.platform?.lowercased(), platforms.map({ $0.lowercased() }).contains(platform) else { return false }
        }
        if let groupIds = rules.groupIds, !groupIds.isEmpty, !groupIds.contains(where: { context.groupIDs.contains($0) }) { return false }
        if let capabilityIds = rules.capabilityIds, !capabilityIds.isEmpty, !capabilityIds.contains(where: { context.capabilityIDs.contains($0) }) { return false }
        if let profileIds = rules.profileIds, !profileIds.isEmpty, !profileIds.contains(where: { context.profileIDs.contains($0) }) { return false }
        if let channelIds = rules.channelIds, !channelIds.isEmpty {
            guard let channelKey = context.channelKey, channelIds.contains(channelKey) else { return false }
        }
        if let installationIds = rules.installationIds, !installationIds.isEmpty, !installationIds.contains(context.installationID) { return false }
        if let minimum = rules.minimumAppVersion, APVersionComparator.compare(context.appVersion, minimum) < 0 { return false }
        if let maximum = rules.maximumAppVersion, APVersionComparator.compare(context.appVersion, maximum) > 0 { return false }
        if let minimumBuild = rules.minimumBuildNumber, APVersionComparator.compareBuild(context.buildNumber, minimumBuild) < 0 { return false }
        if let percentage = rules.percentage {
            let bucket = APRolloutBucket(seed: "targeting:\(context.applicationID)", installationID: context.installationID)
            if !bucket.isInPercentage(percentage) { return false }
        }
        if let rolloutID = rules.rolloutId {
            guard let rollout = rollouts[rolloutID] else { return false }
            if !APRolloutEvaluator().isAssigned(rollout, context: context, rollouts: rollouts) { return false }
        }
        return true
    }

    /// Evaluates a feature flag definition against a context.
    public func evaluate(_ flag: APFeatureFlag?, context: APFeatureFlagContext, default defaultValue: APFeatureFlagValue, channelOverrides: [String: APJSONValue]? = nil, rollouts: [String: APRollout] = [:]) -> APFeatureFlagAssignment {
        let flagID = APFeatureFlagID(flag?.key ?? "")
        guard let flag, !flag.archived, flag.enabled else {
            let reason = flag == nil ? "missing_flag" : (flag!.archived ? "archived_flag" : "disabled_flag")
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .default, revision: flag?.revision, reason: reason, usedDefault: true)
        }
        if let activationAt = flag.activationAt, activationAt > context.now {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .default, revision: flag.revision, reason: "not_yet_active", usedDefault: true)
        }
        if let expiresAt = flag.expiresAt, expiresAt <= context.now {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .default, revision: flag.revision, reason: "expired_flag", usedDefault: true)
        }
        if !matches(flag.rollout, context: context, rollouts: rollouts) {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .default, revision: flag.revision, reason: "rollout_excluded", usedDefault: true)
        }
        if let overrides = channelOverrides, context.channelKey != nil, let raw = overrides[flag.key] {
            let override = APFeatureFlagValue(json: raw)
            if override.isValid(for: flag.type) {
                return APFeatureFlagAssignment(flagID: flagID, value: override, source: .channelOverride, revision: flag.revision, reason: nil)
            }
        }
        let sortedRules = flag.rules.sorted { $0.priority != $1.priority ? $0.priority > $1.priority : $0.id < $1.id }
        for rule in sortedRules {
            guard matches(rule.conditions, context: context, rollouts: rollouts) else { continue }
            guard let rawValue = rule.value else {
                return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .fallback, revision: flag.revision, reason: "malformed_rule_value", usedDefault: true)
            }
            let value = APFeatureFlagValue(json: rawValue)
            guard value.isValid(for: flag.type) else {
                return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .fallback, revision: flag.revision, reason: "malformed_rule_value", usedDefault: true)
            }
            return APFeatureFlagAssignment(flagID: flagID, value: value, source: .rule, revision: flag.revision, reason: nil)
        }
        guard let rawDefault = flag.defaultValue else {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .fallback, revision: flag.revision, reason: "malformed_default_value", usedDefault: true)
        }
        let flagDefault = APFeatureFlagValue(json: rawDefault)
        guard flagDefault.isValid(for: flag.type) else {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .fallback, revision: flag.revision, reason: "malformed_default_value", usedDefault: true)
        }
        return APFeatureFlagAssignment(flagID: flagID, value: flagDefault, source: .flagDefault, revision: flag.revision, reason: nil)
    }
}

/// Reads cached feature flag values from the latest verified snapshot.
///
/// Reads are local and cheap. Values refresh when `APProvisionManager` fetches
/// and verifies a new snapshot (`initialize`, `redeemCode`, `refreshAccess`).
/// A missing flag, a malformed value, or an unavailable snapshot returns the
/// caller-supplied default. Feature flags never grant security capabilities.
public actor APFeatureManager {
    private var entries: [String: APFeatureFlagSnapshot] = [:]
    private var authorizedEntries: [String: APFeatureFlagSnapshot] = [:]
    private let clock: any APClock
    private let evaluator = APFeatureFlagEvaluator()

    public init(clock: any APClock = APSystemClock()) {
        self.clock = clock
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        entries = snapshot.publicState.features
        authorizedEntries = snapshot.authorized?.features ?? [:]
    }

    /// Re-evaluates the cached snapshot entries and returns the current assignments.
    @discardableResult
    public func refresh() -> [APFeatureFlagAssignment] {
        allAssignments()
    }

    private func entry(for flagID: APFeatureFlagID) -> APFeatureFlagSnapshot? {
        authorizedEntries[flagID.rawValue] ?? entries[flagID.rawValue]
    }

    /// The raw evaluated entry from the snapshot, if present.
    public func evaluatedSnapshot(for flagID: APFeatureFlagID) -> APFeatureFlagSnapshot? {
        entry(for: flagID)
    }

    /// Returns the complete assignment with the caller default applied when needed.
    public func assignment(for flagID: APFeatureFlagID, default defaultValue: APFeatureFlagValue) -> APFeatureFlagAssignment {
        guard let entry = entry(for: flagID) else {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .default, revision: nil, reason: "missing_flag", usedDefault: true)
        }
        let value = APFeatureFlagValue(json: entry.value)
        guard value.isValid(for: entry.flagType) else {
            return APFeatureFlagAssignment(flagID: flagID, value: defaultValue, source: .fallback, revision: entry.revision, reason: "malformed_value", usedDefault: true)
        }
        return APFeatureFlagAssignment(flagID: flagID, value: value, source: entry.flagSource == .default || entry.flagSource == .fallback ? entry.flagSource : .snapshot, revision: entry.revision, reason: entry.reason, usedDefault: entry.flagSource == .default || entry.flagSource == .fallback)
    }

    /// Returns true when the flag evaluates to the Boolean `true`. Missing or malformed values return `defaultValue`.
    public func isEnabled(_ flagID: APFeatureFlagID, default defaultValue: Bool = false) -> Bool {
        guard let entry = entry(for: flagID), entry.value.boolValue != nil, entry.flagType == .boolean else { return defaultValue }
        return entry.value.boolValue ?? defaultValue
    }

    /// Returns the Boolean value of a flag, or the supplied default.
    public func boolean(_ flagID: APFeatureFlagID, default defaultValue: Bool = false) -> Bool {
        isEnabled(flagID, default: defaultValue)
    }

    /// Returns the string value of a flag, or the supplied default.
    public func string(_ flagID: APFeatureFlagID, default defaultValue: String = "") -> String {
        guard let entry = entry(for: flagID), entry.flagType == .string, let value = entry.value.stringValue else { return defaultValue }
        return value
    }

    /// Returns the integer value of a flag, or the supplied default.
    public func integer(_ flagID: APFeatureFlagID, default defaultValue: Int = 0) -> Int {
        guard let entry = entry(for: flagID), entry.flagType == .integer, let value = entry.value.intValue else { return defaultValue }
        return value
    }

    /// Returns the floating-point value of a flag, or the supplied default.
    public func double(_ flagID: APFeatureFlagID, default defaultValue: Double = 0) -> Double {
        guard let entry = entry(for: flagID), (entry.flagType == .number || entry.flagType == .integer), let value = entry.value.doubleValue else { return defaultValue }
        return value
    }

    /// Returns the raw JSON value of a flag, or the supplied default.
    public func json(_ flagID: APFeatureFlagID, default defaultValue: APJSONValue = .null) -> APJSONValue {
        guard let entry = entry(for: flagID), entry.value != .null else { return defaultValue }
        return entry.value
    }

    /// Decodes a structured JSON flag into a developer-defined `Decodable` model.
    public func decode<T: Decodable & Sendable>(_ flagID: APFeatureFlagID, as type: T.Type, default defaultValue: T) -> T {
        guard let entry = entry(for: flagID) else { return defaultValue }
        return (try? entry.value.decoded(T.self)) ?? defaultValue
    }

    /// All flag assignments currently present in the snapshot.
    public func allAssignments() -> [APFeatureFlagAssignment] {
        let keys = Set(entries.keys).union(authorizedEntries.keys).sorted()
        return keys.map { key in
            let flagID = APFeatureFlagID(key)
            let entry = entry(for: flagID)
            return APFeatureFlagAssignment(
                flagID: flagID,
                value: entry.map { APFeatureFlagValue(json: $0.value) },
                source: entry.map { $0.flagSource == .default || $0.flagSource == .fallback ? $0.flagSource : .snapshot } ?? .default,
                revision: entry?.revision,
                reason: entry?.reason,
                usedDefault: entry == nil || entry?.flagSource == .default || entry?.flagSource == .fallback
            )
        }
    }

    /// All flag keys known to the latest snapshot.
    public var knownFlags: [APFeatureFlagID] {
        Set(entries.keys).union(authorizedEntries.keys).sorted().map { APFeatureFlagID($0) }
    }

    /// Evaluates a locally configured flag using the pure evaluator. Intended for
    /// diagnostics, tests, and offline simulations; snapshot values are authoritative at runtime.
    public func evaluateLocal(flag: APFeatureFlag?, context: APFeatureFlagContext, default defaultValue: APFeatureFlagValue, channelOverrides: [String: APJSONValue]? = nil, rollouts: [String: APRollout] = [:]) -> APFeatureFlagAssignment {
        evaluator.evaluate(flag, context: context, default: defaultValue, channelOverrides: channelOverrides, rollouts: rollouts)
    }
}
