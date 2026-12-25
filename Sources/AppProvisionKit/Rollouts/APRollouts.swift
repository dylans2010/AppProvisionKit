import Foundation
import CryptoKit

/// Deterministic, application-scoped rollout bucketing.
///
/// The bucket is `sha256("\(seed):\(installationID)")`, read as a big-endian
/// `UInt32` from the first four bytes, modulo 10000. The identical algorithm
/// runs on the server, so a device lands in the same bucket everywhere and
/// changing a rollout percentage preserves existing assignments.
public struct APRolloutBucket: Sendable, Equatable, Hashable, Comparable, Codable {
    /// The bucket value in `0...9999`.
    public let value: Int

    public init(value: Int) {
        self.value = max(0, min(9999, value))
    }

    /// Computes the bucket for a rollout seed and installation identifier.
    public init(seed: String, installationID: String) {
        let digest = SHA256.hash(data: Data("\(seed):\(installationID)".utf8))
        let bytes = Array(digest)
        let first = (UInt32(bytes[0]) << 24) | (UInt32(bytes[1]) << 16) | (UInt32(bytes[2]) << 8) | UInt32(bytes[3])
        self.value = Int(first % 10_000)
    }

    /// True when the bucket falls inside the percentage (0 returns false, 100 returns true).
    public func isInPercentage(_ percentage: Double) -> Bool {
        guard percentage.isFinite else { return false }
        if percentage <= 0 { return false }
        if percentage >= 100 { return true }
        return value < Int((percentage * 100).rounded())
    }

    public static func < (lhs: APRolloutBucket, rhs: APRolloutBucket) -> Bool {
        lhs.value < rhs.value
    }
}

/// The lifecycle status of a rollout.
public enum APRolloutStatus: String, Codable, Sendable {
    case active
    case suspended
    case cancelled
    case completed
}

/// A scheduled rollout percentage change.
public struct APRolloutChange: Codable, Sendable, Equatable {
    public let at: Date
    public let percentage: Double

    public init(at: Date, percentage: Double) {
        self.at = at
        self.percentage = min(100, max(0, percentage))
    }
}

/// A rollout definition. Mirrors the console record; the server remains the
/// authorization source for access. Rollouts never grant security privileges.
public struct APRollout: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let applicationId: String?
    public let environment: APEnvironment?
    public let name: String
    public let description: String?
    public let targetType: String?
    public let targetKey: String?
    public let status: APRolloutStatus
    public let percentage: Double
    public let seed: String
    public let allowlistInstallations: [String]
    public let groupIds: [String]
    public let capabilityIds: [String]
    public let platforms: [String]
    public let minimumAppVersion: String?
    public let maximumAppVersion: String?
    public let startAt: Date?
    public let endAt: Date?
    public let scheduledChanges: [APRolloutChange]
    public let preserveAssignments: Bool
    public let createdAt: Date?

    public init(
        id: String,
        applicationId: String? = nil,
        environment: APEnvironment? = nil,
        name: String = "",
        description: String? = nil,
        targetType: String? = nil,
        targetKey: String? = nil,
        status: APRolloutStatus = .active,
        percentage: Double = 0,
        seed: String,
        allowlistInstallations: [String] = [],
        groupIds: [String] = [],
        capabilityIds: [String] = [],
        platforms: [String] = [],
        minimumAppVersion: String? = nil,
        maximumAppVersion: String? = nil,
        startAt: Date? = nil,
        endAt: Date? = nil,
        scheduledChanges: [APRolloutChange] = [],
        preserveAssignments: Bool = true,
        createdAt: Date? = nil
    ) {
        self.id = id
        self.applicationId = applicationId
        self.environment = environment
        self.name = name
        self.description = description
        self.targetType = targetType
        self.targetKey = targetKey
        self.status = status
        self.percentage = min(100, max(0, percentage))
        self.seed = seed
        self.allowlistInstallations = allowlistInstallations
        self.groupIds = groupIds
        self.capabilityIds = capabilityIds
        self.platforms = platforms
        self.minimumAppVersion = minimumAppVersion
        self.maximumAppVersion = maximumAppVersion
        self.startAt = startAt
        self.endAt = endAt
        self.scheduledChanges = scheduledChanges
        self.preserveAssignments = preserveAssignments
        self.createdAt = createdAt
    }

    private enum CodingKeys: String, CodingKey {
        case id, applicationId, environment, name, description, targetType, targetKey, status, percentage, seed
        case allowlistInstallations, groupIds, capabilityIds, platforms, minimumAppVersion, maximumAppVersion
        case startAt, endAt, scheduledChanges, preserveAssignments, createdAt
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        applicationId = try container.decodeIfPresent(String.self, forKey: .applicationId)
        environment = try container.decodeIfPresent(APEnvironment.self, forKey: .environment)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try container.decodeIfPresent(String.self, forKey: .description)
        targetType = try container.decodeIfPresent(String.self, forKey: .targetType)
        targetKey = try container.decodeIfPresent(String.self, forKey: .targetKey)
        status = try container.decodeIfPresent(APRolloutStatus.self, forKey: .status) ?? .active
        percentage = min(100, max(0, try container.decodeIfPresent(Double.self, forKey: .percentage) ?? 0))
        seed = try container.decodeIfPresent(String.self, forKey: .seed) ?? id
        allowlistInstallations = try container.decodeIfPresent([String].self, forKey: .allowlistInstallations) ?? []
        groupIds = try container.decodeIfPresent([String].self, forKey: .groupIds) ?? []
        capabilityIds = try container.decodeIfPresent([String].self, forKey: .capabilityIds) ?? []
        platforms = try container.decodeIfPresent([String].self, forKey: .platforms) ?? []
        minimumAppVersion = try container.decodeIfPresent(String.self, forKey: .minimumAppVersion)
        maximumAppVersion = try container.decodeIfPresent(String.self, forKey: .maximumAppVersion)
        startAt = try container.decodeIfPresent(Date.self, forKey: .startAt)
        endAt = try container.decodeIfPresent(Date.self, forKey: .endAt)
        scheduledChanges = try container.decodeIfPresent([APRolloutChange].self, forKey: .scheduledChanges) ?? []
        preserveAssignments = try container.decodeIfPresent(Bool.self, forKey: .preserveAssignments) ?? true
        createdAt = try container.decodeIfPresent(Date.self, forKey: .createdAt)
    }
}

