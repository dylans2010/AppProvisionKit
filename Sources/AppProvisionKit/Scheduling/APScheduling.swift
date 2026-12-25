import Foundation

/// The kinds of operations that can be scheduled in the console.
public enum APScheduledOperationType: String, Codable, Sendable, CaseIterable {
    case codeActivate = "code.activate"
    case codeExpire = "code.expire"
    case policyActivate = "policy.activate"
    case maintenanceWindow = "maintenance.window"
    case featureActivate = "feature.activate"
    case configurationPublish = "configuration.publish"
    case rolloutChange = "rollout.change"
    case announcementActivate = "announcement.activate"
    case capabilityGrantExpire = "capability.grant.expire"

    /// True when the effective state is derived from authoritative timestamps
    /// and therefore needs no background worker. Time-based operations still
    /// require the server to have stored the timestamp in advance.
    public var isTimeBasedEffective: Bool {
        switch self {
        case .codeActivate, .codeExpire, .maintenanceWindow, .featureActivate, .announcementActivate, .capabilityGrantExpire:
            return true
        case .policyActivate, .configurationPublish, .rolloutChange:
            return false
        }
    }
}

/// The stored processing status of a schedule record.
public enum APScheduleStatus: String, Codable, Sendable {
    case pending
    case executed
    case cancelled
    case failed
}

/// The effective state of a schedule at a point in time.
public enum APScheduleState: String, Codable, Sendable, Equatable {
    /// The scheduled time has not arrived.
    case scheduled
    /// The scheduled time has arrived and the operation is effective from timestamps.
    case timeBasedEffective = "time_based_effective"
    /// The scheduled time has arrived and the operation needs an active scheduler worker.
    case awaitingWorker = "awaiting_worker"
    /// A worker executed the operation.
    case executed
    case cancelled
    case failed
}

/// A persisted schedule record. Mirrors the console record.
public struct APSchedule: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let name: String?
    public let operationType: APScheduledOperationType
    public let targetId: String?
    public let runAt: Date
    public let payload: [String: APJSONValue]
    public let requiresWorker: Bool
    public let status: APScheduleStatus
    public let executedAt: Date?
    public let result: String?

    public init(id: String? = nil, name: String? = nil, operationType: APScheduledOperationType, targetId: String? = nil, runAt: Date, payload: [String: APJSONValue] = [:], requiresWorker: Bool? = nil, status: APScheduleStatus = .pending, executedAt: Date? = nil, result: String? = nil) {
        self.id = id
        self.name = name
        self.operationType = operationType
        self.targetId = targetId
        self.runAt = runAt
        self.payload = payload
        self.requiresWorker = requiresWorker ?? !operationType.isTimeBasedEffective
        self.status = status
        self.executedAt = executedAt
        self.result = result
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, operationType, targetId, runAt, payload, requiresWorker, status, executedAt, result
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name)
        operationType = try container.decode(APScheduledOperationType.self, forKey: .operationType)
        targetId = try container.decodeIfPresent(String.self, forKey: .targetId)
        runAt = try container.decode(Date.self, forKey: .runAt)
        payload = try container.decodeIfPresent([String: APJSONValue].self, forKey: .payload) ?? [:]
        requiresWorker = try container.decodeIfPresent(Bool.self, forKey: .requiresWorker) ?? !operationType.isTimeBasedEffective
        status = try container.decodeIfPresent(APScheduleStatus.self, forKey: .status) ?? .pending
        executedAt = try container.decodeIfPresent(Date.self, forKey: .executedAt)
        result = try container.decodeIfPresent(String.self, forKey: .result)
    }
}

/// A typed scheduled operation. Time-based operations act on timestamps that
/// the server already stores; worker-required operations need an active
/// scheduler process (the console exposes an explicit run interface).
public enum APScheduledOperation: Sendable, Equatable {
    case codeActivation(codeID: String, at: Date)
    case codeExpiration(codeID: String, at: Date)
    case policyActivation(policyRevision: Int, at: Date)
    case maintenanceWindow(policyID: String, startsAt: Date, endsAt: Date)
    case featureActivation(flagKey: String, at: Date)
    case configurationPublication(revision: Int, at: Date)
    case rolloutChange(rolloutID: String, percentage: Double, at: Date)
    case announcementActivation(announcementID: String, at: Date)
    case capabilityGrantExpiration(grantID: String, at: Date)

    /// The console operation type.
    public var type: APScheduledOperationType {
        switch self {
        case .codeActivation: return .codeActivate
        case .codeExpiration: return .codeExpire
        case .policyActivation: return .policyActivate
        case .maintenanceWindow: return .maintenanceWindow
        case .featureActivation: return .featureActivate
        case .configurationPublication: return .configurationPublish
        case .rolloutChange: return .rolloutChange
        case .announcementActivation: return .announcementActivate
        case .capabilityGrantExpiration: return .capabilityGrantExpire
        }
    }

    /// The scheduled run date (for maintenance windows, the start date).
    public var runAt: Date {
        switch self {
        case .codeActivation(_, let at), .codeExpiration(_, let at), .policyActivation(_, let at), .featureActivation(_, let at), .configurationPublication(_, let at), .rolloutChange(_, _, let at), .announcementActivation(_, let at), .capabilityGrantExpiration(_, let at):
            return at
        case .maintenanceWindow(_, let startsAt, _):
            return startsAt
        }
    }

    /// True when executing the operation requires an active worker process.
    public var requiresWorker: Bool { !type.isTimeBasedEffective }

