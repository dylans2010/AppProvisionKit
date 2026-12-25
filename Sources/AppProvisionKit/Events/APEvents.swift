import Foundation

/// The category of a unified SDK event.
public enum APEventType: String, Codable, Sendable {
    case accessStateChanged = "access_state_changed"
    case featureFlagsUpdated = "feature_flags_updated"
    case remoteConfigurationUpdated = "remote_configuration_updated"
    case authorizationRevoked = "authorization_revoked"
    case authorizationExpired = "authorization_expired"
    case snapshotUpdated = "snapshot_updated"
    case announcementsUpdated = "announcements_updated"
    case maintenanceChanged = "maintenance_changed"
    case capabilitiesChanged = "capabilities_changed"
    case deviceTrustChanged = "device_trust_changed"
    case accessRequestUpdated = "access_request_updated"
    case securityEvent = "security_event"
    case error = "error"
}

/// A unified SDK event observed through `APEventManager`.
///
/// Events never carry authorization tokens, access codes, private keys, or
/// administrative credentials. Associated values contain only safe state
/// (for example the access state or maintenance metadata).
public enum APEvent: Sendable, Equatable {
    case accessStateChanged(APAccessState)
    case featureFlagsUpdated
    case remoteConfigurationUpdated
    case authorizationRevoked
    case authorizationExpired
    case snapshotUpdated(APSnapshotRevision)
    case announcementsUpdated
    case maintenanceChanged(APMaintenanceState)
    case capabilitiesChanged(Set<APCapabilityID>)
    case deviceTrustChanged(APDeviceTrustState)
    case accessRequestUpdated(APAccessRequest)
    case securityEvent(APSecurityEventType, APSecuritySeverity)
    case error(String)

    /// The event category.
    public var type: APEventType {
        switch self {
        case .accessStateChanged: return .accessStateChanged
        case .featureFlagsUpdated: return .featureFlagsUpdated
        case .remoteConfigurationUpdated: return .remoteConfigurationUpdated
        case .authorizationRevoked: return .authorizationRevoked
        case .authorizationExpired: return .authorizationExpired
        case .snapshotUpdated: return .snapshotUpdated
        case .announcementsUpdated: return .announcementsUpdated
        case .maintenanceChanged: return .maintenanceChanged
        case .capabilitiesChanged: return .capabilitiesChanged
        case .deviceTrustChanged: return .deviceTrustChanged
        case .accessRequestUpdated: return .accessRequestUpdated
        case .securityEvent: return .securityEvent
        case .error: return .error
        }
    }

    /// A short description that contains no sensitive values.
    public var summary: String {
        switch self {
        case .accessStateChanged(let state): return "accessStateChanged(\(state.rawValue))"
        case .featureFlagsUpdated: return "featureFlagsUpdated"
        case .remoteConfigurationUpdated: return "remoteConfigurationUpdated"
        case .authorizationRevoked: return "authorizationRevoked"
        case .authorizationExpired: return "authorizationExpired"
        case .snapshotUpdated(let revision): return "snapshotUpdated(\(revision.value.prefix(12)))"
        case .announcementsUpdated: return "announcementsUpdated"
        case .maintenanceChanged(let state): return "maintenanceChanged(active: \(state.active))"
        case .capabilitiesChanged(let capabilities): return "capabilitiesChanged(\(capabilities.count))"
        case .deviceTrustChanged(let trust): return "deviceTrustChanged(\(trust.rawValue))"
        case .accessRequestUpdated(let request): return "accessRequestUpdated(\(request.status.rawValue))"
        case .securityEvent(let type, let severity): return "securityEvent(\(type.rawValue), \(severity.rawValue))"
        case .error(let message): return "error(\(APRedaction.redact(message)))"
        }
    }
}

extension APEvent: CustomStringConvertible {
    public var description: String { summary }
}

/// A single observer's bounded event stream. Cancelling the subscription, or
/// cancelling the consuming task, unregisters the observer.
public final class APEventSubscription: AsyncSequence, @unchecked Sendable {
    public typealias Element = APEvent

    public struct Iterator: AsyncIteratorProtocol {
        fileprivate var base: AsyncStream<APEvent>.Iterator
        public mutating func next() async -> APEvent? { await base.next() }
    }

    private let stream: AsyncStream<APEvent>
    private let cancelHandler: @Sendable () -> Void

    init(stream: AsyncStream<APEvent>, cancelHandler: @escaping @Sendable () -> Void) {
        self.stream = stream
        self.cancelHandler = cancelHandler
    }

    public func makeAsyncIterator() -> Iterator {
        Iterator(base: stream.makeAsyncIterator())
    }

    /// Stops delivery and unregisters the observer. Safe to call more than once.
    public func cancel() {
        cancelHandler()
    }
}

/// Fan-out event stream supporting multiple independent observers.
///
/// Each observer receives its own `AsyncStream` with a bounded newest-first
/// buffer (`capacity`, default 64). When an observer is slower than the event
/// rate, older buffered events are dropped; buffering is never unbounded.
/// Observers are unregistered when their consuming task is cancelled or the
/// subscription is cancelled.
public final class APEventManager: AsyncSequence, @unchecked Sendable {
    public typealias Element = APEvent

    public struct Iterator: AsyncIteratorProtocol {
        fileprivate var base: AsyncStream<APEvent>.Iterator
        public mutating func next() async -> APEvent? { await base.next() }
    }

    private let lock = NSLock()
    private var subscribers: [UUID: AsyncStream<APEvent>.Continuation] = [:]
    private let capacity: Int

    public init(capacity: Int = 64) {
        self.capacity = Swift.max(1, capacity)
    }

    deinit {
        for continuation in subscribers.values {
            continuation.finish()
        }
    }

    /// The bounded buffer size for each observer.
    public var bufferCapacity: Int { capacity }

    /// The current number of registered observers.
    public var subscriberCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return subscribers.count
    }

    private func register() -> (UUID, AsyncStream<APEvent>) {
        let id = UUID()
        let (stream, continuation) = AsyncStream<APEvent>.makeStream(bufferingPolicy: .bufferingNewest(capacity))
        lock.lock()
        subscribers[id] = continuation
        lock.unlock()
        continuation.onTermination = { @Sendable [weak self] _ in
            self?.remove(id)
        }
        return (id, stream)
    }

    private func remove(_ id: UUID) {
        lock.lock()
        subscribers.removeValue(forKey: id)
        lock.unlock()
    }

    private func cancel(_ id: UUID) {
        lock.lock()
        let continuation = subscribers.removeValue(forKey: id)
        lock.unlock()
        continuation?.finish()
    }

    /// Creates an independent observer subscription.
    public func subscribe() -> APEventSubscription {
        let (id, stream) = register()
        return APEventSubscription(stream: stream) { [weak self] in
            self?.cancel(id)
        }
    }

    /// Creates an iterator for `for await event in manager.events`.
    public func makeAsyncIterator() -> Iterator {
        let (_, stream) = register()
        return Iterator(base: stream.makeAsyncIterator())
    }

    /// Delivers an event to every registered observer. Thread-safe and non-blocking.
    public func emit(_ event: APEvent) {
        lock.lock()
        let continuations = Array(subscribers.values)
        lock.unlock()
        for continuation in continuations {
            continuation.yield(event)
        }
    }

    /// Finishes all observer streams and unregisters every observer.
    public func finishAll() {
        lock.lock()
        let continuations = Array(subscribers.values)
        subscribers.removeAll()
        lock.unlock()
        for continuation in continuations {
            continuation.finish()
        }
    }
}
