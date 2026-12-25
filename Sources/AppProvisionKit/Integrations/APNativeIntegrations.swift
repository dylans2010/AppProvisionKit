import Foundation
#if canImport(LocalAuthentication)
import LocalAuthentication
#endif
#if canImport(Network)
import Network
#endif
#if canImport(BackgroundTasks) && (os(iOS) || os(tvOS) || os(macOS) || os(visionOS))
import BackgroundTasks
#endif
#if canImport(Observation)
import Observation
#endif

/// Errors from optional local biometric authorization.
public enum APBiometricError: Error, Sendable, Equatable, CustomStringConvertible {
    case unavailable
    case cancelled
    case failed(String)

    public var description: String {
        switch self {
        case .unavailable: return "Biometric or passcode authentication is not available on this device."
        case .cancelled: return "Local authentication was cancelled."
        case .failed(let reason): return "Local authentication failed: \(reason)"
        }
    }
}

/// Optional local biometric authorization using LocalAuthentication.
///
/// This is a convenience for developer-requested local checks. It is never
/// triggered automatically by the SDK, and local biometric success is **not**
/// server-side authorization: protect valuable backend resources with server
/// authentication and verified AppProvisionKit authorization tokens.
public enum APBiometricAuthorizer {
    /// Policy for local authentication.
    public enum Policy: Sendable, Equatable {
        /// Biometrics with passcode fallback.
        case biometricsOrPasscode
        /// Biometrics only; no passcode fallback.
        case biometricsOnly
    }

    /// A short description of the biometric hardware, when available.
    public static var biometryDescription: String? {
        #if canImport(LocalAuthentication)
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else { return nil }
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        case .none: return nil
        @unknown default: return nil
        }
        #else
        return nil
        #endif
    }

    /// True when local biometric authentication can be evaluated.
    public static var isBiometricAuthenticationAvailable: Bool {
        #if canImport(LocalAuthentication)
        let context = LAContext()
        var error: NSError?
        return context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        #else
        return false
        #endif
    }

    /// True when biometrics or the device passcode can be evaluated.
    public static var isDeviceOwnerAuthenticationAvailable: Bool {
        #if canImport(LocalAuthentication)
        let context = LAContext()
        var error: NSError?
        return context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
        #else
        return false
        #endif
    }

    /// Requests local biometric (or passcode) authorization. Call this only in
    /// response to an explicit developer action. Throws `APBiometricError` when
    /// unavailable, cancelled, or failed.
    public static func authorize(reason: String, policy: Policy = .biometricsOrPasscode) async throws -> Bool {
        #if canImport(LocalAuthentication)
        let context = LAContext()
        // Reuse the context only for the duration of this single explicit request.
        context.localizedCancelTitle = "Cancel"
        let laPolicy: LAPolicy = policy == .biometricsOnly ? .deviceOwnerAuthenticationWithBiometrics : .deviceOwnerAuthentication
        var evaluationError: NSError?
        guard context.canEvaluatePolicy(laPolicy, error: &evaluationError) else {
            throw APBiometricError.unavailable
        }
        do {
            let success = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Bool, Error>) in
                context.evaluatePolicy(laPolicy, localizedReason: reason) { success, error in
                    if success {
                        continuation.resume(returning: true)
                    } else if let error {
                        continuation.resume(throwing: error)
                    } else {
                        continuation.resume(returning: false)
                    }
                }
            }
            return success
        } catch let error as APBiometricError {
            throw error
        } catch {
            let laError = error as NSError
            if laError.domain == LAError.errorDomain {
                switch LAError.Code(rawValue: laError.code) {
                case .userCancel, .appCancel, .systemCancel:
                    throw APBiometricError.cancelled
                case .biometryNotAvailable, .biometryNotEnrolled, .passcodeNotSet:
                    throw APBiometricError.unavailable
                default:
                    throw APBiometricError.failed("Local authentication did not succeed.")
                }
            }
            throw APBiometricError.failed("Local authentication did not succeed.")
        }
        #else
        _ = reason
        _ = policy
        throw APBiometricError.unavailable
        #endif
    }
}

/// A point-in-time snapshot of network connectivity.
///
/// Connectivity information is advisory only: network availability does not
/// guarantee backend availability. Always handle request failures and use the
/// SDK's offline authorization flow.
public struct APNetworkPathSnapshot: Sendable, Equatable, Codable {
    public let isKnown: Bool
    public let isConnected: Bool
    public let isExpensive: Bool
    public let isConstrained: Bool
    public let interfaceTypes: [String]

    public init(isKnown: Bool = false, isConnected: Bool = false, isExpensive: Bool = false, isConstrained: Bool = false, interfaceTypes: [String] = []) {
        self.isKnown = isKnown
        self.isConnected = isConnected
        self.isExpensive = isExpensive
        self.isConstrained = isConstrained
        self.interfaceTypes = interfaceTypes
    }

    /// The initial state before connectivity has been observed.
    public static let unknown = APNetworkPathSnapshot()
}

