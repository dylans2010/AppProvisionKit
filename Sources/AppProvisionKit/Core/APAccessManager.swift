import Foundation
import Observation

/// The public identity of the AppProvisionKit package.
public enum AppProvisionKit {
    /// The SDK version.
    public static let version = APCapabilities.sdkVersion
    /// The token format implemented by the SDK.
    public static let tokenFormat = APCapabilities.tokenFormat
    /// The policy schema version understood by the SDK.
    public static let policySchemaVersion = APCapabilities.policySchemaVersion
}

/// An optional Observation-compatible model for developers who want SwiftUI or
/// other Observation-aware code to track access state without writing their own
/// observation layer.
///
/// The core SDK does not depend on SwiftUI. Developers remain responsible for
/// their own interface and for gating their content on `accessState.allowsAccess`.
@MainActor
@Observable
public final class APAccessManager {
    /// The latest access state.
    public private(set) var accessState: APAccessState
    /// The latest safe summary, including policy mode and expiry metadata.
    public private(set) var summary: APAccessSummary
    /// The latest verified policy, when available.
    public private(set) var policy: APAccessPolicy?
    /// True when the policy requires an access code.
    public var requiresAccessCode: Bool { accessState.requiresAccessCode }
    /// True when the application should be allowed to continue.
    public var allowsAccess: Bool { accessState.allowsAccess }

    private let provisionManager: APProvisionManager
    private var observationTask: Task<Void, Never>?

    /// Creates an observer that mirrors the manager's published summaries.
    public init(provisionManager: APProvisionManager) {
        self.provisionManager = provisionManager
        self.accessState = .uninitialized
        self.summary = APAccessSummary(state: .uninitialized)
        startObserving()
    }

    private func startObserving() {
        observationTask?.cancel()
        observationTask = Task { @MainActor [weak self] in
            guard let self else { return }
            let initialSummary = await self.provisionManager.currentSummary
            let initialPolicy = await self.provisionManager.currentPolicy
            self.apply(summary: initialSummary, policy: initialPolicy)
            let stream = await self.provisionManager.summaries()
            for await newSummary in stream {
                guard !Task.isCancelled else { break }
                let newPolicy = await self.provisionManager.currentPolicy
                self.apply(summary: newSummary, policy: newPolicy)
            }
        }
    }

    private func apply(summary: APAccessSummary, policy: APAccessPolicy?) {
        self.summary = summary
        self.accessState = summary.state
        self.policy = policy
    }

    /// Stops observing the manager. Call this when the observer is no longer needed.
    public func stopObserving() {
        observationTask?.cancel()
        observationTask = nil
    }
}
