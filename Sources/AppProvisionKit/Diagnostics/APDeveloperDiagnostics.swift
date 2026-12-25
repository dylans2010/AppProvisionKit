import Foundation

/// A single structured diagnostic check.
public struct APDiagnosticCheck: Codable, Sendable, Equatable, Identifiable {
    public enum Status: String, Codable, Sendable {
        case pass
        case warning
        case fail
        case unknown
        case skipped
    }

    public let id: String
    public let title: String
    public let status: Status
    public let detail: String
    public let category: String

    public init(id: String, title: String, status: Status, detail: String, category: String) {
        self.id = id
        self.title = title
        self.status = status
        self.detail = detail
        self.category = category
    }
}

/// A structured, redacted developer diagnostic report.
public struct APDiagnosticReport: Codable, Sendable, Equatable {
    public let schemaVersion: Int
    public let generatedAt: Date
    public let sdkVersion: String
    public let summary: String
    public let checks: [APDiagnosticCheck]
    public let recentDiagnosticEvents: [APDiagnosticEvent]

    public init(generatedAt: Date, summary: String, checks: [APDiagnosticCheck], recentDiagnosticEvents: [APDiagnosticEvent]) {
        self.schemaVersion = 1
        self.generatedAt = generatedAt
        self.sdkVersion = APCapabilities.sdkVersion
        self.summary = summary
        self.checks = checks
        self.recentDiagnosticEvents = recentDiagnosticEvents
    }

    /// Checks that failed.
    public var failedChecks: [APDiagnosticCheck] {
        checks.filter { $0.status == .fail }
    }

    /// Checks that produced warnings.
    public var warnings: [APDiagnosticCheck] {
        checks.filter { $0.status == .warning }
    }

    /// True when no check failed.
    public var isHealthy: Bool {
        failedChecks.isEmpty
    }
}

extension APDiagnosticsManager {
    /// Builds a report from checks collected by the inspectors. Diagnostic event
    /// messages are already redacted at record time; report details are redacted again.
    public func makeReport(checks: [APDiagnosticCheck]) -> APDiagnosticReport {
        let redactedChecks = checks.map { check in
            APDiagnosticCheck(id: check.id, title: check.title, status: check.status, detail: APRedaction.redact(check.detail), category: check.category)
        }
        let failed = redactedChecks.filter { $0.status == .fail }.count
        let warnings = redactedChecks.filter { $0.status == .warning }.count
        let summary = failed == 0
            ? (warnings == 0 ? "All \(redactedChecks.count) diagnostic checks passed." : "\(redactedChecks.count) checks completed with \(warnings) warning(s) and no failures.")
            : "\(failed) of \(redactedChecks.count) diagnostic checks failed."
        return APDiagnosticReport(
            generatedAt: health().generatedAt,
            summary: summary,
            checks: redactedChecks,
            recentDiagnosticEvents: recordedEvents()
        )
    }
}

/// Inspects SDK configuration, server URL, signing keys, and local authorization state.
public struct APIntegrationInspector: Sendable {
    public init() {}

