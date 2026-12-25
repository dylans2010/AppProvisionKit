import Foundation

/// Announcement priority. Higher priority announcements sort first.
public enum APAnnouncementPriority: String, Codable, Sendable, CaseIterable, Comparable {
    case low
    case normal
    case high
    case critical

    private var rank: Int {
        switch self {
        case .low: return 1
        case .normal: return 2
        case .high: return 3
        case .critical: return 4
        }
    }

    public static func < (lhs: APAnnouncementPriority, rhs: APAnnouncementPriority) -> Bool {
        lhs.rank < rhs.rank
    }
}

/// The announcement category. Categories are descriptive only.
public enum APAnnouncementKind: String, Codable, Sendable {
    case general
    case maintenance
    case release
    case security
    case developer
}

/// The dismissal behavior of an announcement.
public enum APAnnouncementDismissalPolicy: String, Codable, Sendable {
    case dismissible
    case sticky
}

/// Optional action metadata attached to an announcement. It is inert data:
/// the SDK never opens URLs or executes actions automatically. Developers
/// decide how (and whether) to present the action.
public struct APAnnouncementAction: Codable, Sendable, Equatable {
    public let label: String
    public let url: String

    public init(label: String, url: String) {
        self.label = label
        self.url = url
    }

    /// The action URL parsed as a web URL, when valid. Never opened automatically.
    public var link: URL? {
        guard let url = URL(string: url), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
        return url
    }
}

/// Audience targeting for a locally defined announcement. Snapshot
/// announcements are already filtered by the server for this installation.
public struct APAnnouncementAudience: Codable, Sendable, Equatable {
    public let platforms: [String]?
    public let groupIDs: [String]?
    public let channelKeys: [String]?

    public init(platforms: [String]? = nil, groupIDs: [String]? = nil, channelKeys: [String]? = nil) {
        self.platforms = platforms
        self.groupIDs = groupIDs
        self.channelKeys = channelKeys
    }

    /// True when the audience matches the supplied context values.
    public func matches(platform: String?, groupIDs: [String], channelKey: String?) -> Bool {
        if let platforms, !platforms.isEmpty {
            guard let platform = platform?.lowercased(), platforms.map({ $0.lowercased() }).contains(platform) else { return false }
        }
        if let groupFilter = self.groupIDs, !groupFilter.isEmpty, !groupFilter.contains(where: { groupIDs.contains($0) }) { return false }
        if let channelKeys, !channelKeys.isEmpty {
            guard let channelKey, channelKeys.contains(channelKey) else { return false }
        }
        return true
    }
}

/// The presentation state of an announcement at a point in time.
public enum APAnnouncementState: String, Codable, Sendable {
    case active
    case scheduled
    case expired
    case archived
    case dismissed
}

/// A remote announcement. The SDK never displays alerts, banners, or modals
/// automatically; developers observe `active` announcements and present their own UI.
public struct APAnnouncement: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let message: String
    public let priority: APAnnouncementPriority
    public let kind: APAnnouncementKind
    public let activationAt: Date?
    public let expiresAt: Date?
    public let action: APAnnouncementAction?
    public let dismissalPolicy: APAnnouncementDismissalPolicy
    public let dismissDurationSeconds: Int?
    public let platforms: [String]?
    public let groupIds: [String]?
    public let channelKeys: [String]?

    public init(
        id: String,
        title: String,
        message: String,
        priority: APAnnouncementPriority = .normal,
        kind: APAnnouncementKind = .general,
        activationAt: Date? = nil,
        expiresAt: Date? = nil,
        action: APAnnouncementAction? = nil,
        dismissalPolicy: APAnnouncementDismissalPolicy = .dismissible,
        dismissDurationSeconds: Int? = nil,
        platforms: [String]? = nil,
        groupIds: [String]? = nil,
        channelKeys: [String]? = nil
    ) {
        self.id = id
        self.title = title
        self.message = message
        self.priority = priority
        self.kind = kind
        self.activationAt = activationAt
        self.expiresAt = expiresAt
        self.action = action
        self.dismissalPolicy = dismissalPolicy
        self.dismissDurationSeconds = dismissDurationSeconds
        self.platforms = platforms
        self.groupIds = groupIds
        self.channelKeys = channelKeys
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, message, priority, kind, activationAt, expiresAt, action, dismissalPolicy, dismissDurationSeconds, platforms, groupIds, channelKeys
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        message = try container.decode(String.self, forKey: .message)
        priority = try container.decodeIfPresent(APAnnouncementPriority.self, forKey: .priority) ?? .normal
        kind = try container.decodeIfPresent(APAnnouncementKind.self, forKey: .kind) ?? .general
        activationAt = try container.decodeIfPresent(Date.self, forKey: .activationAt)
        expiresAt = try container.decodeIfPresent(Date.self, forKey: .expiresAt)
        action = try container.decodeIfPresent(APAnnouncementAction.self, forKey: .action)
        dismissalPolicy = try container.decodeIfPresent(APAnnouncementDismissalPolicy.self, forKey: .dismissalPolicy) ?? .dismissible
        dismissDurationSeconds = try container.decodeIfPresent(Int.self, forKey: .dismissDurationSeconds)
        platforms = try container.decodeIfPresent([String].self, forKey: .platforms)
        groupIds = try container.decodeIfPresent([String].self, forKey: .groupIds)
        channelKeys = try container.decodeIfPresent([String].self, forKey: .channelKeys)
    }

    /// The local audience description, when present. Snapshot announcements are pre-filtered by the server.
    public var audience: APAnnouncementAudience {
        APAnnouncementAudience(platforms: platforms, groupIDs: groupIds, channelKeys: channelKeys)
    }

    /// The state at a given time, ignoring local dismissal.
    public func state(at now: Date) -> APAnnouncementState {
        if let expiresAt, expiresAt <= now { return .expired }
        if let activationAt, activationAt > now { return .scheduled }
        return .active
    }
}

