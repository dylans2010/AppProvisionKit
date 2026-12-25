import Foundation

/// Security requirements carried by a provisioning profile.
public struct APProvisioningProfileSecurityRequirements: Codable, Sendable, Equatable {
    public let deviceBindingRequired: Bool
    public let proofOfPossessionRequired: Bool
    public let allowOfflineAuthorization: Bool
    public let minimumIntegrityLevel: String

    public init(deviceBindingRequired: Bool = false, proofOfPossessionRequired: Bool = false, allowOfflineAuthorization: Bool = true, minimumIntegrityLevel: String = "none") {
        self.deviceBindingRequired = deviceBindingRequired
        self.proofOfPossessionRequired = proofOfPossessionRequired
        self.allowOfflineAuthorization = allowOfflineAuthorization
        self.minimumIntegrityLevel = minimumIntegrityLevel
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        deviceBindingRequired = try container.decodeIfPresent(Bool.self, forKey: .deviceBindingRequired) ?? false
        proofOfPossessionRequired = try container.decodeIfPresent(Bool.self, forKey: .proofOfPossessionRequired) ?? false
        allowOfflineAuthorization = try container.decodeIfPresent(Bool.self, forKey: .allowOfflineAuthorization) ?? true
        minimumIntegrityLevel = try container.decodeIfPresent(String.self, forKey: .minimumIntegrityLevel) ?? "none"
    }
}

/// The lifecycle state of a provisioning profile for a given installation context.
public enum APProvisioningProfileState: String, Codable, Sendable, CaseIterable {
    case active
    case scheduled
    case expired
    case disabled
    case archived
    case excluded

    public var isUsable: Bool { self == .active }
}