    /// Produces integration checks. Details are safe to display and never contain secrets.
    public func inspect(
        configuration: APConfiguration?,
        accessState: APAccessState,
        hasStoredAuthorization: Bool,
        hasCachedPolicy: Bool,
        snapshotAvailable: Bool,
        authorizationExpiresAt: Date? = nil,
        now: Date = Date()
    ) -> [APDiagnosticCheck] {
        var checks: [APDiagnosticCheck] = []
        guard let configuration else {
            checks.append(APDiagnosticCheck(id: "sdk.configuration", title: "SDK configuration", status: .fail, detail: "The SDK configuration is missing or invalid.", category: "configuration"))
            return checks
        }
        checks.append(APConfigurationValidator.validateSDKConfiguration(configuration))
        let https = configuration.serverURL.scheme?.lowercased() == "https"
        let insecureAllowed = !https && configuration.allowsInsecureHTTP && configuration.environment == .development
        checks.append(APDiagnosticCheck(
            id: "server.url",
            title: "Server URL",
            status: https ? .pass : (insecureAllowed ? .warning : .fail),
            detail: https ? "The server URL uses HTTPS." : (insecureAllowed ? "The server URL uses plain HTTP in the development environment. Use HTTPS for any non-local server." : "The server URL must use HTTPS unless insecure HTTP is explicitly enabled for the development environment."),
            category: "configuration"
        ))
        let keys = configuration.trustedSigningKeys
        let decodableKeys = keys.filter { (try? $0.decodedKey()) != nil }
        checks.append(APDiagnosticCheck(
            id: "signing.keys",
            title: "Trusted signing keys",
            status: keys.isEmpty ? .fail : (decodableKeys.count == keys.count ? .pass : .fail),
            detail: keys.isEmpty ? "No trusted signing keys are configured. Signed tokens and snapshots cannot be verified." : "\(decodableKeys.count) of \(keys.count) trusted signing keys decode as P-256 public keys.",
            category: "signature"
        ))
        checks.append(APDiagnosticCheck(
            id: "application.registration",
            title: "Application registration",
            status: configuration.applicationID.hasPrefix("ap_app_") ? .pass : .unknown,
            detail: configuration.applicationID.hasPrefix("ap_app_") ? "The application identifier uses the registered format for environment \(configuration.environment.rawValue)." : "The application identifier does not use the console's default prefix. Confirm it matches the registered application.",
            category: "configuration"
        ))
        let stateDetail: String
        let stateStatus: APDiagnosticCheck.Status
        switch accessState {
        case .authorized, .unrestricted:
            stateDetail = "The application is allowed to continue (state: \(accessState.rawValue))."
            stateStatus = .pass
        case .authorizationRequired, .validatingCode, .uninitialized, .initializing, .checkingPolicy:
            stateDetail = "The application is waiting for authorization (state: \(accessState.rawValue))."
            stateStatus = .warning
        case .maintenance, .offlineRestricted, .unavailable, .authorizationExpired, .authorizationRevoked, .deviceRestricted, .versionRestricted, .configurationError:
            stateDetail = "The application is restricted (state: \(accessState.rawValue))."
            stateStatus = accessState == .configurationError ? .fail : .warning
        }
        checks.append(APDiagnosticCheck(id: "authorization.state", title: "Authorization state", status: stateStatus, detail: stateDetail, category: "authorization"))
        checks.append(APDiagnosticCheck(
            id: "storage.local",
            title: "Local authorization storage",
            status: hasStoredAuthorization || hasCachedPolicy ? .pass : .unknown,
            detail: hasStoredAuthorization ? "A stored authorization was found in secure storage." : (hasCachedPolicy ? "No stored authorization; a cached signed policy is available for offline policy evaluation." : "No stored authorization or cached policy exists in secure storage."),
            category: "storage"
        ))
        if let authorizationExpiresAt {
            let remaining = authorizationExpiresAt.timeIntervalSince(now)
            checks.append(APDiagnosticCheck(
                id: "session.expiration",
                title: "Session expiration",
                status: remaining <= 0 ? .warning : (remaining < 3600 ? .warning : .pass),
                detail: remaining <= 0 ? "The stored authorization has expired." : "The stored authorization expires in \(Int(max(0, remaining))) seconds.",
                category: "session"
            ))
        }
        checks.append(APDiagnosticCheck(
            id: "snapshot.availability",
            title: "Application snapshot",
            status: snapshotAvailable ? .pass : .unknown,
            detail: snapshotAvailable ? "A verified application snapshot is available for feature flags, configuration, announcements, and update state." : "No verified snapshot is cached yet. Feature flags and remote configuration use caller defaults until a snapshot is fetched.",
            category: "snapshot"
        ))
        checks.append(APDiagnosticCheck(
            id: "offline.behavior",
            title: "Offline behavior",
            status: configuration.offlineAuthorizationEnabled ? .pass : .warning,
            detail: configuration.offlineAuthorizationEnabled ? "Offline authorization is allowed locally when the signed policy permits it. Offline clients cannot receive immediate remote revocations." : "Offline authorization is disabled in the SDK configuration. Network failures restrict access.",
            category: "authorization"
        ))
        checks.append(APDiagnosticCheck(
            id: "sdk.compatibility",
            title: "SDK compatibility",
            status: .pass,
            detail: "SDK \(APCapabilities.sdkVersion) implements policy schema \(APCapabilities.policySchemaVersion) and token format \(APCapabilities.tokenFormat).",
            category: "compatibility"
        ))
        return checks
    }
}

/// Inspects SDK configuration objects and remote configuration values.
public struct APConfigurationDiagnostics: Sendable {
    public init() {}

