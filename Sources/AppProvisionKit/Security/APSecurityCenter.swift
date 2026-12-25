import Foundation

/// Security-relevant event types tracked by the platform. Unknown values
/// decode as `.other` so newer server event types never break decoding.
public enum APSecurityEventType: String, Codable, Sendable {
    case invalidCodeAttempt = "invalid_code_attempt"
    case invalidSignature = "invalid_signature"
    case expiredAuthorizationAttempt = "expired_authorization_attempt"
    case revokedAuthorizationAttempt = "revoked_authorization_attempt"
    case invalidApplicationScope = "invalid_application_scope"
    case invalidEnvironmentScope = "invalid_environment_scope"
    case replayDetected = "replay_detected"
    case deviceVerificationFailed = "device_verification_failed"
    case adminAuthenticationFailure = "admin_authentication_failure"
    case unauthorizedAPIRequest = "unauthorized_api_request"
    case signingKeyActivity = "signing_key_activity"
    case storageFailure = "storage_failure"
    case codeRotation = "code_rotation"
    case rateLimitExceeded = "rate_limit_exceeded"
    case other = "other"

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = APSecurityEventType(rawValue: raw) ?? .other
    }
}

/// The severity of a security event.
public enum APSecuritySeverity: String, Codable, Sendable, CaseIterable, Comparable {
    case info
    case low
    case medium
    case high
    case critical

    public var rank: Int {
        switch self {
        case .info: return 0
        case .low: return 1
        case .medium: return 2
        case .high: return 3
        case .critical: return 4
        }
    }

    public static func < (lhs: APSecuritySeverity, rhs: APSecuritySeverity) -> Bool {
        lhs.rank < rhs.rank
    }
}

/// A persisted security event. Records come from the server's Security Center
/// or from explicit local developer calls; the SDK never fabricates events.
public struct APSecurityEvent: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let timestamp: Date
    public let type: APSecurityEventType
    public let severity: APSecuritySeverity
    public let applicationId: String?
    public let environment: String?
    public let installationId: String?
    public let actor: String?
    public let message: String
    public let metadata: [String: APJSONValue]
    public let ipHash: String?
    /// True for events recorded locally on this device.
    public let isLocal: Bool

    public init(id: String, timestamp: Date, type: APSecurityEventType, severity: APSecuritySeverity, applicationId: String? = nil, environment: String? = nil, installationId: String? = nil, actor: String? = nil, message: String, metadata: [String: APJSONValue] = [:], ipHash: String? = nil, isLocal: Bool = false) {
        self.id = id
        self.timestamp = timestamp
        self.type = type
        self.severity = severity
        self.applicationId = applicationId
        self.environment = environment
        self.installationId = installationId
        self.actor = actor
        self.message = APRedaction.redact(message)
        self.metadata = metadata
        self.ipHash = ipHash
        self.isLocal = isLocal
    }

    private enum CodingKeys: String, CodingKey {
        case id, timestamp, type, severity, applicationId, environment, installationId, actor, message, metadata, ipHash, isLocal
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        timestamp = try container.decode(Date.self, forKey: .timestamp)
        type = try container.decode(APSecurityEventType.self, forKey: .type)
        severity = try container.decodeIfPresent(APSecuritySeverity.self, forKey: .severity) ?? .info
        applicationId = try container.decodeIfPresent(String.self, forKey: .applicationId)
        environment = try container.decodeIfPresent(String.self, forKey: .environment)
        installationId = try container.decodeIfPresent(String.self, forKey: .installationId)
        actor = try container.decodeIfPresent(String.self, forKey: .actor)
        message = APRedaction.redact(try container.decodeIfPresent(String.self, forKey: .message) ?? "")
        metadata = try container.decodeIfPresent([String: APJSONValue].self, forKey: .metadata) ?? [:]
        ipHash = try container.decodeIfPresent(String.self, forKey: .ipHash)
        isLocal = try container.decodeIfPresent(Bool.self, forKey: .isLocal) ?? false
    }
}