/// A local policy describing how rollouts may be evaluated by the SDK.
public struct APRolloutPolicy: Sendable, Equatable {
    /// When false, local evaluation always reports unassigned.
    public let allowsLocalEvaluation: Bool
    /// When true, allowlisted installations are assigned even when the percentage is zero.
    public let honorsAllowlist: Bool

    public init(allowsLocalEvaluation: Bool = true, honorsAllowlist: Bool = true) {
        self.allowsLocalEvaluation = allowsLocalEvaluation
        self.honorsAllowlist = honorsAllowlist
    }
}

/// The deterministic assignment of an installation to a rollout.
public struct APRolloutAssignment: Codable, Sendable, Equatable {
    public let rolloutID: String
    public let installationID: String
    public let bucket: Int
    public let percentage: Double
    public let assigned: Bool
    public let state: APRolloutStatus
    public let reason: String?

    public init(rolloutID: String, installationID: String, bucket: Int, percentage: Double, assigned: Bool, state: APRolloutStatus, reason: String? = nil) {
        self.rolloutID = rolloutID
        self.installationID = installationID
        self.bucket = bucket
        self.percentage = percentage
        self.assigned = assigned
        self.state = state
        self.reason = reason
    }
}

/// Pure deterministic rollout evaluation matching the server rules.
public struct APRolloutEvaluator: Sendable {
    public init() {}

    /// The effective percentage at `now`, honoring due scheduled changes (latest due change wins).
    public func effectivePercentage(_ rollout: APRollout, now: Date) -> Double {
        let due = rollout.scheduledChanges
            .filter { $0.at <= now }
            .sorted { $0.at < $1.at }
        return due.last?.percentage ?? rollout.percentage
    }

    /// The rollout state at `now`. An end date in the past marks the rollout completed.
    public func state(of rollout: APRollout, at now: Date) -> APRolloutStatus {
        if rollout.status == .suspended || rollout.status == .cancelled { return rollout.status }
        if let endAt = rollout.endAt, endAt <= now { return .completed }
        if rollout.status == .completed { return .completed }
        return .active
    }

