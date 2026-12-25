import Foundation

/// Compares application versions and build numbers using the documented rules:
/// numeric dotted core components, an optional `-prerelease` part, ignored
/// `+build` metadata, and the convention that a prerelease sorts before the
/// same release without a prerelease.
public enum APVersionComparator {
    /// Parses a version string into numeric core components and prerelease identifiers.
    public static func parse(_ input: String) -> (core: [Int], prerelease: [String])? {
        var trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("v") || trimmed.hasPrefix("V") { trimmed.removeFirst() }
        if let plus = trimmed.firstIndex(of: "+") { trimmed = String(trimmed[..<plus]) }
        guard !trimmed.isEmpty else { return nil }
        let corePart: String
        let prereleasePart: String
        if let dash = trimmed.firstIndex(of: "-") {
            corePart = String(trimmed[..<dash])
            prereleasePart = String(trimmed[trimmed.index(after: dash)...])
        } else {
            corePart = trimmed
            prereleasePart = ""
        }
        let parts = corePart.split(separator: ".", omittingEmptySubsequences: false)
        guard !parts.isEmpty else { return nil }
        var core: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.allSatisfy({ $0.isASCII && $0.isNumber }), let value = Int(part) else { return nil }
            core.append(value)
        }
        if !prereleasePart.isEmpty {
            let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: ".-"))
            guard prereleasePart.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return nil }
            let prerelease = prereleasePart.split(separator: ".").map(String.init)
            return (core, prerelease)
        }
        return (core, [])
    }

    /// Returns true when the input is a valid version per `parse(_:)`.
    public static func isValid(_ input: String) -> Bool {
        parse(input) != nil
    }

    /// Compares two versions: negative when `lhs < rhs`, zero when equal, positive when `lhs > rhs`.
    /// Unparseable versions sort before parseable ones and otherwise compare lexicographically.
    public static func compare(_ lhs: String, _ rhs: String) -> Int {
        let a = parse(lhs)
        let b = parse(rhs)
        guard let a else { return b == nil ? (lhs == rhs ? 0 : (lhs < rhs ? -1 : 1)) : -1 }
        guard let b else { return 1 }
        let length = max(a.core.count, b.core.count)
        for index in 0..<length {
            let x = index < a.core.count ? a.core[index] : 0
            let y = index < b.core.count ? b.core[index] : 0
            if x != y { return x < y ? -1 : 1 }
        }
        if a.prerelease.isEmpty && b.prerelease.isEmpty { return 0 }
        if a.prerelease.isEmpty { return 1 }
        if b.prerelease.isEmpty { return -1 }
        let preLength = max(a.prerelease.count, b.prerelease.count)
        for index in 0..<preLength {
            guard index < a.prerelease.count else { return -1 }
            guard index < b.prerelease.count else { return 1 }
            let x = a.prerelease[index]
            let y = b.prerelease[index]
            let xNumeric = !x.isEmpty && x.allSatisfy({ $0.isASCII && $0.isNumber })
            let yNumeric = !y.isEmpty && y.allSatisfy({ $0.isASCII && $0.isNumber })
            if xNumeric && yNumeric {
                let xi = Int(x) ?? 0
                let yi = Int(y) ?? 0
                if xi != yi { return xi < yi ? -1 : 1 }
            } else if xNumeric {
                return -1
            } else if yNumeric {
                return 1
            } else if x != y {
                return x < y ? -1 : 1
            }
        }
        return 0
    }

    /// Compares build numbers. Numeric builds compare numerically; others lexicographically.
    public static func compareBuild(_ lhs: String, _ rhs: String) -> Int {
        let l = lhs.trimmingCharacters(in: .whitespacesAndNewlines)
        let r = rhs.trimmingCharacters(in: .whitespacesAndNewlines)
        let lNumeric = !l.isEmpty && l.allSatisfy({ $0.isASCII && $0.isNumber })
        let rNumeric = !r.isEmpty && r.allSatisfy({ $0.isASCII && $0.isNumber })
        if lNumeric && rNumeric {
            if l.count != r.count { return l.count < r.count ? -1 : 1 }
            return l == r ? 0 : (l < r ? -1 : 1)
        }
        return l == r ? 0 : (l < r ? -1 : 1)
    }

    /// True when `version` is within the inclusive `minimum...maximum` range.
    public static func isVersion(_ version: String, atLeast minimum: String?, atMost maximum: String?) -> Bool {
        if let minimum, compare(version, minimum) < 0 { return false }
        if let maximum, compare(version, maximum) > 0 { return false }
        return true
    }
}