/// Configurable security policy thresholds. Mirrors the console security policy.
public struct APSecurityPolicy: Codable, Sendable, Equatable {
    public let maxInvalidCodeAttemptsPer10Minutes: Int
    public let invalidSignatureAlertThreshold: Int
    public let replayAlertThreshold: Int
    public let failedDeviceVerificationThreshold: Int
    public let unauthorizedApiAlertThreshold: Int
    public let requireAdminMFA: Bool
    public let sensitiveOperationConfirmation: Bool

    public init(
        maxInvalidCodeAttemptsPer10Minutes: Int = 10,
        invalidSignatureAlertThreshold: Int = 5,
        replayAlertThreshold: Int = 3,
        failedDeviceVerificationThreshold: Int = 5,
        unauthorizedApiAlertThreshold: Int = 10,
        requireAdminMFA: Bool = false,
        sensitiveOperationConfirmation: Bool = true
    ) {
        self.maxInvalidCodeAttemptsPer10Minutes = maxInvalidCodeAttemptsPer10Minutes
        self.invalidSignatureAlertThreshold = invalidSignatureAlertThreshold
        self.replayAlertThreshold = replayAlertThreshold
        self.failedDeviceVerificationThreshold = failedDeviceVerificationThreshold
        self.unauthorizedApiAlertThreshold = unauthorizedApiAlertThreshold
        self.requireAdminMFA = requireAdminMFA
        self.sensitiveOperationConfirmation = sensitiveOperationConfirmation
    }

    private enum CodingKeys: String, CodingKey {
        case maxInvalidCodeAttemptsPer10Minutes, invalidSignatureAlertThreshold, replayAlertThreshold, failedDeviceVerificationThreshold, unauthorizedApiAlertThreshold, requireAdminMFA, sensitiveOperationConfirmation
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = APSecurityPolicy()
        maxInvalidCodeAttemptsPer10Minutes = try container.decodeIfPresent(Int.self, forKey: .maxInvalidCodeAttemptsPer10Minutes) ?? defaults.maxInvalidCodeAttemptsPer10Minutes
        invalidSignatureAlertThreshold = try container.decodeIfPresent(Int.self, forKey: .invalidSignatureAlertThreshold) ?? defaults.invalidSignatureAlertThreshold
        replayAlertThreshold = try container.decodeIfPresent(Int.self, forKey: .replayAlertThreshold) ?? defaults.replayAlertThreshold
        failedDeviceVerificationThreshold = try container.decodeIfPresent(Int.self, forKey: .failedDeviceVerificationThreshold) ?? defaults.failedDeviceVerificationThreshold
        unauthorizedApiAlertThreshold = try container.decodeIfPresent(Int.self, forKey: .unauthorizedApiAlertThreshold) ?? defaults.unauthorizedApiAlertThreshold
        requireAdminMFA = try container.decodeIfPresent(Bool.self, forKey: .requireAdminMFA) ?? defaults.requireAdminMFA
        sensitiveOperationConfirmation = try container.decodeIfPresent(Bool.self, forKey: .sensitiveOperationConfirmation) ?? defaults.sensitiveOperationConfirmation
    }
}

/// A deterministic, rule-based risk assessment.
///
/// This is an optional heuristic over observed events using documented
/// thresholds. It does not guarantee fraud detection and must not be treated
/// as a security boundary.
public struct APSecurityAssessment: Codable, Sendable, Equatable {
    public let riskLevel: APSecuritySeverity
    public let score: Int
    public let factors: [String]
    public let windowSeconds: Int
    public let assessedAt: Date
    public let disclaimer: String

    public init(riskLevel: APSecuritySeverity, score: Int, factors: [String], windowSeconds: Int, assessedAt: Date, disclaimer: String) {
        self.riskLevel = riskLevel
        self.score = score
        self.factors = factors
        self.windowSeconds = windowSeconds
        self.assessedAt = assessedAt
        self.disclaimer = disclaimer
    }
}

/// Local security diagnostics derived from observed events and the last verified snapshot.
public struct APSecurityDiagnostics: Codable, Sendable, Equatable {
    public let localEventCount: Int
    public let serverEventCount: Int
    public let lastEventAt: Date?
    public let highestSeverity: APSecuritySeverity?
    public let snapshotAuthorizationError: String?
    public let emergencyRevocationActive: Bool
    public let lastAssessment: APSecurityAssessment?