/// A reusable provisioning profile: a named collection of access policies,
/// capabilities, security requirements, and authorization settings.
///
/// Profile changes take effect for existing authorizations on their next
/// server revalidation: snapshots are re-evaluated server-side and capability
/// or maintenance changes are reflected only in a newly verified snapshot.
public struct APProvisioningProfile: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let applicationId: String?
    public let name: String
    public let description: String?
    public let environments: [APEnvironment]
    /// Higher precedence wins when profiles conflict; ties break by id ascending.
    public let precedence: Int
    public let accessDurationSeconds: Int?
    public let sessionDurationSeconds: Int?
    public let capabilityGrants: [String]
    public let capabilityDenies: [String]
    public let groupIds: [String]
    public let deviceBindingRequired: Bool
    public let proofOfPossessionRequired: Bool
    public let allowOfflineAuthorization: Bool
    public let maximumOfflineDurationSeconds: Int?
    public let securityRequirements: APProvisioningProfileSecurityRequirements?
    public let minimumAppVersion: String?
    public let maximumAppVersion: String?
    public let minimumBuildNumber: String?
    public let activationAt: Date?
    public let expiresAt: Date?
    public let revision: Int?
    public let enabled: Bool
    public let archived: Bool
    public let builtInExample: String?

    public init(
        id: String? = nil,
        applicationId: String? = nil,
        name: String,
        description: String? = nil,
        environments: [APEnvironment] = APEnvironment.allCases,
        precedence: Int = 0,
        accessDurationSeconds: Int? = nil,
        sessionDurationSeconds: Int? = nil,
        capabilityGrants: [String] = [],
        capabilityDenies: [String] = [],
        groupIds: [String] = [],
        deviceBindingRequired: Bool = false,
        proofOfPossessionRequired: Bool = false,
        allowOfflineAuthorization: Bool = true,
        maximumOfflineDurationSeconds: Int? = nil,
        securityRequirements: APProvisioningProfileSecurityRequirements? = nil,
        minimumAppVersion: String? = nil,
        maximumAppVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        activationAt: Date? = nil,
        expiresAt: Date? = nil,
        revision: Int? = 1,
        enabled: Bool = true,
        archived: Bool = false,
        builtInExample: String? = nil
    ) {
        self.id = id
        self.applicationId = applicationId
        self.name = name
        self.description = description
        self.environments = environments
        self.precedence = precedence
        self.accessDurationSeconds = accessDurationSeconds
        self.sessionDurationSeconds = sessionDurationSeconds
        self.capabilityGrants = capabilityGrants
        self.capabilityDenies = capabilityDenies
        self.groupIds = groupIds
        self.deviceBindingRequired = deviceBindingRequired
        self.proofOfPossessionRequired = proofOfPossessionRequired
        self.allowOfflineAuthorization = allowOfflineAuthorization
        self.maximumOfflineDurationSeconds = maximumOfflineDurationSeconds
        self.securityRequirements = securityRequirements
        self.minimumAppVersion = minimumAppVersion
        self.maximumAppVersion = maximumAppVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.activationAt = activationAt
        self.expiresAt = expiresAt
        self.revision = revision
        self.enabled = enabled
        self.archived = archived
        self.builtInExample = builtInExample
    }

    /// Example profile names documented for administrators. They are never
    /// populated into production storage or into the SDK automatically.
    public static let exampleProfileNames: [String] = [
        "Internal Development",
        "Public Beta",
        "Early Access",
        "Administrator",
        "Quality Assurance",
        "Temporary Access",
        "Production Access"
    ]

    private enum CodingKeys: String, CodingKey {
        case id, applicationId, name, description, environments, precedence, accessDurationSeconds, sessionDurationSeconds
        case capabilityGrants, capabilityDenies, groupIds, deviceBindingRequired, proofOfPossessionRequired, allowOfflineAuthorization
        case maximumOfflineDurationSeconds, securityRequirements, minimumAppVersion, maximumAppVersion, minimumBuildNumber
        case activationAt, expiresAt, revision, enabled, archived, builtInExample
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        applicationId = try container.decodeIfPresent(String.self, forKey: .applicationId)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try container.decodeIfPresent(String.self, forKey: .description)
        environments = try container.decodeIfPresent([APEnvironment].self, forKey: .environments) ?? APEnvironment.allCases
        precedence = try container.decodeIfPresent(Int.self, forKey: .precedence) ?? 0
        accessDurationSeconds = try container.decodeIfPresent(Int.self, forKey: .accessDurationSeconds)
        sessionDurationSeconds = try container.decodeIfPresent(Int.self, forKey: .sessionDurationSeconds)
        capabilityGrants = try container.decodeIfPresent([String].self, forKey: .capabilityGrants) ?? []
        capabilityDenies = try container.decodeIfPresent([String].self, forKey: .capabilityDenies) ?? []
        groupIds = try container.decodeIfPresent([String].self, forKey: .groupIds) ?? []
        deviceBindingRequired = try container.decodeIfPresent(Bool.self, forKey: .deviceBindingRequired) ?? false
        proofOfPossessionRequired = try container.decodeIfPresent(Bool.self, forKey: .proofOfPossessionRequired) ?? false
        allowOfflineAuthorization = try container.decodeIfPresent(Bool.self, forKey: .allowOfflineAuthorization) ?? true
        maximumOfflineDurationSeconds = try container.decodeIfPresent(Int.self, forKey: .maximumOfflineDurationSeconds)
        securityRequirements = try container.decodeIfPresent(APProvisioningProfileSecurityRequirements.self, forKey: .securityRequirements)
        minimumAppVersion = try container.decodeIfPresent(String.self, forKey: .minimumAppVersion)
        maximumAppVersion = try container.decodeIfPresent(String.self, forKey: .maximumAppVersion)
        minimumBuildNumber = try container.decodeIfPresent(String.self, forKey: .minimumBuildNumber)
        activationAt = try container.decodeIfPresent(Date.self, forKey: .activationAt)
        expiresAt = try container.decodeIfPresent(Date.self, forKey: .expiresAt)
        revision = try container.decodeIfPresent(Int.self, forKey: .revision)
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        archived = try container.decodeIfPresent(Bool.self, forKey: .archived) ?? false
        builtInExample = try container.decodeIfPresent(String.self, forKey: .builtInExample)
    }
}