    /// Produces a diagnostic check for a remote configuration snapshot and optional schema.
    public func inspect(snapshot: APConfigurationSnapshot, schema: APConfigurationSchema? = nil) -> [APDiagnosticCheck] {
        var checks: [APDiagnosticCheck] = []
        checks.append(APDiagnosticCheck(
            id: "remote_configuration.revision",
            title: "Remote configuration",
            status: snapshot.revision == nil && snapshot.values.isEmpty ? .unknown : .pass,
            detail: snapshot.revision.map { "Published configuration revision \($0) with \(snapshot.values.count) value(s)." } ?? "No published remote configuration is available; callers receive defaults.",
            category: "configuration"
        ))
        if let schema {
            let result = schema.validate(values: snapshot.values)
            checks.append(APDiagnosticCheck(
                id: "remote_configuration.schema",
                title: "Configuration schema decoding",
                status: result.valid ? .pass : .warning,
                detail: result.valid ? "All remote configuration values satisfy the supplied schema." : "Configuration validation reported \(result.errors.count) issue(s): " + result.errors.prefix(3).map { "\($0.key) \($0.message)" }.joined(separator: "; "),
                category: "configuration"
            ))
        }
        return checks
    }
}

extension APSecurityDiagnostics {
    /// Produces security diagnostic checks from observed security state.
    public func checks(configuration: APConfiguration?, snapshot: APApplicationSnapshot?) -> [APDiagnosticCheck] {
        var result: [APDiagnosticCheck] = []
        result.append(APDiagnosticCheck(
            id: "security.signature_verification",
            title: "Signature verification",
            status: configuration == nil ? .unknown : .pass,
            detail: (configuration?.trustedSigningKeys.isEmpty ?? true) ? "No trusted signing keys are configured; signed responses cannot be verified." : "Signed authorization, policy, and snapshot tokens are verified with ES256 before use.",
            category: "signature"
        ))
        result.append(APDiagnosticCheck(
            id: "security.events",
            title: "Observed security events",
            status: highestSeverity == .critical ? .fail : (highestSeverity == .high ? .warning : .pass),
            detail: "Local events: \(localEventCount); server events ingested: \(serverEventCount); highest severity: \(highestSeverity?.rawValue ?? "none").",
            category: "security"
        ))
        result.append(APDiagnosticCheck(
            id: "security.authorization_error",
            title: "Snapshot authorization error",
            status: snapshotAuthorizationError == nil ? .pass : .warning,
            detail: snapshotAuthorizationError.map { "The latest verified snapshot reported authorization error '\(APRedaction.redact($0))'." } ?? "The latest verified snapshot reported no authorization error.",
            category: "security"
        ))
        result.append(APDiagnosticCheck(
            id: "security.emergency",
            title: "Emergency policy",
            status: emergencyRevocationActive ? .warning : .pass,
            detail: emergencyRevocationActive ? "The verified snapshot carries an emergency policy that revokes authorizations." : "No emergency authorization revocation is active in the verified snapshot.",
            category: "security"
        ))
        if let lastAssessment {
            result.append(APDiagnosticCheck(
                id: "security.assessment",
                title: "Risk assessment",
                status: lastAssessment.riskLevel >= .high ? .warning : .pass,
                detail: "Deterministic assessment: score \(lastAssessment.score), level \(lastAssessment.riskLevel.rawValue). \(lastAssessment.disclaimer)",
                category: "security"
            ))
        }
        return result
    }
}

extension APNetworkInspector {
    /// Connectivity plus optional server reachability observed by a recent health check.
    /// Reachability is never assumed from connectivity alone.
    public func inspect(serverReachable: Bool?) -> [APDiagnosticCheck] {
        var checks = [check()]
        let reachability: APDiagnosticCheck
        switch serverReachable {
        case .some(true):
            reachability = APDiagnosticCheck(id: "network.server", title: "Provisioning server reachability", status: .pass, detail: "The last health check reached the provisioning server.", category: "network")
        case .some(false):
            reachability = APDiagnosticCheck(id: "network.server", title: "Provisioning server reachability", status: .warning, detail: "The last health check could not reach the provisioning server. Offline authorization rules apply.", category: "network")
        case .none:
            reachability = APDiagnosticCheck(id: "network.server", title: "Provisioning server reachability", status: .unknown, detail: "No server health check has been performed yet.", category: "network")
        }
        checks.append(reachability)
        return checks
    }
}

/// Probes secure storage accessibility with a temporary value that is removed again.
public struct APStorageDiagnostics: Sendable {
    public struct Result: Codable, Sendable, Equatable {
        public let keychainAccessible: Bool
        public let canWrite: Bool
        public let canRead: Bool
        public let canDelete: Bool
        public let message: String

        public init(keychainAccessible: Bool, canWrite: Bool, canRead: Bool, canDelete: Bool, message: String) {
            self.keychainAccessible = keychainAccessible
            self.canWrite = canWrite
            self.canRead = canRead
            self.canDelete = canDelete
            self.message = message
        }
    }