    public init(localEventCount: Int, serverEventCount: Int, lastEventAt: Date?, highestSeverity: APSecuritySeverity?, snapshotAuthorizationError: String?, emergencyRevocationActive: Bool, lastAssessment: APSecurityAssessment?) {
        self.localEventCount = localEventCount
        self.serverEventCount = serverEventCount
        self.lastEventAt = lastEventAt
        self.highestSeverity = highestSeverity
        self.snapshotAuthorizationError = snapshotAuthorizationError
        self.emergencyRevocationActive = emergencyRevocationActive
        self.lastAssessment = lastAssessment
    }
}

/// Client-side security view over verified snapshot state and observed events.
///
/// The Security Center in the console stores the authoritative event history.
/// This type never generates fictional alerts: `recordLocalEvent` only records
/// events the developer explicitly supplies, and `ingest` only accepts events
/// passed from the server.
public actor APSecurityCenter {
    public static let assessmentDisclaimer = "Deterministic rule-based risk assessment over observed events. It does not guarantee fraud detection."
    private var events: [APSecurityEvent] = []
    private var policy: APSecurityPolicy = APSecurityPolicy()
    private var snapshotAuthorizationError: String?
    private var emergencyRevocationActive = false
    private var lastAssessment: APSecurityAssessment?
    private let clock: any APClock
    private let capacity: Int
    private var applicationID: String?
    private var environment: String?

    public init(clock: any APClock = APSystemClock(), capacity: Int = 500) {
        self.clock = clock
        self.capacity = max(10, capacity)
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        applicationID = snapshot.applicationID
        environment = snapshot.environment.rawValue
        snapshotAuthorizationError = snapshot.authorized == nil ? snapshot.publicState.authorizationError : nil
        emergencyRevocationActive = snapshot.publicState.maintenance.emergency?.revokeAuthorizations == true
    }

    /// Sets the policy thresholds used for risk assessment.
    public func configure(policy: APSecurityPolicy) {
        self.policy = policy
    }

    /// Sets the application and environment labels attached to locally recorded events.
    public func configure(applicationID: String, environment: APEnvironment) {
        self.applicationID = applicationID
        self.environment = environment.rawValue
    }

    /// Ingests persisted security events from the server (for example an export).
    /// Events are bounded in memory; the server remains the system of record.
    public func ingest(_ serverEvents: [APSecurityEvent]) {
        for event in serverEvents.suffix(capacity) {
            append(event)
        }
    }

    /// Records an explicitly supplied local security observation. No events are
    /// created automatically. Messages are redacted and truncated.
    @discardableResult
    public func recordLocalEvent(type: APSecurityEventType, severity: APSecuritySeverity, message: String, metadata: [String: String] = [:]) -> APSecurityEvent {
        var jsonMetadata: [String: APJSONValue] = [:]
        for (key, value) in metadata.prefix(20) {
            if key.lowercased().contains("token") || key.lowercased().contains("secret") || key.lowercased().contains("code") || key.lowercased().contains("password") {
                jsonMetadata[key] = "[redacted]"
            } else {
                jsonMetadata[key] = .string(APRedaction.redact(value))
            }
        }
        let event = APSecurityEvent(
            id: "ap_local_\(UUID().uuidString)",
            timestamp: clock.now(),
            type: type,
            severity: severity,
            applicationId: applicationID,
            environment: environment,
            installationId: nil,
            actor: "sdk",
            message: String(APRedaction.redact(message).prefix(500)),
            metadata: jsonMetadata,
            ipHash: nil,
            isLocal: true
        )
        append(event)
        return event
    }

    private func append(_ event: APSecurityEvent) {
        events.append(event)
        events.sort { $0.timestamp < $1.timestamp }
        if events.count > capacity {
            events.removeFirst(events.count - capacity)
        }
    }

    /// Observed events, optionally filtered by minimum severity and type.
    public func observedEvents(severityAtLeast minimum: APSecuritySeverity? = nil, type: APSecurityEventType? = nil) -> [APSecurityEvent] {
        events.filter { event in
            if let minimum, event.severity < minimum { return false }
            if let type, event.type != type { return false }
            return true
        }
    }

    /// Removes locally recorded events. Server-ingested events remain.
    public func clearLocalEvents() {
        events.removeAll { $0.isLocal }
    }

    /// Runs the deterministic rule-based assessment over events in the recent window.
    public func assess(windowSeconds: Int = 3600) -> APSecurityAssessment {
        let now = clock.now()
        let windowStart = now.addingTimeInterval(-TimeInterval(windowSeconds))
        let recent = events.filter { $0.timestamp >= windowStart && $0.timestamp <= now }
        var score = 0
        var factors: [String] = []
        let tenMinutesAgo = now.addingTimeInterval(-600)
        let invalidCodes = recent.filter { $0.type == .invalidCodeAttempt && $0.timestamp >= tenMinutesAgo }.count
        if invalidCodes >= policy.maxInvalidCodeAttemptsPer10Minutes {
            score += 20
            factors.append("Repeated invalid code attempts: \(invalidCodes) in 10 minutes (threshold \(policy.maxInvalidCodeAttemptsPer10Minutes)).")
        }
        let invalidSignatures = recent.filter { $0.type == .invalidSignature }.count
        if invalidSignatures >= policy.invalidSignatureAlertThreshold {
            score += 35
            factors.append("Invalid signature events: \(invalidSignatures) (threshold \(policy.invalidSignatureAlertThreshold)).")
        }
        let replays = recent.filter { $0.type == .replayDetected }.count
        if replays >= policy.replayAlertThreshold {
            score += 35
            factors.append("Replay detections: \(replays) (threshold \(policy.replayAlertThreshold)).")
        }
        let deviceFailures = recent.filter { $0.type == .deviceVerificationFailed }.count
        if deviceFailures >= policy.failedDeviceVerificationThreshold {
            score += 20
            factors.append("Failed device verifications: \(deviceFailures) (threshold \(policy.failedDeviceVerificationThreshold)).")
        }
        let unauthorizedAPI = recent.filter { $0.type == .unauthorizedAPIRequest }.count
        if unauthorizedAPI >= policy.unauthorizedApiAlertThreshold {
            score += 20
            factors.append("Unauthorized API requests: \(unauthorizedAPI) (threshold \(policy.unauthorizedApiAlertThreshold)).")
        }
        if recent.contains(where: { $0.severity == .critical }) {
            score += 40
            factors.append("At least one critical severity event occurred in the window.")
        }
        if let error = snapshotAuthorizationError {
            factors.append("The latest verified snapshot reports authorization error '\(error)'.")
        }
        if emergencyRevocationActive {
            score += 25
            factors.append("An emergency policy in the verified snapshot revokes authorizations.")
        }
        score = min(100, score)
        let level: APSecuritySeverity
        switch score {
        case 0..<10: level = .info
        case 10..<30: level = .low
        case 30..<60: level = .medium
        case 60..<80: level = .high
        default: level = .critical
        }
        let assessment = APSecurityAssessment(riskLevel: level, score: score, factors: factors, windowSeconds: windowSeconds, assessedAt: now, disclaimer: Self.assessmentDisclaimer)
        lastAssessment = assessment
        return assessment
    }

    /// Diagnostics summarizing observed security state.
    public func diagnostics() -> APSecurityDiagnostics {
        let localCount = events.filter(\.isLocal).count
        return APSecurityDiagnostics(
            localEventCount: localCount,
            serverEventCount: events.count - localCount,
            lastEventAt: events.last?.timestamp,
            highestSeverity: events.map(\.severity).max(),
            snapshotAuthorizationError: snapshotAuthorizationError,
            emergencyRevocationActive: emergencyRevocationActive,
            lastAssessment: lastAssessment
        )
    }

    /// Recomputes diagnostics after evaluation.
    @discardableResult
    public func refresh() -> APSecurityDiagnostics {
        _ = assess()
        return diagnostics()
    }
}