/// Observes connectivity using the native Network framework (`NWPathMonitor`).
///
/// The inspector is a passive observer. It never assumes that network
/// availability guarantees backend availability and never blocks requests.
public final class APNetworkInspector: @unchecked Sendable {
    private let lock = NSLock()
    private var snapshot = APNetworkPathSnapshot.unknown
    #if canImport(Network)
    private let monitor: NWPathMonitor
    #endif
    private var started = false

    public init() {
        #if canImport(Network)
        self.monitor = NWPathMonitor()
        #endif
    }

    deinit {
        #if canImport(Network)
        monitor.cancel()
        #endif
    }

    /// Starts monitoring. Safe to call more than once.
    public func start() {
        lock.lock()
        if started {
            lock.unlock()
            return
        }
        started = true
        lock.unlock()
        #if canImport(Network)
        monitor.pathUpdateHandler = { [weak self] path in
            var types: [String] = []
            if path.usesInterfaceType(.wifi) { types.append("wifi") }
            if path.usesInterfaceType(.cellular) { types.append("cellular") }
            if path.usesInterfaceType(.wiredEthernet) { types.append("wired") }
            if path.usesInterfaceType(.loopback) { types.append("loopback") }
            if path.usesInterfaceType(.other) { types.append("other") }
            let next = APNetworkPathSnapshot(
                isKnown: true,
                isConnected: path.status == .satisfied,
                isExpensive: path.isExpensive,
                isConstrained: path.isConstrained,
                interfaceTypes: types
            )
            self?.update(next)
        }
        monitor.start(queue: DispatchQueue(label: "com.appprovisionkit.network.inspector"))
        #endif
    }

    private func update(_ next: APNetworkPathSnapshot) {
        lock.lock()
        snapshot = next
        lock.unlock()
    }

    /// Stops monitoring and keeps the last observed snapshot.
    public func stop() {
        #if canImport(Network)
        monitor.cancel()
        #endif
    }

    /// The latest observed connectivity snapshot.
    public var current: APNetworkPathSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return snapshot
    }

    /// A diagnostic check describing connectivity. Connectivity is advisory only.
    public func check() -> APDiagnosticCheck {
        let value = current
        guard value.isKnown else {
            return APDiagnosticCheck(id: "network.connectivity", title: "Network connectivity", status: .unknown, detail: "Connectivity has not been observed. Call start() on APNetworkInspector. Network availability does not guarantee backend availability.", category: "network")
        }
        return APDiagnosticCheck(
            id: "network.connectivity",
            title: "Network connectivity",
            status: value.isConnected ? .pass : .warning,
            detail: value.isConnected ? "The system reports a satisfied network path (interfaces: \(value.interfaceTypes.joined(separator: ", "))). This does not guarantee the provisioning server is reachable." : "The system reports no satisfied network path. Offline authorization rules apply.",
            category: "network"
        )
    }
}

#if canImport(BackgroundTasks) && (os(iOS) || os(tvOS) || os(macOS) || os(visionOS))
/// Optional BackgroundTasks hooks for developer-managed background refresh.
///
/// The SDK never registers background task identifiers or modifies
/// entitlements automatically. Developers must add the identifier to the app's
/// Info.plist (`BGTaskSchedulerPermittedIdentifiers`), enable the appropriate
/// background capability, and register the identifier with
/// `BGTaskScheduler.shared.register` in their app delegate before launch
/// completes. The local console cannot run background work while it is offline.
public enum APBackgroundRefresh {
    /// Submits a `BGAppRefreshTaskRequest` for a developer-registered identifier.
    /// Call from your own `applicationDidEnterBackground` or background refresh handler.
    public static func schedule(identifier: String, earliestBeginDate: Date? = nil) throws {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = earliestBeginDate
        try BGTaskScheduler.shared.submit(request)
    }

    /// Runs an access refresh for a registered task, respecting the task's
    /// expiration handler. Marks the task completed when finished.
    @discardableResult
    public static func run(task: BGAppRefreshTask, manager: APProvisionManager) async -> Bool {
        let operation = Task { () -> Bool in
            let state = await manager.refreshAccess()
            return state.allowsAccess || state == .authorizationRequired || state == .maintenance || state == .authorizationExpired || state == .authorizationRevoked
        }
        task.expirationHandler = {
            operation.cancel()
        }
        let success = await operation.value
        task.setTaskCompleted(success: success && !operation.isCancelled)
        return success && !operation.isCancelled
    }
}
#endif

/// Headless bridge for developer-created App Intents.
///
/// AppProvisionKit does not register intents automatically and ships no intent
/// definitions. Developers call these methods from their own `AppIntent`
/// implementations to read state or redeem a code, then present the result.
public struct APAppIntentBridge: Sendable {
    /// The result of an intent-initiated operation.
    public struct Result: Codable, Sendable, Equatable {
        public let state: APAccessState
        public let accessGranted: Bool
        public let requiresAccessCode: Bool
        public let message: String?