    public init() {}

    /// Writes, reads, and deletes a temporary probe value in the supplied store.
    public static func inspect(store: any APSecureStore) -> Result {
        let key = "ap_diagnostics_probe"
        let value = Data("probe-\(UUID().uuidString)".utf8)
        do {
            try store.set(value, forKey: key)
            let read = try store.data(forKey: key)
            try store.remove(forKey: key)
            let after = try store.data(forKey: key)
            let canRead = read == value
            let canDelete = after == nil
            let ok = canRead && canDelete
            return Result(
                keychainAccessible: true,
                canWrite: true,
                canRead: canRead,
                canDelete: canDelete,
                message: ok ? "Secure storage write, read, and delete succeeded." : "Secure storage returned unexpected data during the diagnostic probe."
            )
        } catch {
            return Result(
                keychainAccessible: false,
                canWrite: false,
                canRead: false,
                canDelete: false,
                message: "Secure storage probe failed: \(APRedaction.redact(String(describing: error)))"
            )
        }
    }

    /// Produces a diagnostic check for secure storage.
    public func check(store: any APSecureStore) -> APDiagnosticCheck {
        let result = Self.inspect(store: store)
        let ok = result.keychainAccessible && result.canWrite && result.canRead && result.canDelete
        return APDiagnosticCheck(id: "storage.keychain", title: "Keychain accessibility", status: ok ? .pass : .fail, detail: result.message, category: "keychain")
    }
}

/// Checks configuration, policy, snapshot, and server environment agreement.
public struct APEnvironmentInspector: Sendable {
    public init() {}

    /// Produces environment-mismatch and bundle checks.
    public func inspect(configuration: APConfiguration, policyEnvironment: APEnvironment?, snapshot: APApplicationSnapshot?, serverEnvironment: APEnvironment? = nil) -> [APDiagnosticCheck] {
        var checks: [APDiagnosticCheck] = []
        let expected = configuration.environment
        checks.append(APDiagnosticCheck(
            id: "environment.configuration",
            title: "Environment configuration",
            status: .pass,
            detail: "The SDK is configured for the \(expected.rawValue) environment against \(configuration.serverURL.host ?? "the configured server").",
            category: "configuration"
        ))
        if let policyEnvironment {
            let match = policyEnvironment == expected
            checks.append(APDiagnosticCheck(id: "environment.policy", title: "Policy environment", status: match ? .pass : .fail, detail: match ? "The cached signed policy matches the configured environment." : "The cached policy environment does not match the SDK configuration. The policy is rejected.", category: "environment"))
        }
        if let snapshot {
            let match = snapshot.environment == expected && snapshot.applicationID == configuration.applicationID
            checks.append(APDiagnosticCheck(id: "environment.snapshot", title: "Snapshot environment", status: match ? .pass : .fail, detail: match ? "The verified snapshot matches the configured application and environment." : "The verified snapshot does not match the configured application or environment.", category: "environment"))
            let bundleMatch = snapshot.publicState.application.bundleIdentifier == configuration.bundleIdentifier
            checks.append(APDiagnosticCheck(id: "environment.bundle", title: "Bundle identifier", status: bundleMatch ? .pass : .warning, detail: bundleMatch ? "The snapshot bundle identifier matches the application configuration." : "The snapshot bundle identifier differs from the application configuration. Confirm the configured bundle identifier.", category: "environment"))
        }
        if let serverEnvironment, serverEnvironment != expected {
            checks.append(APDiagnosticCheck(id: "environment.server", title: "Server environment", status: .fail, detail: "The server reported environment '\(serverEnvironment.rawValue)' but the SDK is configured for '\(expected.rawValue)'.", category: "environment"))
        }
        return checks
    }
}

/// Test-only scenario definitions. Simulations are pure functions used by tests
/// and diagnostics; they never alter SDK state and never bypass production authorization.
public enum APSimulationScenario: String, Codable, Sendable, CaseIterable {
    case serverOutage
    case expiredAuthorization
    case revokedAuthorization
    case maintenanceMode
    case invalidSignature
    case missingConfiguration
    case disabledFeatures
    case unsupportedVersion
}

/// The result of a test-only simulation.
public struct APSimulationResult: Codable, Sendable, Equatable {
    public let scenario: APSimulationScenario
    public let resultingState: APAccessState
    public let message: String
    /// Always true: simulations are test-only helpers.
    public let isTestOnly: Bool
    /// Always false: simulations never bypass or mutate production authorization.
    public let bypassedProductionAuthorization: Bool

