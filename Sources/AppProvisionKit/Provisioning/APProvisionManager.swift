import Foundation

/// The central actor that coordinates configuration, policy, secure storage,
/// code redemption, session verification, and observable access states.
///
/// Create one manager per application and environment. Do not create a new
/// manager on every screen. Developers normally wrap it in their own
/// `APManager` (see `Examples/Integration/APManager.swift`).
public actor APProvisionManager {
    public let configuration: APConfiguration

    // MARK: - Subsystems

    /// Feature flags from verified snapshots. Reads are local; flags never grant capabilities.
    public nonisolated let features: APFeatureManager
    /// Typed remote configuration from verified snapshots.
    public nonisolated let remoteConfiguration: APRemoteConfigurationManager
    /// Application-defined capability evaluation with explicit-deny precedence.
    public nonisolated let capabilities: APCapabilityManager
    /// Provisioning profile metadata and deterministic local profile evaluation.
    public nonisolated let profiles: APProvisioningProfileManager
    /// Server-authoritative access group membership from verified snapshots.
    public nonisolated let groups: APAccessGroupManager
    /// Release channel state resolved by the server.
    public nonisolated let releases: APReleaseManager
    /// Headless update policy state. The SDK never installs updates.
    public nonisolated let updates: APUpdateManager
    /// Active announcements and local dismissal state. The SDK never displays UI.
    public nonisolated let announcements: APAnnouncementManager
    /// Maintenance and emergency state from verified snapshots.
    public nonisolated let maintenance: APMaintenanceManager
    /// Deterministic rollout evaluation over locally configured rollouts.
    public nonisolated let rollouts: APRolloutManager
    /// Access requests for installations without an access code.
    public nonisolated let accessRequests: APAccessRequestManager
    /// Device key and proof-of-possession management.
    public nonisolated let devices: APDeviceTrustManager
    /// Session storage and local validation.
    public nonisolated let sessions: APSessionManager
    /// The atomically published, integrity-protected application snapshot state.
    public nonisolated let state: APApplicationStateManager
    /// Unified event stream supporting multiple independent observers.
    public nonisolated let events: APEventManager
    /// Structured, privacy-conscious diagnostics.
    public nonisolated let diagnostics: APDiagnosticsManager
    /// Client-side security view over verified snapshots and observed events.
    public nonisolated let security: APSecurityCenter
    /// Passive network connectivity observer (advisory only).
    public nonisolated let networkInspector: APNetworkInspector

    private struct Components: Sendable {
        let apiClient: APAPIClient
        let securityEngine: APSecurityEngine
        let persistence: APPersistenceManager
        let sessionManager: APSessionManager
        let policyManager: APPolicyManager
        let deviceManager: APDeviceManager
        let diagnostics: APDiagnosticsManager
        let snapshotValidator: APSnapshotValidator
    }

    private let components: Components?
    private let configurationError: APConfigurationError?
    private let clock: any APClock
    private let codeValidator = APCodeValidator()
    private let policyEvaluator = APPolicyEvaluator()

    private var accessStateValue: APAccessState = .uninitialized
    private var didPropagateCachedSnapshot = false
    private var summary: APAccessSummary
    private var policy: APAccessPolicy?
    private var isInitialized = false
    private var initializationTask: Task<APAccessState, Never>?
    private var refreshTask: Task<APAccessState, Never>?

    private var stateContinuations: [UUID: AsyncStream<APAccessState>.Continuation] = [:]
    private var summaryContinuations: [UUID: AsyncStream<APAccessSummary>.Continuation] = [:]

    // MARK: - Initialization

    /// Creates a manager with the production Keychain store and URLSession transport.
    public init(configuration: APConfiguration) {
        self.init(
            configuration: configuration,
            transport: APURLSessionTransport(configuration: configuration.networkConfiguration),
            secureStore: APKeychainManager(service: configuration.keychainService),
            clock: APSystemClock(),
            sleeper: nil
        )
    }

    /// Creates a manager with injected dependencies. Used by tests and advanced integrators.
    init(
        configuration: APConfiguration,
        transport: any APHTTPTransport,
        secureStore: any APSecureStore,
        clock: any APClock,
        sleeper: (@Sendable (TimeInterval) async throws -> Void)?
    ) {
        self.configuration = configuration
        self.clock = clock
        let initialSummary = APAccessSummary(state: .uninitialized, updatedAt: clock.now())
        self.summary = initialSummary

        // Subsystems are lightweight actors over local state. None performs network
        // or Keychain work during construction, so creating them eagerly is cheap
        // and avoids forcing developers to initialize subsystems manually.
        let diagnosticsManager = APDiagnosticsManager(configuration: configuration.logging, clock: clock)
        let persistenceManager = APPersistenceManager(
            secureStore: secureStore,
            namespace: "\(configuration.applicationID).\(configuration.environment.rawValue)"
        )
        let sessionManager = APSessionManager(persistence: persistenceManager, clock: clock)
        let eventsManager = APEventManager()
        let stateManager = APApplicationStateManager(store: secureStore, clock: clock)
        let inspector = APNetworkInspector()
        self.diagnostics = diagnosticsManager
        self.events = eventsManager
        self.state = stateManager
        self.sessions = sessionManager
        self.features = APFeatureManager(clock: clock)
        self.remoteConfiguration = APRemoteConfigurationManager(clock: clock)
        self.capabilities = APCapabilityManager()
        self.profiles = APProvisioningProfileManager()
        self.groups = APAccessGroupManager()
        self.releases = APReleaseManager()
        self.updates = APUpdateManager(configuration: configuration)
        self.announcements = APAnnouncementManager(store: secureStore, clock: clock)
        self.maintenance = APMaintenanceManager(clock: clock)
        self.rollouts = APRolloutManager()
        self.security = APSecurityCenter(clock: clock)
        self.networkInspector = inspector
        self.networkInspector.start()

        do {
            try configuration.validate()
            let securityEngine = try APSecurityEngine(configuration: configuration)
            let apiClient: APAPIClient
            if let sleeper {
                apiClient = APAPIClient(configuration: configuration, transport: transport, sleeper: sleeper)
            } else {
                apiClient = APAPIClient(configuration: configuration, transport: transport)
            }
            let policyManager = APPolicyManager(
                configuration: configuration,
                securityEngine: securityEngine,
                policyStore: persistenceManager.policy,
                clock: clock,
                diagnostics: diagnosticsManager
            )
            let deviceManager = APDeviceManager(store: persistenceManager.device, clock: clock)
            let validator = try APSnapshotValidator(configuration: configuration)
            self.accessRequests = APAccessRequestManager(configuration: configuration, apiClient: apiClient, store: secureStore, clock: clock)
            self.devices = APDeviceTrustManager(configuration: configuration, apiClient: apiClient, secureStore: secureStore, clock: clock)
            self.configurationError = nil
            self.components = Components(
                apiClient: apiClient,
                securityEngine: securityEngine,
                persistence: persistenceManager,
                sessionManager: sessionManager,
                policyManager: policyManager,
                deviceManager: deviceManager,
                diagnostics: diagnosticsManager,
                snapshotValidator: validator
            )
        } catch let error as APConfigurationError {
            self.accessRequests = APAccessRequestManager(configuration: configuration, apiClient: nil, store: secureStore, clock: clock)
            self.devices = APDeviceTrustManager(configuration: configuration, apiClient: nil, secureStore: secureStore, clock: clock)
            self.configurationError = error
            self.components = nil
        } catch let error as APError {
            self.accessRequests = APAccessRequestManager(configuration: configuration, apiClient: nil, store: secureStore, clock: clock)
            self.devices = APDeviceTrustManager(configuration: configuration, apiClient: nil, secureStore: secureStore, clock: clock)
            if case .configuration(let configurationError) = error {
                self.configurationError = configurationError
            } else {
                self.configurationError = .invalidSigningKey("configuration")
            }
            self.components = nil
        } catch {
            self.accessRequests = APAccessRequestManager(configuration: configuration, apiClient: nil, store: secureStore, clock: clock)
            self.devices = APDeviceTrustManager(configuration: configuration, apiClient: nil, secureStore: secureStore, clock: clock)
            self.configurationError = .invalidSigningKey("configuration")
            self.components = nil
        }
    }

    // MARK: - Observable state

    /// The current access state.
    public var currentAccessState: APAccessState { accessStateValue }

    /// The current safe summary.
    public var currentSummary: APAccessSummary { summary }

    /// The last verified remote policy, when available.
    public var currentPolicy: APAccessPolicy? { policy }

    /// True when the policy or server places the application in maintenance or lockdown.
    public var isMaintenanceMode: Bool { accessStateValue == .maintenance }

    /// True unless the installed version or build is restricted.
    public var isVersionSupported: Bool { accessStateValue != .versionRestricted }

    /// A lifecycle snapshot for diagnostics.
    public var provisioningState: APProvisioningState {
        APProvisioningState(
            accessState: accessStateValue,
            isInitialized: isInitialized,
            hasStoredAuthorization: summary.authorizationID != nil,
            hasCachedPolicy: policy != nil,
            lastUpdatedAt: summary.updatedAt
        )
    }

    /// The authorization status matching the current access state.
    public var authorizationStatus: APAuthorizationStatus {
        switch accessStateValue {
        case .unrestricted: return .unrestricted
        case .authorized: return summary.isOfflineAuthorized ? .offlineAuthorized : .valid
        case .authorizationExpired: return .expired
        case .authorizationRevoked: return .revoked
        case .authorizationRequired, .validatingCode: return .required
        case .configurationError, .deviceRestricted, .versionRestricted, .maintenance, .offlineRestricted, .unavailable, .uninitialized, .initializing, .checkingPolicy:
            return .unknown
        }
    }

    /// A stream of access-state changes. The current state is emitted first.
    public func states() -> AsyncStream<APAccessState> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<APAccessState>.makeStream(bufferingPolicy: .bufferingNewest(1))
        stateContinuations[id] = continuation
        continuation.yield(accessStateValue)
        continuation.onTermination = { @Sendable [weak self] _ in
            Task { await self?.removeStateContinuation(id) }
        }
        return stream
    }

    /// A stream of detailed summaries. The current summary is emitted first.
    public func summaries() -> AsyncStream<APAccessSummary> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<APAccessSummary>.makeStream(bufferingPolicy: .bufferingNewest(1))
        summaryContinuations[id] = continuation
        continuation.yield(summary)
        continuation.onTermination = { @Sendable [weak self] _ in
            Task { await self?.removeSummaryContinuation(id) }
        }
        return stream
    }

    private func removeStateContinuation(_ id: UUID) { stateContinuations.removeValue(forKey: id) }
    private func removeSummaryContinuation(_ id: UUID) { summaryContinuations.removeValue(forKey: id) }

    private func publish(
        _ newState: APAccessState,
        message: String? = nil,
        authorization: APStoredAuthorization? = nil,
        isOffline: Bool = false,
        requiredVersion: String? = nil,
        requiredBuild: String? = nil
    ) async {
        let previousAccessState = accessStateValue
        accessStateValue = newState
        let newSummary = APAccessSummary(
            state: newState,
            message: message,
            policyRevision: policy?.revision,
            policyMode: policy?.mode,
            authorizationID: authorization?.claims.authorizationID,
            sessionID: authorization?.claims.sessionID,
            authorizationExpiresAt: authorization?.claims.expiresAt,
            lastVerifiedAt: authorization?.lastVerifiedAt ?? authorization?.storedAt,
            isOfflineAuthorized: isOffline,
            requiredMinimumVersion: requiredVersion ?? policy?.minimumAppVersion,
            requiredMinimumBuild: requiredBuild ?? policy?.minimumBuildNumber,
            updatedAt: clock.now()
        )
        summary = newSummary
        for continuation in stateContinuations.values {
            continuation.yield(newState)
        }
        for continuation in summaryContinuations.values {
            continuation.yield(newSummary)
        }
        if let diagnostics = components?.diagnostics {
            await diagnostics.noteAccessState(newState, offlineAuthorized: isOffline)
        }
        events.emit(.accessStateChanged(newState))
        if newState != previousAccessState {
            switch newState {
            case .authorizationRevoked:
                events.emit(.authorizationRevoked)
            case .authorizationExpired:
                events.emit(.authorizationExpired)
            case .maintenance:
                events.emit(.maintenanceChanged(APMaintenanceState(active: true, message: message)))
            default:
                break
            }
        }
    }

    // MARK: - Public operations

    /// Initializes provisioning and returns the resolved access state.
    ///
    /// Concurrent calls share one initialization operation.
    @discardableResult
    public func initialize() async -> APAccessState {
        if isInitialized, accessStateValue != .uninitialized { return accessStateValue }
        if let initializationTask {
            return await initializationTask.value
        }
        let task = Task { await self.performInitialize() }
        initializationTask = task
        let result = isInitialized ? accessStateValue : await task.value
        if initializationTask == task { initializationTask = nil }
        return result
    }

    /// Redeems an access code and returns the resulting access state.
    ///
    /// Invalid codes leave the application unauthorized and throw an `APError.authorization`.
    @discardableResult
    public func redeemCode(_ code: String) async throws -> APAccessState {
        guard let components else {
            let error = APError.configuration(configurationError ?? .missingApplicationID)
            await publish(.configurationError, message: error.userFacingMessage)
            throw error
        }
        let previousState = accessStateValue
        let validation = codeValidator.validate(code)
        guard validation.isValid, let normalized = validation.normalized else {
            let next: APAccessState = previousState.allowsAccess ? previousState : .authorizationRequired
            await publish(next, message: validation.reason)
            throw APError.authorization(.invalidCodeFormat)
        }

        await publish(previousState.allowsAccess ? previousState : .validatingCode, message: nil)

        let identity: APDeviceIdentity
        do {
            identity = try await components.deviceManager.ensureIdentity()
        } catch {
            await publish(.configurationError, message: "The installation identity could not be stored securely.")
            throw error
        }

        let context = makeContext(identity: identity, requestID: APSecureRandom.uuidString())
        let payload = APCodeRedeemPayload(
            code: normalized,
            context: context,
            idempotencyKey: APSecureRandom.uuidString()
        )
        do {
            let response = try await components.apiClient.redeemCode(request: payload)
            let verified = try components.securityEngine.verifyAuthorization(
                token: response.authorizationToken,
                configuration: configuration,
                installationID: identity.installationID,
                now: clock.now()
            )
            guard verified.claims.sessionID == response.sessionId,
                  verified.claims.authorizationID == response.authorizationId
            else {
                throw APError.security(.tokenMalformed)
            }
            if let policyToken = response.policyToken {
                if let accepted = try? await components.policyManager.acceptPolicyToken(policyToken) {
                    self.policy = accepted.policy
                }
            }
            let stored = try await components.sessionManager.store(token: verified, now: clock.now())
            await components.diagnostics.noteSessionVerify()
            await components.diagnostics.record(
                .authorization,
                level: .information,
                message: "Access code redeemed. Session \(verified.claims.sessionID) established."
            )
            await publish(.authorized, message: policy?.customMessage, authorization: stored)
            await syncSnapshot(identity: identity, authorizationToken: stored.token)
            return accessStateValue
        } catch {
            let (mapped, nextState) = mapRedemptionFailure(error, previousState: previousState)
            await components.diagnostics.record(
                .authorization,
                level: .warning,
                message: "Access code redemption failed: \(mapped.description)"
            )
            await publish(nextState, message: mapped.userFacingMessage)
            throw mapped
        }
    }

    /// Refreshes the policy and authorization from the server.
    ///
    /// Concurrent calls share one refresh operation.
    @discardableResult
    public func refreshAccess() async -> APAccessState {
        if let refreshTask {
            return await refreshTask.value
        }
        let task = Task { await self.performRefreshAccess() }
        refreshTask = task
        let result = await task.value
        if refreshTask == task { refreshTask = nil }
        return result
    }

    /// Clears the local authorization and attempts to revoke the session remotely.
    ///
    /// Remote revocation failures are ignored because the local authorization is
    /// already removed; the server session will expire on its own.
    public func clearAuthorization() async throws {
        guard let components else {
            throw APError.configuration(configurationError ?? .missingApplicationID)
        }
        if let stored = await components.sessionManager.storedAuthorization() {
            _ = try? await components.apiClient.revokeSession(token: stored.token)
        }
        try await components.sessionManager.clear()
        await components.diagnostics.record(.authorization, level: .information, message: "Authorization cleared locally.")

        let nextState: APAccessState
        var evaluationPolicy: APAccessPolicy? = policy
        if evaluationPolicy == nil {
            evaluationPolicy = await components.policyManager.usableCachedPolicy(now: clock.now())?.policy
        }
        if let evaluationPolicy {
            policy = evaluationPolicy
            let evaluation = evaluate(evaluationPolicy)
            switch evaluation.outcome {
            case .unrestricted:
                nextState = .unrestricted
            case .maintenance, .lockedDown:
                nextState = .maintenance
            case .versionRestricted:
                nextState = .versionRestricted
            case .requiresAuthorization, .accountRestricted:
                nextState = .authorizationRequired
            }
        } else {
            nextState = .uninitialized
        }
        await publish(nextState, message: nil)
        if let identity = try? await components.deviceManager.ensureIdentity() {
            await syncSnapshot(identity: identity, authorizationToken: nil)
        }
    }

    /// Returns the installation identity, creating it when needed.
    public func deviceIdentity() async -> APDeviceIdentity? {
        guard let components else { return nil }
        return try? await components.deviceManager.ensureIdentity()
    }

    /// Registers or updates installation metadata with the server.
    @discardableResult
    public func registerDevice() async throws -> APDeviceRegistration {
        guard let components else {
            throw APError.configuration(configurationError ?? .missingApplicationID)
        }
        let identity: APDeviceIdentity
        do {
            identity = try await components.deviceManager.ensureIdentity()
        } catch {
            throw error
        }
        let context = makeContext(identity: identity, requestID: APSecureRandom.uuidString())
        return try await components.deviceManager.register(
            apiClient: components.apiClient,
            context: context,
            identity: identity
        )
    }

    /// Returns a health snapshot. No diagnostic data leaves the device automatically.
    public func health() async -> APHealthStatus {
        guard let components else {
            return APHealthStatus(
                logLevel: configuration.logging.level,
                accessState: accessStateValue,
                isOfflineAuthorized: summary.isOfflineAuthorized,
                lastPolicyFetchAt: nil,
                lastSessionVerifyAt: nil,
                recordedEvents: 0,
                generatedAt: clock.now()
            )
        }
        return await components.diagnostics.health()
    }

    /// Returns the bounded, redacted in-memory diagnostic events.
    public func diagnosticEvents() async -> [APDiagnosticEvent] {
        guard let components else { return [] }
        return await components.diagnostics.recordedEvents()
    }

    // MARK: - Initialization flow

    private func performInitialize() async -> APAccessState {
        guard let components else {
            await publish(.configurationError, message: configurationError?.description)
            return .configurationError
        }
        await components.diagnostics.record(.initialization, level: .information, message: "Initialization started.")
        await publish(.initializing)
        if !didPropagateCachedSnapshot {
            didPropagateCachedSnapshot = true
            if let cached = await state.loadCachedSnapshot() {
                await propagateSnapshot(cached, previous: nil)
            }
        }

        let identity: APDeviceIdentity
        do {
            identity = try await components.deviceManager.ensureIdentity()
        } catch {
            await publish(.configurationError, message: "The installation identity could not be stored securely.")
            return .configurationError
        }

        await publish(.checkingPolicy)
        let outcome = await loadPolicy(identity: identity, forceRemote: false)
        guard let signed = outcome.signed else {
            let failedState = outcome.failureState ?? .unavailable
            await publish(failedState, message: outcome.message)
            return failedState
        }
        policy = signed.policy
        let evaluation = evaluate(signed.policy)
        _ = await resolve(
            signed: signed,
            evaluation: evaluation,
            identity: identity,
            policyFromCache: outcome.fromCache,
            forceRemoteVerify: false,
            preferRefresh: false,
            registerDevice: configuration.registersDeviceOnInitialize
        )
        let storedToken = (await components.sessionManager.storedAuthorization())?.token
        await syncSnapshot(identity: identity, authorizationToken: storedToken)
        isInitialized = true
        return accessStateValue
    }

    private func performRefreshAccess() async -> APAccessState {
        guard let components else {
            await publish(.configurationError, message: configurationError?.description)
            return .configurationError
        }
        let identity: APDeviceIdentity
        do {
            identity = try await components.deviceManager.ensureIdentity()
        } catch {
            await publish(.configurationError, message: "The installation identity could not be stored securely.")
            return .configurationError
        }
        await publish(.checkingPolicy)
        let outcome = await loadPolicy(identity: identity, forceRemote: true)
        guard let signed = outcome.signed else {
            let failedState = outcome.failureState ?? .unavailable
            await publish(failedState, message: outcome.message)
            return failedState
        }
        policy = signed.policy
        let evaluation = evaluate(signed.policy)
        _ = await resolve(
            signed: signed,
            evaluation: evaluation,
            identity: identity,
            policyFromCache: outcome.fromCache,
            forceRemoteVerify: true,
            preferRefresh: true,
            registerDevice: false
        )
        let storedToken = (await components.sessionManager.storedAuthorization())?.token
        await syncSnapshot(identity: identity, authorizationToken: storedToken)
        isInitialized = true
        return accessStateValue
    }

    // MARK: - Verified application snapshot

    /// Applies one verified snapshot to every subsystem and emits change events.
    private func propagateSnapshot(_ snapshot: APApplicationSnapshot, previous: APApplicationSnapshot?) async {
        let before: APApplicationSnapshot?
        if let previous {
            before = previous
        } else {
            before = await state.currentSnapshot
        }
        await features.apply(snapshot)
        await remoteConfiguration.apply(snapshot)
        await capabilities.apply(snapshot)
        await profiles.apply(snapshot)
        await groups.apply(snapshot)
        await releases.apply(snapshot)
        await updates.apply(snapshot)
        await maintenance.apply(snapshot)
        await announcements.apply(snapshot)
        await rollouts.apply(snapshot)
        await security.apply(snapshot)
        events.emit(.snapshotUpdated(snapshot.revision))
        if before == nil || before?.publicState.features != snapshot.publicState.features || before?.authorized?.features != snapshot.authorized?.features {
            events.emit(.featureFlagsUpdated)
        }
        if before == nil || before?.publicState.configuration != snapshot.publicState.configuration || before?.authorized?.configuration != snapshot.authorized?.configuration {
            events.emit(.remoteConfigurationUpdated)
        }
        if before == nil || before?.publicState.announcements != snapshot.publicState.announcements || before?.authorized?.announcements != snapshot.authorized?.announcements {
            events.emit(.announcementsUpdated)
        }
        if before == nil || before?.publicState.maintenance != snapshot.publicState.maintenance || before?.authorized?.maintenance != snapshot.authorized?.maintenance {
            events.emit(.maintenanceChanged(snapshot.authorized?.maintenance ?? snapshot.publicState.maintenance))
        }
        let oldCapabilities = before?.authorized?.activeCapabilities ?? []
        let newCapabilities = snapshot.authorized?.activeCapabilities ?? []
        if before == nil || oldCapabilities != newCapabilities {
            events.emit(.capabilitiesChanged(snapshot.activeCapabilities))
        }
    }

    /// Fetches, verifies, and atomically applies the application snapshot.
    /// Failures are non-fatal so the legacy policy/session flows keep working
    /// when the snapshot endpoint is not available.
    private func syncSnapshot(identity: APDeviceIdentity, authorizationToken: String?) async {
        guard let components else { return }
        do {
            let envelope = try await components.apiClient.fetchSnapshot(
                context: makeContext(identity: identity),
                platform: identity.platform,
                authorizationToken: authorizationToken,
                channel: nil
            )
            let previous = await state.currentSnapshot
            let verified = try await state.applyVerified(
                envelope: envelope,
                validator: components.snapshotValidator,
                configuration: configuration,
                now: clock.now()
            )
            if previous?.snapshotRevision != verified.snapshotRevision || previous?.issuedAt != verified.issuedAt {
                await propagateSnapshot(verified, previous: previous)
            }
            if verified.authorized == nil, let errorCode = verified.publicState.authorizationError {
                await handleSnapshotAuthorizationError(errorCode)
            }
        } catch {
            await components.diagnostics.record(
                .network,
                level: .debug,
                message: "Snapshot sync skipped: \(APRedaction.redact(String(describing: error)))"
            )
        }
    }

    /// Applies a verified revocation or device restriction reported by a signed snapshot.
    private func handleSnapshotAuthorizationError(_ code: String) async {
        guard let components else { return }
        switch code {
        case "revoked", "policy_changed", "invalid_token":
            if await components.sessionManager.storedAuthorization() != nil {
                try? await components.sessionManager.clear()
                if accessStateValue.allowsAccess {
                    let message = code == "policy_changed"
                        ? "The access policy changed and the authorization is no longer valid."
                        : "The authorization was revoked."
                    await publish(.authorizationRevoked, message: message)
                }
            }
        case "device_revoked":
            await devices.markRevoked()
            if accessStateValue == .authorized {
                await publish(.deviceRestricted, message: "This installation has been revoked.")
            }
        case "expired":
            if accessStateValue == .authorized {
                await publish(.authorizationExpired, message: "The authorization has expired. Enter an access code.")
            }
        default:
            break
        }
    }

    // MARK: - Capabilities and diagnostics

    /// True when the capability is granted by the verified snapshot and not denied.
    public func hasCapability(_ capability: APCapabilityID) async -> Bool {
        await capabilities.has(capability)
    }

    /// True when the capability is granted by the verified snapshot and not denied.
    public func hasCapability(_ capability: String) async -> Bool {
        await capabilities.has(capability)
    }

    /// The capabilities granted by the latest verified snapshot. Denied capabilities are excluded.
    public var activeCapabilities: Set<APCapabilityID> {
        get async { await capabilities.activeCapabilities }
    }

    /// Builds a structured, redacted developer diagnostic report.
    /// Diagnostics never bypass authorization and never include tokens or secrets.
    public func diagnosticReport() async -> APDiagnosticReport {
        let snapshot = await state.currentSnapshot
        let storedAuth: APStoredAuthorization?
        let cachedPolicy: APSignedPolicy?
        if let components {
            storedAuth = await components.sessionManager.storedAuthorization()
            cachedPolicy = await components.policyManager.usableCachedPolicy(now: clock.now())
        } else {
            storedAuth = nil
            cachedPolicy = nil
        }
        var checks: [APDiagnosticCheck] = []
        checks.append(contentsOf: APIntegrationInspector().inspect(
            configuration: configurationError == nil ? configuration : nil,
            accessState: accessStateValue,
            hasStoredAuthorization: storedAuth != nil,
            hasCachedPolicy: cachedPolicy != nil,
            snapshotAvailable: snapshot != nil,
            authorizationExpiresAt: storedAuth?.claims.expiresAt,
            now: clock.now()
        ))
        checks.append(contentsOf: APEnvironmentInspector().inspect(
            configuration: configuration,
            policyEnvironment: cachedPolicy?.policy.environment ?? policy?.environment,
            snapshot: snapshot
        ))
        if let snapshot {
            checks.append(contentsOf: APConfigurationDiagnostics().inspect(snapshot: snapshot.authorized?.configuration ?? snapshot.publicState.configuration))
        }
        checks.append(contentsOf: networkInspector.inspect(serverReachable: nil))
        if let components {
            checks.append(APStorageDiagnostics().check(store: components.persistence.keychain))
        }
        let securityDiagnostics = await security.diagnostics()
        checks.append(contentsOf: securityDiagnostics.checks(configuration: configurationError == nil ? configuration : nil, snapshot: snapshot))
        let trustState = await devices.trustState
        checks.append(APDiagnosticCheck(id: "device.trust", title: "Device trust", status: trustState == .invalid || trustState == .revoked ? .warning : (trustState == .posVerified ? .pass : .unknown), detail: "Device trust state: \(trustState.rawValue). Proof of possession is optional unless required by policy.", category: "device"))
        if let policy {
            let evaluation = evaluate(policy)
            checks.append(APDiagnosticCheck(id: "policy.evaluation", title: "Policy evaluation", status: .pass, detail: "Policy revision \(policy.revision) evaluated with outcome \(String(describing: evaluation.outcome)).", category: "policy"))
        }
        return await diagnostics.makeReport(checks: checks)
    }

    // MARK: - Policy loading

    private struct PolicyLoadOutcome {
        let signed: APSignedPolicy?
        let fromCache: Bool
        let failureState: APAccessState?
        let message: String?
    }

    private func loadPolicy(identity: APDeviceIdentity, forceRemote: Bool) async -> PolicyLoadOutcome {
        guard let components else {
            return PolicyLoadOutcome(signed: nil, fromCache: false, failureState: .configurationError, message: "Invalid configuration.")
        }
        let context = makeContext(identity: identity, requestID: APSecureRandom.uuidString())
        do {
            let signed = try await components.policyManager.refreshPolicy {
                let response = try await components.apiClient.fetchPolicy(context: context)
                return response.policyToken
            }
            return PolicyLoadOutcome(signed: signed, fromCache: false, failureState: nil, message: nil)
        } catch {
            if isConnectivityFailure(error) {
                if let cached = await components.policyManager.usableCachedPolicy(now: clock.now()) {
                    await components.diagnostics.record(
                        .network,
                        level: .warning,
                        message: "Policy refresh failed; using the cached signed policy."
                    )
                    return PolicyLoadOutcome(
                        signed: cached,
                        fromCache: true,
                        failureState: nil,
                        message: "Using the cached access policy while offline."
                    )
                }
                let hasAuthorization = await components.sessionManager.storedAuthorization() != nil
                return PolicyLoadOutcome(
                    signed: nil,
                    fromCache: false,
                    failureState: hasAuthorization ? .offlineRestricted : .unavailable,
                    message: "The provisioning service is unavailable and no cached policy exists."
                )
            }
            if case APError.network(.http(let status, let code, let message)) = error,
               status == 400 || status == 403 || status == 404 {
                let text = message ?? code ?? "The application is not registered for this environment."
                return PolicyLoadOutcome(signed: nil, fromCache: false, failureState: .configurationError, message: text)
            }
            let text = error.asAPError.userFacingMessage
            await components.diagnostics.record(.policy, level: .error, message: "Policy load failed: \(error)")
            return PolicyLoadOutcome(signed: nil, fromCache: false, failureState: .configurationError, message: text)
        }
    }

    private func evaluate(_ policy: APAccessPolicy) -> APPolicyEvaluation {
        policyEvaluator.evaluate(
            policy: policy,
            appVersion: configuration.appVersion,
            buildNumber: configuration.buildNumber,
            accountID: configuration.accountIdentity,
            offlineAuthorizationEnabled: configuration.offlineAuthorizationEnabled,
            maximumOfflineDurationOverride: configuration.maximumOfflineDurationOverride,
            revalidationIntervalOverride: configuration.revalidationIntervalOverride
        )
    }

    // MARK: - Access resolution

    private func resolve(
        signed: APSignedPolicy,
        evaluation: APPolicyEvaluation,
        identity: APDeviceIdentity,
        policyFromCache: Bool,
        forceRemoteVerify: Bool,
        preferRefresh: Bool,
        registerDevice: Bool
    ) async -> APAccessState {
        guard let components else { return .configurationError }

        switch evaluation.outcome {
        case .maintenance(let message):
            await publish(.maintenance, message: message)
            return .maintenance
        case .lockedDown(let message):
            await publish(.maintenance, message: message)
            return .maintenance
        case .versionRestricted:
            await publish(
                .versionRestricted,
                message: evaluation.message,
                requiredVersion: signed.policy.minimumAppVersion,
                requiredBuild: signed.policy.minimumBuildNumber
            )
            return .versionRestricted
        case .accountRestricted:
            await publish(.authorizationRequired, message: evaluation.message)
            return .authorizationRequired
        case .unrestricted:
            await publish(.unrestricted, message: evaluation.message)
            return .unrestricted
        case .requiresAuthorization:
            break
        }

        if registerDevice {
            do {
                let context = makeContext(identity: identity, requestID: APSecureRandom.uuidString())
                let registration = try await components.deviceManager.register(
                    apiClient: components.apiClient,
                    context: context,
                    identity: identity
                )
                if registration.revoked {
                    await publish(.deviceRestricted, message: "This installation has been revoked.")
                    return .deviceRestricted
                }
            } catch {
                // Connectivity failures are handled by the authorization/offline flow below.
                await components.diagnostics.record(.network, level: .debug, message: "Device registration skipped: \(error)")
            }
        }

        let now = clock.now()
        let bindingRequired = evaluation.deviceBindingRequired || signed.policy.mode == .authorizedDevicesOnly
        let (stored, localState) = await components.sessionManager.validateLocal(
            configuration: configuration,
            installationID: identity.installationID,
            requiresDeviceBinding: bindingRequired,
            policyGeneration: signed.policy.authorizationGeneration,
            offlineDeadline: nil,
            now: now
        )
        guard let stored else {
            await publish(.authorizationRequired, message: evaluation.message)
            return .authorizationRequired
        }

        switch localState {
        case .missing:
            await publish(.authorizationRequired, message: evaluation.message)
            return .authorizationRequired
        case .policyGenerationMismatch:
            try? await components.sessionManager.clear()
            await publish(.authorizationRevoked, message: "The access policy changed and the authorization is no longer valid.")
            return .authorizationRevoked
        case .bindingMismatch, .notYetValid:
            await publish(.authorizationRequired, message: "The stored authorization is not valid for this installation. Enter an access code.")
            return .authorizationRequired
        case .expired, .offlineExpired:
            if policyFromCache {
                return await offlineAccessDecision(
                    stored: stored,
                    evaluation: evaluation,
                    identity: identity,
                    bindingRequired: bindingRequired,
                    message: nil
                )
            }
            return await performRemoteRefresh(
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired,
                allowExpired: false
            )
        case .valid:
            break
        case .revoked:
            try? await components.sessionManager.clear()
            await publish(.authorizationRevoked, message: "The authorization was revoked.")
            return .authorizationRevoked
        case .offlineDisabled:
            await publish(.offlineRestricted, message: "Offline authorization is disabled.")
            return .offlineRestricted
        }

        if policyFromCache {
            return await offlineAccessDecision(
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired,
                message: evaluation.message
            )
        }

        if preferRefresh {
            return await performRemoteRefresh(
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired,
                allowExpired: true
            )
        }

        let lastVerified = stored.lastVerifiedAt ?? stored.storedAt
        let needsVerification = forceRemoteVerify
            || signed.policy.requireSessionRevalidation
            || stored.claims.policyRevision != signed.policy.revision
            || now.timeIntervalSince(lastVerified) >= evaluation.revalidationInterval

        if !needsVerification {
            await publish(.authorized, message: evaluation.message, authorization: stored)
            return .authorized
        }

        let context = makeContext(identity: identity, requestID: APSecureRandom.uuidString())
        let result = await components.sessionManager.coalescedRemoteSessionOperation {
            do {
                return .success(try await components.apiClient.verifySession(token: stored.token, context: context))
            } catch {
                return .failure(error)
            }
        }
        switch result {
        case .success(let response):
            return await applySessionResponse(
                response,
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired,
                allowExpiredRefresh: true
            )
        case .failure(let error):
            return await handleRemoteFailure(
                error,
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired
            )
        }
    }

    private func performRemoteRefresh(
        stored: APStoredAuthorization,
        evaluation: APPolicyEvaluation,
        identity: APDeviceIdentity,
        bindingRequired: Bool,
        allowExpired: Bool
    ) async -> APAccessState {
        guard let components else { return .configurationError }
        let context = makeContext(identity: identity, requestID: APSecureRandom.uuidString())
        let result = await components.sessionManager.coalescedRemoteSessionOperation {
            do {
                return .success(try await components.apiClient.refreshSession(token: stored.token, context: context))
            } catch {
                return .failure(error)
            }
        }
        switch result {
        case .success(let response):
            return await applySessionResponse(
                response,
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired,
                allowExpiredRefresh: false
            )
        case .failure(let error):
            if allowExpired {
                return await handleRemoteFailure(
                    error,
                    stored: stored,
                    evaluation: evaluation,
                    identity: identity,
                    bindingRequired: bindingRequired
                )
            }
            return await handleRemoteFailure(
                error,
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired
            )
        }
    }

    private func applySessionResponse(
        _ response: APSessionStatusResponse,
        stored: APStoredAuthorization,
        evaluation: APPolicyEvaluation,
        identity: APDeviceIdentity,
        bindingRequired: Bool,
        allowExpiredRefresh: Bool
    ) async -> APAccessState {
        guard let components else { return .configurationError }
        await components.diagnostics.noteSessionVerify()

        if let policyToken = response.policyToken,
           let accepted = try? await components.policyManager.acceptPolicyToken(policyToken) {
            self.policy = accepted.policy
        }

        switch response.status {
        case "valid", "refreshed":
            var current = stored
            if let fresh = response.authorizationToken {
                do {
                    let verified = try components.securityEngine.verifyAuthorization(
                        token: fresh,
                        configuration: configuration,
                        installationID: identity.installationID,
                        now: clock.now()
                    )
                    if let policy, verified.claims.authorizationGeneration != policy.authorizationGeneration {
                        try? await components.sessionManager.clear()
                        await publish(.authorizationRevoked, message: "The access policy changed and the authorization is no longer valid.")
                        return .authorizationRevoked
                    }
                    current = try await components.sessionManager.store(token: verified, now: clock.now())
                } catch {
                    await components.diagnostics.record(.signature, level: .error, message: "Fresh authorization token failed verification: \(error)")
                    await publish(.authorizationRequired, message: "The refreshed authorization could not be verified.")
                    return .authorizationRequired
                }
            } else {
                try? await components.sessionManager.markVerified(at: clock.now())
                if let updated = await components.sessionManager.storedAuthorization() {
                    current = updated
                }
            }
            await components.diagnostics.record(
                .session,
                level: .information,
                message: "Session \(current.claims.sessionID) verified."
            )
            await publish(.authorized, message: evaluation.message, authorization: current)
            return .authorized

        case "expired":
            if allowExpiredRefresh {
                return await performRemoteRefresh(
                    stored: stored,
                    evaluation: evaluation,
                    identity: identity,
                    bindingRequired: bindingRequired,
                    allowExpired: false
                )
            }
            await publish(.authorizationExpired, message: response.message ?? "The authorization has expired. Enter an access code.")
            return .authorizationExpired

        case "revoked", "code_revoked", "policy_changed", "not_found":
            try? await components.sessionManager.clear()
            let message = response.message ?? (response.status == "policy_changed"
                ? "The access policy changed and the authorization is no longer valid."
                : "The authorization was revoked.")
            await publish(.authorizationRevoked, message: message)
            return .authorizationRevoked

        case "device_revoked":
            await publish(.deviceRestricted, message: response.message ?? "This installation has been revoked.")
            return .deviceRestricted

        case "revalidation_required":
            try? await components.sessionManager.clear()
            await publish(.authorizationRequired, message: response.message ?? "Enter a new access code to continue.")
            return .authorizationRequired

        case "maintenance", "locked_down":
            let message = response.message ?? policy?.maintenanceMessage ?? "The application is in maintenance mode."
            await publish(.maintenance, message: message)
            return .maintenance

        case "version_restricted":
            await publish(
                .versionRestricted,
                message: response.message,
                requiredVersion: response.minimumAppVersion ?? policy?.minimumAppVersion,
                requiredBuild: response.minimumBuildNumber ?? policy?.minimumBuildNumber
            )
            return .versionRestricted

        default:
            await publish(.unavailable, message: "The provisioning service returned an unexpected session status.")
            return .unavailable
        }
    }

    private func handleRemoteFailure(
        _ error: Error,
        stored: APStoredAuthorization,
        evaluation: APPolicyEvaluation,
        identity: APDeviceIdentity,
        bindingRequired: Bool
    ) async -> APAccessState {
        guard let components else { return .configurationError }
        if isConnectivityFailure(error) {
            await components.diagnostics.record(
                .network,
                level: .warning,
                message: "Session verification failed because the service is unreachable."
            )
            return await offlineAccessDecision(
                stored: stored,
                evaluation: evaluation,
                identity: identity,
                bindingRequired: bindingRequired,
                message: nil
            )
        }
        await components.diagnostics.record(.network, level: .error, message: "Session verification failed: \(error)")
        await publish(.unavailable, message: "The provisioning service returned an error. Try again shortly.")
        return .unavailable
    }

    private func offlineAccessDecision(
        stored: APStoredAuthorization,
        evaluation: APPolicyEvaluation,
        identity: APDeviceIdentity,
        bindingRequired: Bool,
        message: String?
    ) async -> APAccessState {
        guard let components else { return .configurationError }
        let now = clock.now()
        guard evaluation.allowsOfflineAuthorization else {
            await publish(.offlineRestricted, message: "Offline authorization is disabled for this application.")
            return .offlineRestricted
        }
        do {
            let verified = try components.securityEngine.verifyAuthorization(
                token: stored.token,
                configuration: configuration,
                installationID: identity.installationID,
                now: now
            )
            let localState = APSessionValidator().validateLocal(
                claims: verified.claims,
                configuration: configuration,
                installationID: identity.installationID,
                requiresDeviceBinding: bindingRequired,
                now: now,
                policyGeneration: policy?.authorizationGeneration,
                offlineDeadline: Date.distantFuture
            )
            guard localState == .valid else {
                await publish(.offlineRestricted, message: "The stored authorization is not valid offline.")
                return .offlineRestricted
            }
            let lastVerified = stored.lastVerifiedAt ?? stored.storedAt
            let offlineDeadline = lastVerified.addingTimeInterval(evaluation.maximumOfflineDuration)
            guard now <= offlineDeadline, now < verified.claims.expiresAt else {
                await publish(.offlineRestricted, message: "The offline authorization window has ended. Connect to the provisioning service.")
                return .offlineRestricted
            }
            await publish(
                .authorized,
                message: message ?? "Offline authorization is active.",
                authorization: stored,
                isOffline: true
            )
            return .authorized
        } catch {
            await components.diagnostics.record(.signature, level: .error, message: "Offline authorization verification failed: \(error)")
            await publish(.offlineRestricted, message: "The stored authorization could not be verified offline.")
            return .offlineRestricted
        }
    }

    // MARK: - Helpers

    private func makeContext(identity: APDeviceIdentity, requestID: String? = nil) -> APContextPayload {
        APContextPayload(
            applicationID: configuration.applicationID,
            environment: configuration.environment,
            bundleIdentifier: configuration.bundleIdentifier,
            appVersion: configuration.appVersion,
            buildNumber: configuration.buildNumber,
            sdkVersion: configuration.sdkVersion,
            installationID: identity.installationID,
            accountID: configuration.accountIdentity,
            requestID: requestID
        )
    }

    private func isConnectivityFailure(_ error: Error) -> Bool {
        let apError = error.asAPError
        guard case .network(let network) = apError else { return false }
        switch network {
        case .offline, .timeout, .transport, .retryExhausted, .cancelled:
            return true
        case .http(let status, _, _):
            return status >= 500 || status == 429 || status == 408
        default:
            return false
        }
    }

    private func mapRedemptionFailure(_ error: Error, previousState: APAccessState) -> (APError, APAccessState) {
        let apError = error.asAPError
        let fallbackState: APAccessState = previousState.allowsAccess ? previousState : .authorizationRequired
        guard case .network(let network) = apError else {
            return (apError, fallbackState)
        }
        switch network {
        case .offline, .timeout, .transport:
            return (apError, previousState.allowsAccess ? previousState : .offlineRestricted)
        case .retryExhausted:
            return (apError, previousState.allowsAccess ? previousState : .unavailable)
        case .http(let status, let code, let message):
            let serverCode = code ?? "http_\(status)"
            if status >= 500 {
                return (apError, previousState.allowsAccess ? previousState : .unavailable)
            }
            let authorizationError: APAuthorizationError
            var nextState = fallbackState
            switch serverCode {
            case "invalid_code":
                authorizationError = .invalidCode
            case "code_expired":
                authorizationError = .codeExpired
            case "code_revoked":
                authorizationError = .codeRevoked
            case "code_disabled":
                authorizationError = .codeDisabled
            case "code_not_yet_active":
                authorizationError = .codeNotYetActive
            case "code_limit_reached":
                authorizationError = .codeLimitReached
            case "rate_limited":
                authorizationError = .rateLimited
            case "authorizations_disabled":
                authorizationError = .newAuthorizationsDisabled
            case "provisioning_disabled":
                authorizationError = .provisioningDisabled
            case "redemptions_disabled":
                authorizationError = .redemptionsDisabled
            case "account_restricted":
                authorizationError = .accountRestricted
            case "maintenance":
                authorizationError = .maintenance(message: message)
                nextState = .maintenance
            case "locked_down":
                authorizationError = .maintenance(message: message)
                nextState = .maintenance
            case "version_restricted":
                authorizationError = .versionRestricted(minimumVersion: nil, minimumBuild: nil)
                nextState = .versionRestricted
            case "application_not_found", "environment_not_configured":
                authorizationError = .serverRejected(code: serverCode, message: message)
                nextState = .configurationError
            default:
                if status == 429 {
                    authorizationError = .rateLimited
                } else {
                    authorizationError = .serverRejected(code: serverCode, message: message)
                }
            }
            return (.authorization(authorizationError), nextState)
        default:
            return (apError, previousState.allowsAccess ? previousState : .unavailable)
        }
    }
}

private extension Error {
    /// Preserves `APError` values and wraps network or unknown errors.
    var asAPError: APError {
        if let error = self as? APError { return error }
        if let error = self as? APNetworkError { return .network(error) }
        if let error = self as? APSecurityError { return .security(error) }
        if let error = self as? APPolicyError { return .policy(error) }
        if let error = self as? APAuthorizationError { return .authorization(error) }
        if let error = self as? APConfigurationError { return .configuration(error) }
        return .network(.transport(localizedDescription))
    }
}