/// The kind of target a profile is assigned to.
public enum APProvisioningProfileAssignmentTarget: String, Codable, Sendable {
    case code
    case group
    case installation
    case accessRequest = "access_request"
}

/// An assignment of a provisioning profile to a code, group, installation, or access request.
public struct APProvisioningProfileAssignment: Codable, Sendable, Equatable {
    public let id: String?
    public let profileId: String
    public let targetType: APProvisioningProfileAssignmentTarget
    public let targetId: String
    public let environment: APEnvironment?
    public let assignedAt: Date?

    public init(id: String? = nil, profileId: String, targetType: APProvisioningProfileAssignmentTarget, targetId: String, environment: APEnvironment? = nil, assignedAt: Date? = nil) {
        self.id = id
        self.profileId = profileId
        self.targetType = targetType
        self.targetId = targetId
        self.environment = environment
        self.assignedAt = assignedAt
    }
}

/// A reusable configuration combining a profile catalog, assignments, and evaluation inputs.
public struct APProvisioningProfileConfiguration: Sendable, Equatable {
    public let profiles: [APProvisioningProfile]
    public let assignments: [APProvisioningProfileAssignment]
    public let environment: APEnvironment
    public let appVersion: String
    public let buildNumber: String
    public let now: Date

    public init(profiles: [APProvisioningProfile], assignments: [APProvisioningProfileAssignment] = [], environment: APEnvironment, appVersion: String = "1.0.0", buildNumber: String = "1", now: Date = Date()) {
        self.profiles = profiles
        self.assignments = assignments
        self.environment = environment
        self.appVersion = appVersion
        self.buildNumber = buildNumber
        self.now = now
    }

    /// The profile identifiers assigned to a specific target.
    public func assignedProfileIDs(targetType: APProvisioningProfileAssignmentTarget, targetID: String) -> [String] {
        assignments.filter { assignment in
            assignment.targetType == targetType && assignment.targetId == targetID && (assignment.environment == nil || assignment.environment == environment)
        }.map(\.profileId)
    }
}

/// The deterministic resolution of all applicable provisioning profiles.
public struct APProvisioningProfileResolution: Sendable, Equatable {
    /// Applicable profiles sorted by precedence descending, then id ascending.
    public let applicable: [APProvisioningProfile]
    /// Effective access duration from the highest-precedence profile that defines one.
    public let accessDurationSeconds: Int?
    /// Effective session duration from the highest-precedence profile that defines one.
    public let sessionDurationSeconds: Int?
    /// True when any applicable profile requires device binding.
    public let deviceBindingRequired: Bool
    /// True when any applicable profile requires proof of possession.
    public let proofOfPossessionRequired: Bool
    /// True when every applicable profile allows offline authorization.
    public let allowOfflineAuthorization: Bool
    /// Effective maximum offline duration from the highest-precedence profile that defines one.
    public let maximumOfflineDurationSeconds: Int?
    /// Effective minimum application version.
    public let minimumAppVersion: String?
    /// Effective maximum application version.
    public let maximumAppVersion: String?
    /// Effective minimum build number.
    public let minimumBuildNumber: String?
    /// Union of group identifiers across applicable profiles.
    public let groupIDs: [String]
    /// Union of capability grants across applicable profiles.
    public let capabilityGrants: [String]
    /// Union of capability denies across applicable profiles. Denies always win.
    public let capabilityDenies: [String]
    /// Profiles that were assigned but excluded because they were inactive, scheduled, expired, or version-incompatible.
    public let excludedProfileIDs: [String]
    /// Effective capability statuses with explicit denies applied.
    public let capabilityStatuses: [String: APCapabilityStatus]

    /// Capability identifiers that are effectively granted.
    public var grantedCapabilities: [String] {
        capabilityStatuses.filter { $0.value.status == .granted }.map(\.key).sorted()
    }