/// Delivers active announcements from the latest verified snapshot and tracks
/// local dismissal state in secure storage.
public actor APAnnouncementManager {
    private var publicAnnouncements: [APAnnouncement] = []
    private var authorizedAnnouncements: [APAnnouncement]?
    private var dismissals: [String: Date] = [:]
    private let store: any APSecureStore
    private let clock: any APClock
    private let dismissalKey = "announcement_dismissals"
    private var continuations: [UUID: AsyncStream<[APAnnouncement]>.Continuation] = [:]
    private var didLoadDismissals = false

    public init(store: any APSecureStore, clock: any APClock = APSystemClock()) {
        self.store = store
        self.clock = clock
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        publicAnnouncements = snapshot.publicState.announcements
        authorizedAnnouncements = snapshot.authorized?.announcements
        notify()
    }

    private func loadDismissalsIfNeeded() {
        guard !didLoadDismissals else { return }
        didLoadDismissals = true
        guard let data = try? store.data(forKey: dismissalKey), let decoded = try? APJSON.decoder.decode([String: Date].self, from: data) else { return }
        let now = clock.now()
        dismissals = decoded.filter { $0.value > now }
        for key in decoded.keys where dismissals[key] == nil {
            dismissals.removeValue(forKey: key)
        }
    }

    private func persistDismissals() {
        if let data = try? APJSON.encoder.encode(dismissals) {
            try? store.set(data, forKey: dismissalKey)
        }
    }

    private var allAnnouncements: [APAnnouncement] {
        let source = authorizedAnnouncements ?? publicAnnouncements
        return source.sorted { lhs, rhs in
            if lhs.priority != rhs.priority { return lhs.priority > rhs.priority }
            return lhs.id < rhs.id
        }
    }

    /// The state of an announcement at the current time, including local dismissal.
    public func state(of announcement: APAnnouncement) -> APAnnouncementState {
        loadDismissalsIfNeeded()
        let now = clock.now()
        let base = announcement.state(at: now)
        guard base == .active else { return base }
        if announcement.dismissalPolicy == .dismissible, let until = dismissals[announcement.id], until > now {
            return .dismissed
        }
        return .active
    }

    /// Active announcements that are not locally dismissed, highest priority first.
    public var active: [APAnnouncement] {
        loadDismissalsIfNeeded()
        let now = clock.now()
        return allAnnouncements.filter { announcement in
            guard announcement.state(at: now) == .active else { return false }
            if announcement.dismissalPolicy == .dismissible, let until = dismissals[announcement.id], until > now { return false }
            return true
        }
    }

    /// All announcements in the snapshot with their current state.
    public func announcements() -> [(announcement: APAnnouncement, state: APAnnouncementState)] {
        allAnnouncements.map { ($0, state(of: $0)) }
    }

    /// Locally dismisses a dismissible announcement. Sticky announcements cannot
    /// be dismissed and return false. Payload action metadata is never executed.
    @discardableResult
    public func dismiss(_ announcementID: String) -> Bool {
        loadDismissalsIfNeeded()
        guard let announcement = allAnnouncements.first(where: { $0.id == announcementID }) else { return false }
        guard announcement.dismissalPolicy == .dismissible else { return false }
        let now = clock.now()
        let until: Date
        if let seconds = announcement.dismissDurationSeconds, seconds > 0 {
            until = now.addingTimeInterval(TimeInterval(seconds))
        } else if announcement.dismissDurationSeconds == nil {
            until = Date.distantFuture
        } else {
            // A zero or negative duration means the dismissal applies until the announcement expires.
            until = announcement.expiresAt ?? Date.distantFuture
        }
        dismissals[announcementID] = until
        persistDismissals()
        notify()
        return true
    }

    /// Clears all local dismissals.
    public func restoreDismissals() {
        dismissals = [:]
        didLoadDismissals = true
        try? store.remove(forKey: dismissalKey)
        notify()
    }

    /// A stream of active announcement changes. The current list is emitted first.
    /// Each observer has its own buffered stream (newest value wins).
    public func updates() -> AsyncStream<[APAnnouncement]> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<[APAnnouncement]>.makeStream(bufferingPolicy: .bufferingNewest(1))
        continuations[id] = continuation
        continuation.yield(active)
        continuation.onTermination = { @Sendable [weak self] _ in
            Task { await self?.removeContinuation(id) }
        }
        return stream
    }

    private func removeContinuation(_ id: UUID) {
        continuations.removeValue(forKey: id)
    }

    private func notify() {
        guard !continuations.isEmpty else { return }
        let current = active
        for continuation in continuations.values {
            continuation.yield(current)
        }
    }

    /// Re-evaluates active announcements and returns them.
    @discardableResult
    public func refresh() -> [APAnnouncement] {
        active
    }
}