/// The normalized update requirement level.
public enum APUpdateLevel: String, Codable, Sendable, CaseIterable {
    case upToDate = "up_to_date"
    case available
    case recommended
    case required
    case unsupportedVersion = "unsupported_version"
    case unsupportedBuild = "unsupported_build"
}

/// The server-evaluated update requirement for the current installation.
public struct APUpdateRequirement: Codable, Sendable, Equatable {
    public let level: APUpdateLevel
    public let message: String
    public let minimumVersion: String?
    public let minimumBuildNumber: String?
    public let latestVersion: String?
    public let latestBuildNumber: String?
    public let releaseNotes: String?
    public let updateURL: String?
    public let reason: String?

    public init(
        level: APUpdateLevel,
        message: String,
        minimumVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        latestVersion: String? = nil,
        latestBuildNumber: String? = nil,
        releaseNotes: String? = nil,
        updateURL: String? = nil,
        reason: String? = nil
    ) {
        self.level = level
        self.message = message
        self.minimumVersion = minimumVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.latestVersion = latestVersion
        self.latestBuildNumber = latestBuildNumber
        self.releaseNotes = releaseNotes
        self.updateURL = updateURL
        self.reason = reason
    }

    /// The developer-configured update URL parsed as a URL, when valid.
    public var updateLink: URL? {
        guard let updateURL, let url = URL(string: updateURL), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
        return url
    }
}

/// A developer-configured update policy. Mirrors the console record and can be
/// evaluated locally for tests and diagnostics. The server evaluator remains
/// authoritative for snapshots.
public struct APUpdatePolicy: Codable, Sendable, Equatable {
    public struct ChannelPolicy: Codable, Sendable, Equatable {
        public let minimumSupportedVersion: String?
        public let recommendedVersion: String?
        public let latestVersion: String?
        public init(minimumSupportedVersion: String? = nil, recommendedVersion: String? = nil, latestVersion: String? = nil) {
            self.minimumSupportedVersion = minimumSupportedVersion
            self.recommendedVersion = recommendedVersion
            self.latestVersion = latestVersion
        }
    }

    public struct PlatformPolicy: Codable, Sendable, Equatable {
        public let minimumSupportedVersion: String?
        public let minimumBuildNumber: String?
        public let latestVersion: String?
        public let updateURL: String?
        public init(minimumSupportedVersion: String? = nil, minimumBuildNumber: String? = nil, latestVersion: String? = nil, updateURL: String? = nil) {
            self.minimumSupportedVersion = minimumSupportedVersion
            self.minimumBuildNumber = minimumBuildNumber
            self.latestVersion = latestVersion
            self.updateURL = updateURL
        }
    }

    public let minimumSupportedVersion: String?
    public let minimumBuildNumber: String?
    public let recommendedVersion: String?
    public let latestVersion: String?
    public let latestBuildNumber: String?
    public let releaseNotes: String?
    public let updateURL: String?
    public let channelPolicies: [String: ChannelPolicy]
    public let platformPolicies: [String: PlatformPolicy]
    public let forceUpdateBelowVersion: String?

    public init(
        minimumSupportedVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        recommendedVersion: String? = nil,
        latestVersion: String? = nil,
        latestBuildNumber: String? = nil,
        releaseNotes: String? = nil,
        updateURL: String? = nil,
        channelPolicies: [String: ChannelPolicy] = [:],
        platformPolicies: [String: PlatformPolicy] = [:],
        forceUpdateBelowVersion: String? = nil
    ) {
        self.minimumSupportedVersion = minimumSupportedVersion
        self.minimumBuildNumber = minimumBuildNumber
        self.recommendedVersion = recommendedVersion
        self.latestVersion = latestVersion
        self.latestBuildNumber = latestBuildNumber
        self.releaseNotes = releaseNotes
        self.updateURL = updateURL
        self.channelPolicies = channelPolicies
        self.platformPolicies = platformPolicies
        self.forceUpdateBelowVersion = forceUpdateBelowVersion
    }