    /// Capability identifiers that are explicitly denied by an applicable profile.
    public var deniedCapabilities: [String] {
        capabilityStatuses.filter { $0.value.status == .denied }.map(\.key).sorted()
    }

    /// True when the specified capability is granted and not denied.
    public func hasCapability(_ capability: APCapabilityID) -> Bool {
        capabilityStatuses[capability.rawValue]?.status == .granted && !capabilityDenies.contains(capability.rawValue)
    }
}

/// Pure deterministic provisioning profile evaluation.
///
/// Precedence rules:
/// 1. Inactive, archived, disabled, out-of-window, or version-incompatible profiles are excluded.
/// 2. Higher `precedence` wins; equal precedence is broken by profile id ascending.
/// 3. Duration and version limits come from the highest-precedence profile that defines them.
/// 4. Security requirements are conservative: binding and proof of possession are required if any applicable profile requires them, and offline authorization requires every applicable profile to allow it.
/// 5. Explicit denies always win over conflicting grants.
public struct APProvisioningProfileEvaluator: Sendable {
    public init() {}

    /// The state of a profile in the given context.
    public func state(of profile: APProvisioningProfile, environment: APEnvironment, appVersion: String, buildNumber: String, now: Date) -> APProvisioningProfileState {
        if profile.archived { return .archived }
        if !profile.enabled { return .disabled }
        if let activationAt = profile.activationAt, activationAt > now { return .scheduled }
        if let expiresAt = profile.expiresAt, expiresAt <= now { return .expired }
        if !profile.environments.contains(environment) { return .excluded }
        if let minimum = profile.minimumAppVersion, APVersionComparator.compare(appVersion, minimum) < 0 { return .excluded }
        if let maximum = profile.maximumAppVersion, APVersionComparator.compare(appVersion, maximum) > 0 { return .excluded }
        if let minimumBuild = profile.minimumBuildNumber, APVersionComparator.compareBuild(buildNumber, minimumBuild) < 0 { return .excluded }
        return .active
    }

    /// Resolves all assigned profiles for an environment and version.
    public func evaluate(
        profiles: [APProvisioningProfile],
        assignedProfileIDs: [String],
        environment: APEnvironment,
        appVersion: String = "1.0.0",
        buildNumber: String = "1",
        now: Date = Date()
    ) -> APProvisioningProfileResolution {
        let byID = Dictionary(profiles.compactMap { profile in profile.id.map { ($0, profile) } }, uniquingKeysWith: { first, _ in first })
        var applicable: [APProvisioningProfile] = []
        var excluded: [String] = []
        var seen = Set<String>()
        for id in assignedProfileIDs where seen.insert(id).inserted {
            guard let profile = byID[id] else { continue }
            if state(of: profile, environment: environment, appVersion: appVersion, buildNumber: buildNumber, now: now) == .active {
                applicable.append(profile)
            } else {
                excluded.append(id)
            }
        }
        applicable.sort { lhs, rhs in
            let lp = lhs.precedence
            let rp = rhs.precedence
            if lp != rp { return lp > rp }
            return (lhs.id ?? "") < (rhs.id ?? "")
        }
        func pick<T>(_ getter: (APProvisioningProfile) -> T?) -> T? {
            for profile in applicable {
                if let value = getter(profile) { return value }
            }
            return nil
        }
        let grants = Array(Set(applicable.flatMap(\.capabilityGrants))).sorted()
        let denies = Array(Set(applicable.flatMap(\.capabilityDenies))).sorted()
        let groups = Array(Set(applicable.flatMap(\.groupIds))).sorted()
        var statuses: [String: APCapabilityStatus] = [:]
        for capability in grants where !denies.contains(capability) {
            statuses[capability] = APCapabilityStatus(capabilityId: capability, status: .granted, sources: applicable.filter { $0.capabilityGrants.contains(capability) }.compactMap { $0.id }, expiresAt: nil, reason: nil)
        }
        for capability in denies {
            statuses[capability] = APCapabilityStatus(capabilityId: capability, status: .denied, sources: applicable.filter { $0.capabilityDenies.contains(capability) }.compactMap { $0.id }, expiresAt: nil, reason: "explicit_deny")
        }
        return APProvisioningProfileResolution(
            applicable: applicable,
            accessDurationSeconds: applicable.first?.accessDurationSeconds ?? pick(\.accessDurationSeconds),
            sessionDurationSeconds: pick(\.sessionDurationSeconds),
            deviceBindingRequired: applicable.contains { $0.deviceBindingRequired || ($0.securityRequirements?.deviceBindingRequired ?? false) },
            proofOfPossessionRequired: applicable.contains { $0.proofOfPossessionRequired || ($0.securityRequirements?.proofOfPossessionRequired ?? false) },
            allowOfflineAuthorization: applicable.allSatisfy { $0.allowOfflineAuthorization && ($0.securityRequirements?.allowOfflineAuthorization ?? true) },
            maximumOfflineDurationSeconds: pick(\.maximumOfflineDurationSeconds),
            minimumAppVersion: pick(\.minimumAppVersion),
            maximumAppVersion: pick(\.maximumAppVersion),
            minimumBuildNumber: pick(\.minimumBuildNumber),
            groupIDs: groups,
            capabilityGrants: grants,
            capabilityDenies: denies,
            excludedProfileIDs: excluded,
            capabilityStatuses: statuses
        )
    }
}