    /// The primary target identifier.
    public var targetID: String? {
        switch self {
        case .codeActivation(let id, _), .codeExpiration(let id, _): return id
        case .policyActivation(let revision, _): return String(revision)
        case .maintenanceWindow(let policyID, _, _): return policyID
        case .featureActivation(let key, _): return key
        case .configurationPublication(let revision, _): return String(revision)
        case .rolloutChange(let id, _, _): return id
        case .announcementActivation(let id, _): return id
        case .capabilityGrantExpiration(let id, _): return id
        }
    }

    /// Serialized payload for the corresponding `APSchedule` record.
    public var payload: [String: APJSONValue] {
        switch self {
        case .codeActivation, .codeExpiration, .policyActivation, .featureActivation, .announcementActivation, .capabilityGrantExpiration:
            return [:]
        case .maintenanceWindow(_, let startsAt, let endsAt):
            return ["startsAt": .string(APDateCoding.string(from: startsAt)), "endsAt": .string(APDateCoding.string(from: endsAt))]
        case .configurationPublication(let revision, _):
            return ["revision": .int(revision)]
        case .rolloutChange(_, let percentage, _):
            return ["percentage": .double(percentage)]
        }
    }

    /// Converts the operation into a schedule record.
    public func schedule(id: String? = nil, name: String? = nil) -> APSchedule {
        APSchedule(id: id, name: name, operationType: type, targetId: targetID, runAt: runAt, payload: payload, requiresWorker: requiresWorker)
    }
}

/// Pure schedule evaluation.
///
/// Time-based effective state: an expired code is rejected from its expiration
/// timestamp even when the console has been offline; announcements and feature
/// activation likewise derive their state from timestamps. Operations that
/// mutate stored records (configuration publication, rollout changes, policy
/// activation) require an active worker. The local console cannot guarantee
/// background execution when the computer or server is shut down.
public struct APScheduleEvaluator: Sendable {
    public init() {}

    /// The effective state of a schedule at `now`.
    public func state(of schedule: APSchedule, now: Date) -> APScheduleState {
        switch schedule.status {
        case .executed: return .executed
        case .cancelled: return .cancelled
        case .failed: return .failed
        case .pending: break
        }
        guard now >= schedule.runAt else { return .scheduled }
        return schedule.requiresWorker ? .awaitingWorker : .timeBasedEffective
    }

    /// True when a time-based operation is effective at `now`.
    public func isTimeBasedEffective(_ schedule: APSchedule, now: Date) -> Bool {
        state(of: schedule, now: now) == .timeBasedEffective
    }

    /// True when the schedule needs an active worker at `now`.
    public func needsWorker(_ schedule: APSchedule, now: Date) -> Bool {
        state(of: schedule, now: now) == .awaitingWorker
    }

    /// True when a pending schedule's scheduled time has arrived (either kind).
    public func isDue(_ schedule: APSchedule, now: Date) -> Bool {
        guard schedule.status == .pending else { return false }
        return now >= schedule.runAt
    }

    /// Evaluates whether a code with an expiration timestamp is effective as expired.
    /// No worker is required: the decision comes from the authoritative timestamp.
    public func isCodeExpired(expiresAt: Date?, now: Date) -> Bool {
        guard let expiresAt else { return false }
        return expiresAt <= now
    }

    /// Evaluates whether a code with an activation timestamp is effective as active.
    public func isCodeActive(activationAt: Date?, now: Date) -> Bool {
        guard let activationAt else { return true }
        return activationAt <= now
    }
}

/// Holds locally registered schedules for diagnostics and planning. The console
/// stores authoritative schedules and exposes an explicit worker-required run
/// interface; registering a schedule here never executes anything on a server.
public actor APScheduleManager {
    private var schedules: [APSchedule] = []
    private let evaluator = APScheduleEvaluator()
    private let clock: any APClock

    public init(clock: any APClock = APSystemClock()) {
        self.clock = clock
    }

    /// Registers a schedule record locally.
    public func register(_ schedule: APSchedule) {
        if let id = schedule.id, let index = schedules.firstIndex(where: { $0.id == id }) {
            schedules[index] = schedule
        } else {
            schedules.append(schedule)
        }
    }

    /// Creates and registers a schedule from a typed operation.
    @discardableResult
    public func add(_ operation: APScheduledOperation, name: String? = nil, id: String? = nil) -> APSchedule {
        let schedule = operation.schedule(id: id ?? "ap_sch_\(UUID().uuidString)", name: name)
        register(schedule)
        return schedule
    }

    /// Removes a registered schedule.
    public func remove(id: String) {
        schedules.removeAll { $0.id == id }
    }

    /// All registered schedules ordered by run date.
    public func all() -> [APSchedule] {
        schedules.sorted { $0.runAt < $1.runAt }
    }

    /// The effective state of a registered schedule.
    public func state(of scheduleID: String, now: Date? = nil) -> APScheduleState? {
        guard let schedule = schedules.first(where: { $0.id == scheduleID }) else { return nil }
        return evaluator.state(of: schedule, now: now ?? clock.now())
    }

    /// All schedules with their effective state at `now`.
    public func states(now: Date? = nil) -> [(schedule: APSchedule, state: APScheduleState)] {
        let date = now ?? clock.now()
        return all().map { ($0, evaluator.state(of: $0, now: date)) }
    }

    /// Worker-required schedules whose time has arrived.
    public func awaitingWorker(now: Date? = nil) -> [APSchedule] {
        let date = now ?? clock.now()
        return all().filter { evaluator.needsWorker($0, now: date) }
    }

    /// Time-based schedules whose effective time has arrived.
    public func timeBasedEffective(now: Date? = nil) -> [APSchedule] {
        let date = now ?? clock.now()
        return all().filter { evaluator.isTimeBasedEffective($0, now: date) }
    }
}