    /// Evaluates the policy locally. The rules match the server-side evaluator.
    public func evaluate(appVersion: String, buildNumber: String, platform: String?, channelKey: String?) -> APUpdateRequirement {
        let platformKey = platform?.lowercased() ?? ""
        let platformPolicy = platformKey.isEmpty ? nil : platformPolicies[platformKey]
        let channelPolicy = channelKey.flatMap { channelPolicies[$0] }
        let minimumVersion = platformPolicy?.minimumSupportedVersion ?? channelPolicy?.minimumSupportedVersion ?? minimumSupportedVersion
        let minimumBuild = platformPolicy?.minimumBuildNumber ?? minimumBuildNumber
        let latest = platformPolicy?.latestVersion ?? channelPolicy?.latestVersion ?? latestVersion
        let resolvedUpdateURL = platformPolicy?.updateURL ?? updateURL
        let recommended = channelPolicy?.recommendedVersion ?? recommendedVersion
        let base = (
            minVersion: minimumVersion,
            minBuild: minimumBuild,
            latestVersion: latest,
            latestBuildNumber: latestBuildNumber,
            notes: (releaseNotes?.isEmpty ?? true) ? nil : releaseNotes,
            url: resolvedUpdateURL
        )
        if let minimumVersion, APVersionComparator.compare(appVersion, minimumVersion) < 0 {
            return APUpdateRequirement(level: .unsupportedVersion, message: "This application version is no longer supported.", minimumVersion: base.minVersion, minimumBuildNumber: base.minBuild, latestVersion: base.latestVersion, latestBuildNumber: base.latestBuildNumber, releaseNotes: base.notes, updateURL: base.url, reason: "below_minimum_supported_version")
        }
        if let minimumBuild, APVersionComparator.compareBuild(buildNumber, minimumBuild) < 0 {
            return APUpdateRequirement(level: .unsupportedBuild, message: "This application build is no longer supported.", minimumVersion: base.minVersion, minimumBuildNumber: base.minBuild, latestVersion: base.latestVersion, latestBuildNumber: base.latestBuildNumber, releaseNotes: base.notes, updateURL: base.url, reason: "below_minimum_build_number")
        }
        if let forceUpdateBelowVersion, APVersionComparator.compare(appVersion, forceUpdateBelowVersion) < 0 {
            return APUpdateRequirement(level: .required, message: "A required update is available.", minimumVersion: base.minVersion, minimumBuildNumber: base.minBuild, latestVersion: base.latestVersion, latestBuildNumber: base.latestBuildNumber, releaseNotes: base.notes, updateURL: base.url, reason: "below_forced_update_version")
        }
        if let latest, APVersionComparator.compare(appVersion, latest) < 0 {
            if let recommended, APVersionComparator.compare(appVersion, recommended) < 0 {
                return APUpdateRequirement(level: .recommended, message: "A recommended update is available.", minimumVersion: base.minVersion, minimumBuildNumber: base.minBuild, latestVersion: base.latestVersion, latestBuildNumber: base.latestBuildNumber, releaseNotes: base.notes, updateURL: base.url, reason: "below_recommended_version")
            }
            return APUpdateRequirement(level: .available, message: "An update is available.", minimumVersion: base.minVersion, minimumBuildNumber: base.minBuild, latestVersion: base.latestVersion, latestBuildNumber: base.latestBuildNumber, releaseNotes: base.notes, updateURL: base.url, reason: "newer_version_available")
        }
        return APUpdateRequirement(level: .upToDate, message: "The application is up to date.", minimumVersion: base.minVersion, minimumBuildNumber: base.minBuild, latestVersion: base.latestVersion, latestBuildNumber: base.latestBuildNumber, releaseNotes: base.notes, updateURL: base.url, reason: nil)
    }
}

/// A high-level update state derived from the verified requirement.
public enum APUpdateState: Sendable, Equatable {
    case unknown
    case upToDate(APUpdateRequirement)
    case updateAvailable(APUpdateRequirement)
    case updateRecommended(APUpdateRequirement)
    case updateRequired(APUpdateRequirement)
    case versionUnsupported(APUpdateRequirement)
    case buildUnsupported(APUpdateRequirement)

    /// The underlying requirement, when an update policy has been evaluated.
    public var requirement: APUpdateRequirement? {
        switch self {
        case .unknown: return nil
        case .upToDate(let value), .updateAvailable(let value), .updateRecommended(let value), .updateRequired(let value), .versionUnsupported(let value), .buildUnsupported(let value):
            return value
        }
    }

    /// The requirement level, when known.
    public var level: APUpdateLevel? { requirement?.level }