/// Reads profile metadata from the verified snapshot and evaluates locally
/// configured profile catalogs deterministically.
public actor APProvisioningProfileManager {
    private var authorizedProfiles: [APSnapshotProfileRef]?
    private var catalog: [APProvisioningProfile] = []
    private let evaluator = APProvisioningProfileEvaluator()

    public init() {}

    func apply(_ snapshot: APApplicationSnapshot) {
        authorizedProfiles = snapshot.authorized?.profiles
    }

    /// The profiles assigned to the current installation in the verified snapshot.
    public var activeProfiles: [APSnapshotProfileRef] {
        (authorizedProfiles ?? []).sorted { lhs, rhs in
            lhs.precedence != rhs.precedence ? lhs.precedence > rhs.precedence : lhs.id < rhs.id
        }
    }

    /// The assigned profile identifiers from the verified snapshot.
    public var assignedProfileIDs: [String] {
        activeProfiles.map(\.id)
    }

    /// Sets a local profile catalog used for deterministic evaluation and diagnostics.
    public func configure(profiles: [APProvisioningProfile]) {
        catalog = profiles
    }

    /// Evaluates assigned profiles from the local catalog using `APProvisioningProfileEvaluator`.
    public func evaluate(assignedProfileIDs: [String], environment: APEnvironment, appVersion: String = "1.0.0", buildNumber: String = "1", now: Date = Date()) -> APProvisioningProfileResolution {
        evaluator.evaluate(profiles: catalog, assignedProfileIDs: assignedProfileIDs, environment: environment, appVersion: appVersion, buildNumber: buildNumber, now: now)
    }

    /// Evaluates the profiles currently assigned to this installation (using the local catalog).
    public func evaluateActive(environment: APEnvironment, appVersion: String = "1.0.0", buildNumber: String = "1", now: Date = Date()) -> APProvisioningProfileResolution {
        evaluate(assignedProfileIDs: assignedProfileIDs, environment: environment, appVersion: appVersion, buildNumber: buildNumber, now: now)
    }

    /// The state of a configured profile.
    public func state(of profileID: String, environment: APEnvironment, appVersion: String = "1.0.0", buildNumber: String = "1", now: Date = Date()) -> APProvisioningProfileState? {
        guard let profile = catalog.first(where: { $0.id == profileID }) else { return nil }
        return evaluator.state(of: profile, environment: environment, appVersion: appVersion, buildNumber: buildNumber, now: now)
    }

    /// Re-evaluates and returns the active profile metadata.
    @discardableResult
    public func refresh() -> [APSnapshotProfileRef] {
        activeProfiles
    }
}