    public init(scenario: APSimulationScenario, resultingState: APAccessState, message: String) {
        self.scenario = scenario
        self.resultingState = resultingState
        self.message = message
        self.isTestOnly = true
        self.bypassedProductionAuthorization = false
    }
}

/// Pure test-only simulations of common failure scenarios.
///
/// The simulator returns the state the SDK would resolve for each scenario. It
/// does not read or mutate manager state, cannot grant access, and cannot
/// bypass authorization: production flows never consume simulation results.
public enum APPolicySimulator {
    /// Simulates a scenario against a policy and configuration. Returns the expected state only.
    public static func simulate(_ scenario: APSimulationScenario, policy: APAccessPolicy?, configuration: APConfiguration?, now: Date = Date()) -> APSimulationResult {
        switch scenario {
        case .serverOutage:
            if let configuration, !configuration.offlineAuthorizationEnabled {
                return APSimulationResult(scenario: scenario, resultingState: .offlineRestricted, message: "The server is unreachable and offline authorization is disabled in the SDK configuration.")
            }
            if let policy, !policy.allowOfflineAuthorization {
                return APSimulationResult(scenario: scenario, resultingState: .offlineRestricted, message: "The server is unreachable and the signed policy disables offline authorization.")
            }
            return APSimulationResult(scenario: scenario, resultingState: .authorizationRequired, message: "The server is unreachable. Without a stored, locally verified authorization the app stays unauthorized; a valid stored authorization may allow offline access until its offline deadline.")
        case .expiredAuthorization:
            return APSimulationResult(scenario: scenario, resultingState: .authorizationExpired, message: "The simulated session has expired. Expired authorizations do not allow access.")
        case .revokedAuthorization:
            return APSimulationResult(scenario: scenario, resultingState: .authorizationRevoked, message: "The simulated authorization was revoked. Revoked authorizations do not allow access.")
        case .maintenanceMode:
            return APSimulationResult(scenario: scenario, resultingState: .maintenance, message: "The simulated verified maintenance policy restricts access.")
        case .invalidSignature:
            return APSimulationResult(scenario: scenario, resultingState: .authorizationRequired, message: "The simulated token or snapshot failed signature verification and is rejected. The app stays unauthorized.")
        case .missingConfiguration:
            return APSimulationResult(scenario: scenario, resultingState: .configurationError, message: "The simulated configuration is missing or invalid. Provisioning cannot run.")
        case .disabledFeatures:
            let state = evaluateState(policy: policy, configuration: configuration, appVersionOverride: nil, now: now)
            return APSimulationResult(scenario: scenario, resultingState: state, message: "Disabled feature flags never change authorization or capabilities on their own. Access follows the evaluated policy (state: \(state.rawValue)).")
        case .unsupportedVersion:
            let evaluation = evaluate(policy: policy, configuration: configuration, appVersionOverride: "0.0.0", now: now)
            if let evaluation, evaluation.outcome == .versionRestricted {
                return APSimulationResult(scenario: scenario, resultingState: .versionRestricted, message: "The simulated older application version is below the policy minimum and is restricted.")
            }
            return APSimulationResult(scenario: scenario, resultingState: .unrestricted, message: "The supplied policy has no minimum version restriction, so the simulated older version would not be blocked by policy.")
        }
    }

    private static func evaluate(policy: APAccessPolicy?, configuration: APConfiguration?, appVersionOverride: String?, now: Date) -> APPolicyEvaluation? {
        guard let policy else { return nil }
        return APPolicyEvaluator().evaluate(
            policy: policy,
            appVersion: appVersionOverride ?? configuration?.appVersion ?? "1.0.0",
            buildNumber: configuration?.buildNumber ?? "1",
            accountID: configuration?.accountIdentity,
            offlineAuthorizationEnabled: configuration?.offlineAuthorizationEnabled ?? true,
            maximumOfflineDurationOverride: configuration?.maximumOfflineDurationOverride,
            revalidationIntervalOverride: configuration?.revalidationIntervalOverride
        )
    }

    private static func evaluateState(policy: APAccessPolicy?, configuration: APConfiguration?, appVersionOverride: String?, now: Date) -> APAccessState {
        guard let evaluation = evaluate(policy: policy, configuration: configuration, appVersionOverride: appVersionOverride, now: now) else {
            return .unavailable
        }
        switch evaluation.outcome {
        case .unrestricted: return .unrestricted
        case .requiresAuthorization: return .authorizationRequired
        case .accountRestricted: return .authorizationRequired
        case .maintenance, .lockedDown: return .maintenance
        case .versionRestricted: return .versionRestricted
        }
    }
}