    /// True for available, recommended, and required updates.
    public var isUpdateAvailable: Bool {
        switch self {
        case .updateAvailable, .updateRecommended, .updateRequired: return true
        default: return false
        }
    }

    /// True when the version or build is no longer supported by policy.
    public var isUnsupported: Bool {
        switch self {
        case .versionUnsupported, .buildUnsupported: return true
        default: return false
        }
    }

    /// True when the application should be blocked until an update is installed.
    public var requiresUpdate: Bool {
        switch self {
        case .updateRequired, .versionUnsupported, .buildUnsupported: return true
        default: return false
        }
    }

    /// Creates a state from a requirement.
    public static func from(_ requirement: APUpdateRequirement?) -> APUpdateState {
        guard let requirement else { return .unknown }
        switch requirement.level {
        case .upToDate: return .upToDate(requirement)
        case .available: return .updateAvailable(requirement)
        case .recommended: return .updateRecommended(requirement)
        case .required: return .updateRequired(requirement)
        case .unsupportedVersion: return .versionUnsupported(requirement)
        case .unsupportedBuild: return .buildUnsupported(requirement)
        }
    }
}

/// Metadata for the evaluated update state. The SDK never installs updates or
/// downloads binaries; developers present their own update interface.
public struct APUpdateMetadata: Codable, Sendable, Equatable {
    public let currentVersion: String
    public let buildNumber: String
    public let latestVersion: String?
    public let minimumSupportedVersion: String?
    public let releaseNotes: String?
    public let updateURL: String?
    public let reason: String?
    public let channelKey: String?

    public init(currentVersion: String, buildNumber: String, latestVersion: String? = nil, minimumSupportedVersion: String? = nil, releaseNotes: String? = nil, updateURL: String? = nil, reason: String? = nil, channelKey: String? = nil) {
        self.currentVersion = currentVersion
        self.buildNumber = buildNumber
        self.latestVersion = latestVersion
        self.minimumSupportedVersion = minimumSupportedVersion
        self.releaseNotes = releaseNotes
        self.updateURL = updateURL
        self.reason = reason
        self.channelKey = channelKey
    }
}

/// Holds the verified update requirement from the latest snapshot. Use
/// `await manager.provision.updates.currentState` for a high-level state.
public actor APUpdateManager {
    private let configuration: APConfiguration
    private var requirement: APUpdateRequirement?
    private var channelKey: String?

    public init(configuration: APConfiguration) {
        self.configuration = configuration
    }

    /// The high-level update state derived from the last verified snapshot.
    public var currentState: APUpdateState {
        APUpdateState.from(requirement)
    }

    /// The raw server-evaluated requirement, when a snapshot has been applied.
    public var currentRequirement: APUpdateRequirement? { requirement }

    /// Metadata suitable for a developer-provided update screen.
    public var metadata: APUpdateMetadata {
        APUpdateMetadata(
            currentVersion: configuration.appVersion,
            buildNumber: configuration.buildNumber,
            latestVersion: requirement?.latestVersion,
            minimumSupportedVersion: requirement?.minimumVersion,
            releaseNotes: requirement?.releaseNotes,
            updateURL: requirement?.updateURL,
            reason: requirement?.reason,
            channelKey: channelKey
        )
    }

    /// Evaluates a developer-supplied policy locally using the configuration's version and build.
    public func evaluate(policy: APUpdatePolicy, platform: String? = nil, channelKey: String? = nil) -> APUpdateRequirement {
        policy.evaluate(appVersion: configuration.appVersion, buildNumber: configuration.buildNumber, platform: platform ?? Self.defaultPlatformName, channelKey: channelKey)
    }

    /// Applies a verified snapshot. Internal plumbing called by `APProvisionManager`.
    func apply(_ snapshot: APApplicationSnapshot) {
        let authorized = snapshot.authorized?.update
        requirement = authorized ?? snapshot.publicState.update
        channelKey = snapshot.authorized?.release.channelKey ?? snapshot.publicState.release.channelKey
    }

    /// Re-evaluates the current requirement asynchronously (for example after a local policy change).
    @discardableResult
    public func refresh() -> APUpdateState {
        currentState
    }

    static var defaultPlatformName: String {
        #if os(iOS)
        return "ios"
        #elseif os(macOS)
        return "macos"
        #elseif os(tvOS)
        return "tvos"
        #elseif os(watchOS)
        return "watchos"
        #elseif os(visionOS)
        return "visionos"
        #else
        return "unknown"
        #endif
    }
}
