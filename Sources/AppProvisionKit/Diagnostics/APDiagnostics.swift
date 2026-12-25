import Foundation
import OSLog

/// Diagnostic log levels. `.disabled` turns all SDK logging off.
public enum APLogLevel: String, Codable, Sendable, CaseIterable, Comparable {
    case disabled
    case error
    case warning
    case information
    case debug

    private var rank: Int {
        switch self {
        case .disabled: return 0
        case .error: return 1
        case .warning: return 2
        case .information: return 3
        case .debug: return 4
        }
    }

    public static func < (lhs: APLogLevel, rhs: APLogLevel) -> Bool {
        lhs.rank < rhs.rank
    }
}

/// Logging configuration for the SDK.
public struct APLogConfiguration: Sendable, Equatable {
    /// The minimum level that is logged. Defaults to `.warning`.
    public let level: APLogLevel
    /// The OSLog subsystem.
    public let subsystem: String
    /// When true (default), tokens, codes and secrets are redacted before logging.
    public let redactSensitiveData: Bool

    public init(level: APLogLevel = .warning, subsystem: String = "com.appprovisionkit.sdk", redactSensitiveData: Bool = true) {
        self.level = level
        self.subsystem = subsystem
        self.redactSensitiveData = redactSensitiveData
    }
}

/// A category of diagnostic events.
public enum APDiagnosticCategory: String, Codable, Sendable {
    case initialization
    case configuration
    case policy
    case authorization
    case session
    case network
    case keychain
    case signature
    case compatibility
    case storage
    case integrity
}

/// One diagnostic event kept in the bounded in-memory event log.
public struct APDiagnosticEvent: Codable, Sendable, Equatable {
    public let id: String
    public let timestamp: Date
    public let category: APDiagnosticCategory
    public let level: APLogLevel
    public let message: String
    public let metadata: [String: String]

    public init(
        id: String = APSecureRandom.uuidString(),
        timestamp: Date = Date(),
        category: APDiagnosticCategory,
        level: APLogLevel,
        message: String,
        metadata: [String: String] = [:]
    ) {
        self.id = id
        self.timestamp = timestamp
        self.category = category
        self.level = level
        self.message = message
        self.metadata = metadata
    }
}

/// Native OSLog logger with redaction and level filtering.
public struct APLogger: Sendable {
    private let configuration: APLogConfiguration
    private let osLog: Logger

    public init(configuration: APLogConfiguration = APLogConfiguration(), category: String = "general") {
        self.configuration = configuration
        self.osLog = Logger(subsystem: configuration.subsystem, category: category)
    }

    /// Logs a message when the level is enabled. The message is redacted when configured.
    public func log(_ level: APLogLevel, _ message: String) {
        guard level != .disabled, level <= configuration.level else { return }
        let safe = configuration.redactSensitiveData ? APRedaction.redact(message) : message
        switch level {
        case .error:
            osLog.error("\(safe, privacy: .public)")
        case .warning:
            osLog.warning("\(safe, privacy: .public)")
        case .information:
            osLog.info("\(safe, privacy: .public)")
        case .debug:
            osLog.debug("\(safe, privacy: .public)")
        case .disabled:
            break
        }
    }
}

/// Health snapshot returned by `APDiagnosticsManager.health()`.
public struct APHealthStatus: Codable, Sendable, Equatable {
    public let sdkVersion: String
    public let tokenFormat: String
    public let logLevel: APLogLevel
    public let accessState: APAccessState
    public let isOfflineAuthorized: Bool
    public let lastPolicyFetchAt: Date?
    public let lastSessionVerifyAt: Date?
    public let recordedEvents: Int
    public let generatedAt: Date

    public init(
        sdkVersion: String = APCapabilities.sdkVersion,
        tokenFormat: String = APCapabilities.tokenFormat,
        logLevel: APLogLevel,
        accessState: APAccessState,
        isOfflineAuthorized: Bool,
        lastPolicyFetchAt: Date?,
        lastSessionVerifyAt: Date?,
        recordedEvents: Int,
        generatedAt: Date = Date()
    ) {
        self.sdkVersion = sdkVersion
        self.tokenFormat = tokenFormat
        self.logLevel = logLevel
        self.accessState = accessState
        self.isOfflineAuthorized = isOfflineAuthorized
        self.lastPolicyFetchAt = lastPolicyFetchAt
        self.lastSessionVerifyAt = lastSessionVerifyAt
        self.recordedEvents = recordedEvents
        self.generatedAt = generatedAt
    }
}

/// Collects a bounded, redacted diagnostic event log and exposes SDK health.
public actor APDiagnosticsManager {
    private let configuration: APLogConfiguration
    private let logger: APLogger
    private let clock: any APClock
    private let capacity: Int
    private var events: [APDiagnosticEvent] = []
    private var lastPolicyFetchAt: Date?
    private var lastSessionVerifyAt: Date?
    private var currentAccessState: APAccessState = .uninitialized
    private var isOfflineAuthorized = false

    public init(configuration: APLogConfiguration, clock: any APClock = APSystemClock(), capacity: Int = 200) {
        self.configuration = configuration
        self.logger = APLogger(configuration: configuration)
        self.clock = clock
        self.capacity = max(1, capacity)
    }

    /// Records a diagnostic event and writes it to OSLog.
    public func record(
        _ category: APDiagnosticCategory,
        level: APLogLevel = .information,
        message: String,
        metadata: [String: String] = [:]
    ) {
        let safeMessage = configuration.redactSensitiveData ? APRedaction.redact(message) : message
        let safeMetadata = configuration.redactSensitiveData
            ? metadata.mapValues { APRedaction.redact($0) }
            : metadata
        let event = APDiagnosticEvent(
            timestamp: clock.now(),
            category: category,
            level: level,
            message: safeMessage,
            metadata: safeMetadata
        )
        events.append(event)
        if events.count > capacity {
            events.removeFirst(events.count - capacity)
        }
        logger.log(level, "[\(category.rawValue)] \(safeMessage)")
    }

    /// Returns the recorded events oldest first.
    public func recordedEvents() -> [APDiagnosticEvent] { events }

    public func notePolicyFetch() { lastPolicyFetchAt = clock.now() }
    public func noteSessionVerify() { lastSessionVerifyAt = clock.now() }
    public func noteAccessState(_ state: APAccessState, offlineAuthorized: Bool) {
        currentAccessState = state
        isOfflineAuthorized = offlineAuthorized
    }

    /// Returns a health snapshot. Diagnostic data never leaves the device automatically.
    public func health() -> APHealthStatus {
        APHealthStatus(
            logLevel: configuration.level,
            accessState: currentAccessState,
            isOfflineAuthorized: isOfflineAuthorized,
            lastPolicyFetchAt: lastPolicyFetchAt,
            lastSessionVerifyAt: lastSessionVerifyAt,
            recordedEvents: events.count,
            generatedAt: clock.now()
        )
    }

    /// Clears the in-memory event log.
    public func clearEvents() { events.removeAll() }
}