        public init(state: APAccessState, accessGranted: Bool, requiresAccessCode: Bool, message: String?) {
            self.state = state
            self.accessGranted = accessGranted
            self.requiresAccessCode = requiresAccessCode
            self.message = message
        }
    }

    public init() {}

    /// Refreshes access and returns a safe, intent-friendly result.
    public func refresh(using manager: APProvisionManager) async -> Result {
        let state = await manager.refreshAccess()
        let summary = await manager.currentSummary
        return Result(state: state, accessGranted: state.allowsAccess, requiresAccessCode: state.requiresAccessCode, message: summary.message)
    }

    /// Redeems an access code on behalf of a developer-created intent. The code
    /// is never logged; failure messages are safe to display.
    public func redeem(code: String, using manager: APProvisionManager) async -> Result {
        do {
            let state = try await manager.redeemCode(code)
            let summary = await manager.currentSummary
            return Result(state: state, accessGranted: state.allowsAccess, requiresAccessCode: state.requiresAccessCode, message: summary.message)
        } catch {
            let state = await manager.currentAccessState
            let message = (error as? APError)?.userFacingMessage ?? "The access code could not be redeemed."
            return Result(state: state, accessGranted: state.allowsAccess, requiresAccessCode: state.requiresAccessCode, message: message)
        }
    }

    /// Returns whether a capability is granted by the verified snapshot.
    public func isCapabilityGranted(_ capability: APCapabilityID, using manager: APProvisionManager) async -> Bool {
        await manager.hasCapability(capability)
    }

    /// Returns the current update state for an intent that suggests an update.
    public func updateState(using manager: APProvisionManager) async -> APUpdateState {
        await manager.updates.currentState
    }
}

#if canImport(Observation)
/// An Observation-friendly mirror of the SDK's verified application state.
///
/// Developers remain responsible for their own UI. This class only publishes
/// observable state derived from verified snapshots and SDK events; it never
/// grants access on its own.
@MainActor
@Observable
public final class APObservableState {
    /// The latest access state.
    public private(set) var accessState: APAccessState = .uninitialized
    /// The latest safe access summary.
    public private(set) var summary: APAccessSummary = APAccessSummary(state: .uninitialized)
    /// The active capabilities from the verified snapshot.
    public private(set) var activeCapabilities: Set<APCapabilityID> = []
    /// The active (not dismissed) announcements.
    public private(set) var announcements: [APAnnouncement] = []
    /// The verified maintenance state.
    public private(set) var maintenance: APMaintenanceState = .inactive
    /// The verified update state.
    public private(set) var updateState: APUpdateState = .unknown
    /// The verified feature flag entries.
    public private(set) var featureFlags: [String: APFeatureFlagSnapshot] = [:]
    /// The verified remote configuration snapshot.
    public private(set) var configuration: APConfigurationSnapshot = APConfigurationSnapshot()
    /// The verified snapshot revision, when one was applied.
    public private(set) var snapshotRevision: APSnapshotRevision?

    private let manager: APProvisionManager
    private var observationTask: Task<Void, Never>?

    /// Creates an observable mirror and starts observing SDK events.
    public init(manager: APProvisionManager) {
        self.manager = manager
        observationTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.updateFromManager()
            let subscription = self.manager.events.subscribe()
            defer { subscription.cancel() }
            for await event in subscription {
                guard !Task.isCancelled else { break }
                switch event {
                case .accessStateChanged(let state):
                    self.accessState = state
                case .snapshotUpdated, .featureFlagsUpdated, .remoteConfigurationUpdated, .announcementsUpdated, .maintenanceChanged, .capabilitiesChanged, .authorizationRevoked, .authorizationExpired:
                    await self.updateFromManager()
                    let summary = await self.manager.currentSummary
                    self.summary = summary
                    self.accessState = summary.state
                default:
                    break
                }
            }
        }
    }

    /// Stops observing SDK events.
    public func stop() {
        observationTask?.cancel()
        observationTask = nil
    }

    /// Pulls the latest state from the manager's subsystems.
    public func updateFromManager() async {
        let summary = await manager.currentSummary
        self.summary = summary
        self.accessState = await manager.currentAccessState
        self.activeCapabilities = await manager.capabilities.activeCapabilities
        self.announcements = await manager.announcements.active
        self.maintenance = await manager.maintenance.state
        self.updateState = await manager.updates.currentState
        let assignments = await manager.features.allAssignments()
        var flags: [String: APFeatureFlagSnapshot] = [:]
        for assignment in assignments {
            let entry = await manager.features.evaluatedSnapshot(for: assignment.flagID)
            flags[assignment.flagID.rawValue] = APFeatureFlagSnapshot(
                value: assignment.value?.jsonValue ?? .null,
                type: entry?.type ?? "json",
                revision: assignment.revision ?? entry?.revision ?? 0,
                source: entry?.source ?? assignment.source.rawValue,
                reason: assignment.reason
            )
        }
        self.featureFlags = flags
        self.configuration = await manager.remoteConfiguration.current
        self.snapshotRevision = await manager.state.revision
    }
}
#endif
