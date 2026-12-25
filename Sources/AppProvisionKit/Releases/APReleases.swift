import Foundation

/// A release channel identifier. Built-in channel concepts are provided as
/// static constants; developers may define custom channel identifiers.
public struct APReleaseChannelID: RawRepresentable, Hashable, Sendable, Codable, ExpressibleByStringLiteral, CustomStringConvertible {
    public let rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }

    public static let production = APReleaseChannelID("production")
    public static let beta = APReleaseChannelID("beta")
    public static let nightly = APReleaseChannelID("nightly")
    public static let internalChannel = APReleaseChannelID("internal")
    public static let development = APReleaseChannelID("development")

    /// The built-in channels in their default order.
    public static let builtIn: [APReleaseChannelID] = [.production, .beta, .nightly, .internalChannel, .development]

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

/// The server-evaluated release state for the current installation.
///
/// Channel eligibility is decided by the server from authoritative
/// authorization records. A client-reported channel is never trusted: the
/// snapshot's channel is provided only when the installation is eligible.
public struct APReleaseState: Codable, Sendable, Equatable {
    public let channelKey: String?
    public let channelName: String?
    public let eligible: Bool
    public let reason: String?
    public let minimumSupportedVersion: String?
    public let minimumBuildNumber: String?
    public let recommendedVersion: String?

    public init(channelKey: String?, channelName: String?, eligible: Bool, reason: String? = nil, minimumSupportedVersion: String? = nil, minimumBuildNumber: String? = nil, recommendedVersion: String? = nil) {
        self.channelKey = channelKey
        self.channelName = channelName
        self.eligible = eligible
        self.reason = reason
        self.minimumSupportedVersion = minimumSupportedVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.recommendedVersion = recommendedVersion
    }

    /// The resolved channel identifier, when one was assigned.
    public var channel: APReleaseChannelID? {
        channelKey.map { APReleaseChannelID($0) }
    }
}

/// A release channel definition used for local catalogs and diagnostics.
/// The console is the authoritative store; the SDK never assumes a channel is
/// available just because it is listed locally.
public struct APReleaseChannel: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let key: String
    public let name: String
    public let description: String?
    public let builtIn: String?
    public let enabled: Bool?
    public let archived: Bool?
    public let minimumSupportedVersion: String?
    public let minimumBuildNumber: String?
    public let recommendedVersion: String?
    public let requiredCapabilityIds: [String]?
    public let requiredProfileIds: [String]?
    public let groupIds: [String]?
    public let featureFlagOverrides: [String: APJSONValue]?
    public let configurationOverrides: [String: APJSONValue]?

    public init(
        id: String? = nil,
        key: String,
        name: String,
        description: String? = nil,
        builtIn: String? = nil,
        enabled: Bool? = true,
        archived: Bool? = false,
        minimumSupportedVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        recommendedVersion: String? = nil,
        requiredCapabilityIds: [String]? = nil,
        requiredProfileIds: [String]? = nil,
        groupIds: [String]? = nil,
        featureFlagOverrides: [String: APJSONValue]? = nil,
        configurationOverrides: [String: APJSONValue]? = nil
    ) {
        self.id = id
        self.key = key
        self.name = name
        self.description = description
        self.builtIn = builtIn
        self.enabled = enabled
        self.archived = archived
        self.minimumSupportedVersion = minimumSupportedVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.recommendedVersion = recommendedVersion
        self.requiredCapabilityIds = requiredCapabilityIds
        self.requiredProfileIds = requiredProfileIds
        self.groupIds = groupIds
        self.featureFlagOverrides = featureFlagOverrides
        self.configurationOverrides = configurationOverrides
    }

    public var channelID: APReleaseChannelID { APReleaseChannelID(key) }
}

/// Local release policy that restricts which channels this build may use.
public struct APReleasePolicy: Sendable, Equatable {
    /// Channels allowed for local override attempts. `nil` allows only the server-assigned channel.
    public let allowedChannels: Set<APReleaseChannelID>?
    /// When false, the SDK never asks the server for a non-default channel.
    public let allowsChannelRequest: Bool