    /// Computes the full assignment details for a rollout and context.
    public func assignment(for rollout: APRollout, context: APFeatureFlagContext, policy: APRolloutPolicy = APRolloutPolicy(), rollouts: [String: APRollout] = [:]) -> APRolloutAssignment {
        let bucket = APRolloutBucket(seed: rollout.seed, installationID: context.installationID)
        let now = context.now
        let state = self.state(of: rollout, at: now)
        let percentage = effectivePercentage(rollout, now: now)
        let unassigned = { (reason: String) in
            APRolloutAssignment(rolloutID: rollout.id, installationID: context.installationID, bucket: bucket.value, percentage: percentage, assigned: false, state: state, reason: reason)
        }
        guard policy.allowsLocalEvaluation else { return unassigned("local_evaluation_disabled") }
        guard state == .active else { return unassigned("rollout_\(state.rawValue)") }
        if let startAt = rollout.startAt, startAt > now { return unassigned("not_yet_started") }
        if let endAt = rollout.endAt, endAt <= now { return unassigned("ended") }
        if policy.honorsAllowlist, rollout.allowlistInstallations.contains(context.installationID) {
            return APRolloutAssignment(rolloutID: rollout.id, installationID: context.installationID, bucket: bucket.value, percentage: percentage, assigned: true, state: state, reason: "allowlisted")
        }
        if !rollout.platforms.isEmpty {
            guard let platform = context.platform?.lowercased(), rollout.platforms.map({ $0.lowercased() }).contains(platform) else {
                return unassigned("platform_excluded")
            }
        }
        if !rollout.groupIds.isEmpty, !rollout.groupIds.contains(where: { context.groupIDs.contains($0) }) {
            return unassigned("group_excluded")
        }
        if !rollout.capabilityIds.isEmpty, !rollout.capabilityIds.contains(where: { context.capabilityIDs.contains($0) }) {
            return unassigned("capability_excluded")
        }
        if let minimum = rollout.minimumAppVersion, APVersionComparator.compare(context.appVersion, minimum) < 0 {
            return unassigned("version_below_minimum")
        }
        if let maximum = rollout.maximumAppVersion, APVersionComparator.compare(context.appVersion, maximum) > 0 {
            return unassigned("version_above_maximum")
        }
        let assigned = bucket.isInPercentage(percentage)
        return APRolloutAssignment(rolloutID: rollout.id, installationID: context.installationID, bucket: bucket.value, percentage: percentage, assigned: assigned, state: state, reason: assigned ? "bucket_in_percentage" : "bucket_outside_percentage")
    }

    /// True when the rollout assigns the context at its current effective percentage.
    public func isAssigned(_ rollout: APRollout, context: APFeatureFlagContext, policy: APRolloutPolicy = APRolloutPolicy(), rollouts: [String: APRollout] = [:]) -> Bool {
        assignment(for: rollout, context: context, policy: policy, rollouts: rollouts).assigned
    }
}

/// Evaluates configured rollouts deterministically for diagnostics and local
/// feature evaluation. Snapshot values remain authoritative for runtime flags.
public actor APRolloutManager {
    private var rollouts: [String: APRollout] = [:]
    private let policy: APRolloutPolicy
    private let evaluator = APRolloutEvaluator()

    public init(policy: APRolloutPolicy = APRolloutPolicy()) {
        self.policy = policy
    }

    /// Replaces the local rollout catalog used for deterministic evaluation.
    public func configure(rollouts: [APRollout]) {
        self.rollouts = Dictionary(rollouts.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    /// Returns a configured rollout by identifier.
    public func rollout(_ rolloutID: String) -> APRollout? {
        rollouts[rolloutID]
    }

    /// Computes the deterministic assignment for a configured rollout.
    public func assignment(rolloutID: String, context: APFeatureFlagContext) -> APRolloutAssignment? {
        guard let rollout = rollouts[rolloutID] else { return nil }
        return evaluator.assignment(for: rollout, context: context, policy: policy, rollouts: rollouts)
    }

    /// True when the configured rollout assigns the context.
    public func isAssigned(rolloutID: String, context: APFeatureFlagContext) -> Bool {
        assignment(rolloutID: rolloutID, context: context)?.assigned ?? false
    }

    /// All configured rollouts with their assignments for the context.
    public func allAssignments(context: APFeatureFlagContext) -> [APRolloutAssignment] {
        rollouts.values.sorted { $0.id < $1.id }.map { evaluator.assignment(for: $0, context: context, policy: policy, rollouts: rollouts) }
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        _ = snapshot
    }
}
