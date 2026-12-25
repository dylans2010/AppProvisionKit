import Foundation

/// Coalesces concurrent policy refreshes so only one network request runs at a time.
public actor APPolicyRefreshManager {
    private var inFlight: Task<APSignedPolicy, Error>?

    public init() {}

    /// Runs `operation` once while in flight and shares the verified policy with concurrent callers.
    public func load(_ operation: @escaping @Sendable () async throws -> APSignedPolicy) async throws -> APSignedPolicy {
        if let inFlight {
            return try await inFlight.value
        }
        let task = Task { try await operation() }
        inFlight = task
        do {
            let result = try await task.value
            if inFlight == task { inFlight = nil }
            return result
        } catch {
            if inFlight == task { inFlight = nil }
            throw error
        }
    }
}

/// Retrieves, verifies, caches, and exposes the signed remote access policy.
public actor APPolicyManager {
    private let configuration: APConfiguration
    private let securityEngine: APSecurityEngine
    private let policyStore: APPolicyStore
    private let clock: any APClock
    private let diagnostics: APDiagnosticsManager
    private let refreshManager = APPolicyRefreshManager()
    private var cached: APStoredPolicy?

    public init(
        configuration: APConfiguration,
        securityEngine: APSecurityEngine,
        policyStore: APPolicyStore,
        clock: any APClock = APSystemClock(),
        diagnostics: APDiagnosticsManager
    ) {
        self.configuration = configuration
        self.securityEngine = securityEngine
        self.policyStore = policyStore
        self.clock = clock
        self.diagnostics = diagnostics
    }

    /// Loads the cached policy from secure storage.
    public func cachedStoredPolicy() -> APStoredPolicy? {
        if let cached { return cached }
        if let loaded = try? policyStore.load() {
            cached = loaded
            return loaded
        }
        return nil
    }

    /// Returns the cached policy when its signature is valid and the token is not expired.
    public func usableCachedPolicy(now: Date? = nil) -> APSignedPolicy? {
        let date = now ?? clock.now()
        guard let stored = cachedStoredPolicy() else { return nil }
        do {
            return try securityEngine.verifyPolicy(
                token: stored.token,
                configuration: configuration,
                now: date
            )
        } catch {
            return nil
        }
    }

    /// Fetches a policy token remotely, verifies its signature, validates it, and caches it.
    public func refreshPolicy(
        using operation: @escaping @Sendable () async throws -> String
    ) async throws -> APSignedPolicy {
        let signed: APSignedPolicy
        do {
            signed = try await refreshManager.load { [self] in
                let token = try await operation()
                return try await self.verifyAndStore(token: token)
            }
        } catch {
            throw error
        }
        await diagnostics.notePolicyFetch()
        await diagnostics.record(
            .policy,
            level: .information,
            message: "Policy loaded: mode=\(signed.policy.mode.rawValue) revision=\(signed.policy.revision) generation=\(signed.policy.authorizationGeneration)",
            metadata: ["keyID": signed.keyID]
        )
        return signed
    }

    /// Verifies and caches a policy token received from another response (redeem/verify).
    @discardableResult
    public func acceptPolicyToken(_ token: String, allowExpired: Bool = false) async throws -> APSignedPolicy {
        let signed = try await verifyAndStore(token: token, allowExpired: allowExpired)
        return signed
    }

    /// Verifies a policy token and saves it in secure storage.
    private func verifyAndStore(token: String, allowExpired: Bool = false) async throws -> APSignedPolicy {
        let now = clock.now()
        let signed: APSignedPolicy
        do {
            signed = try securityEngine.verifyPolicy(
                token: token,
                configuration: configuration,
                now: now,
                allowExpired: allowExpired
            )
        } catch let error as APError {
            await diagnostics.record(.signature, level: .error, message: "Policy token verification failed: \(error)")
            throw error
        }
        let stored = APStoredPolicy(
            token: token,
            policy: signed.policy,
            issuedAt: signed.issuedAt,
            expiresAt: signed.expiresAt,
            receivedAt: now,
            keyID: signed.keyID
        )
        do {
            try policyStore.save(stored)
            cached = stored
        } catch {
            throw APError.security(.secureStorageFailure("Could not cache policy."))
        }
        return signed
    }

    /// Removes the cached policy from secure storage.
    public func clearCache() throws {
        cached = nil
        do {
            try policyStore.clear()
        } catch let error as APError {
            throw error
        } catch {
            throw APError.security(.secureStorageFailure("Could not clear policy cache."))
        }
    }
}