    public init(allowedChannels: Set<APReleaseChannelID>? = nil, allowsChannelRequest: Bool = true) {
        self.allowedChannels = allowedChannels
        self.allowsChannelRequest = allowsChannelRequest
    }

    /// True when the developer policy permits requesting the channel in a snapshot request.
    public func permitsChannelRequest(_ channel: APReleaseChannelID) -> Bool {
        guard allowsChannelRequest else { return false }
        guard let allowedChannels else { return true }
        return allowedChannels.contains(channel)
    }
}

/// Metadata describing a published release in a channel.
public struct APReleaseMetadata: Codable, Sendable, Equatable {
    public let version: String
    public let buildNumber: String?
    public let channelKeys: [String]?
    public let releaseNotes: String?
    public let updateURL: String?
    public let publishedAt: Date?

    public init(version: String, buildNumber: String? = nil, channelKeys: [String]? = nil, releaseNotes: String? = nil, updateURL: String? = nil, publishedAt: Date? = nil) {
        self.version = version
        self.buildNumber = buildNumber
        self.channelKeys = channelKeys
        self.releaseNotes = releaseNotes
        self.updateURL = updateURL
        self.publishedAt = publishedAt
    }
}

/// Release configuration supplied by the developer for local comparison and diagnostics.
public struct APReleaseConfiguration: Codable, Sendable, Equatable {
    public let channels: [APReleaseChannel]
    public let releases: [APReleaseMetadata]

    public init(channels: [APReleaseChannel] = [], releases: [APReleaseMetadata] = []) {
        self.channels = channels
        self.releases = releases
    }
}

/// Holds the verified release channel state from the latest snapshot.
public actor APReleaseManager {
    private var publicState: APReleaseState = APReleaseState(channelKey: nil, channelName: nil, eligible: false, reason: "no_snapshot")
    private var authorizedState: APReleaseState?
    private var releases: [APReleaseMetadata] = []
    private var channels: [APReleaseChannel] = []
    private let policy: APReleasePolicy

    public init(policy: APReleasePolicy = APReleasePolicy()) {
        self.policy = policy
    }

    /// The server-evaluated release state. The authorized state is preferred when present.
    public var current: APReleaseState {
        authorizedState ?? publicState
    }

    /// The current eligible channel identifier, or nil when no channel is eligible.
    public var currentChannel: APReleaseChannelID? {
        let state = current
        guard state.eligible else { return nil }
        return state.channel
    }

    /// True when the installation is authorized for the specified channel.
    public func isEligible(for channel: APReleaseChannelID) -> Bool {
        let state = current
        return state.eligible && state.channelKey == channel.rawValue
    }

    /// The channel requested for a snapshot fetch, constrained by the local policy.
    public func requestedChannel(for channel: APReleaseChannelID?) -> String? {
        guard let channel, policy.permitsChannelRequest(channel) else { return nil }
        return channel.rawValue
    }

    /// Sets a local catalog used for metadata lookup and diagnostics. It is never an authorization source.
    public func configure(configuration: APReleaseConfiguration) {
        channels = configuration.channels
        releases = configuration.releases
    }

    /// The latest known release metadata in the current channel from the local catalog.
    public var currentReleaseMetadata: APReleaseMetadata? {
        let channelKey = current.channelKey
        let matching = releases.filter { release in
            guard let channelKey else { return false }
            return release.channelKeys?.contains(channelKey) ?? false
        }
        return matching.sorted { APVersionComparator.compare($0.version, $1.version) > 0 }.first
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        publicState = snapshot.publicState.release
        authorizedState = snapshot.authorized?.release
    }

    /// Returns the current state after asynchronous re-evaluation.
    @discardableResult
    public func refresh() -> APReleaseState {
        current
    }
}
