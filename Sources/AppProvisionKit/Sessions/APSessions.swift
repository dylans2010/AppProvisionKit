import Foundation

/// The local validation state of an authorization session.
public enum APSessionState: String, Codable, Sendable, Equatable {
    case valid
    case missing
    case expired
    case notYetValid
    case revoked
    case bindingMismatch
    case policyGenerationMismatch
    case offlineExpired
    case offlineDisabled
}

/// A verified authorization session held locally.
public struct APSession: Sendable, Equatable {
    public let sessionID: String
    public let authorizationID: String
    public let token: APAuthorizationToken
    public let issuedAt: Date
    public let expiresAt: Date
    public let isOffline: Bool

    public init(token: APAuthorizationToken, isOffline: Bool = false) {
        self.sessionID = token.claims.sessionID
        self.authorizationID = token.claims.authorizationID
        self.token = token
        self.issuedAt = token.claims.issuedAt
        self.expiresAt = token.claims.expiresAt
        self.isOffline = isOffline
    }
}

/// Pure local validation of signed session claims.
public struct APSessionValidator: Sendable {
    public let clockSkewSeconds: TimeInterval

    public init(clockSkewSeconds: TimeInterval = 60) {
        self.clockSkewSeconds = clockSkewSeconds
    }

    /// Validates application/environment binding, installation binding, time window,
    /// policy generation, and the optional offline deadline.
    public func validateLocal(
        claims: APAuthorizationClaims,
        configuration: APConfiguration,
        installationID: String,
        requiresDeviceBinding: Bool,
        now: Date,
        policyGeneration: Int? = nil,
        offlineDeadline: Date? = nil
    ) -> APSessionState {
        guard claims.typ == "ap-authorization" else { return .bindingMismatch }
        guard claims.applicationID == configuration.applicationID,
              claims.environment == configuration.environment
        else {
            return .bindingMismatch
        }
        if claims.deviceBound || requiresDeviceBinding {
            guard let bound = claims.installationID, bound == installationID else {
                return .bindingMismatch
            }
        }
        if claims.issuedAt.timeIntervalSince(now) > clockSkewSeconds {
            return .notYetValid
        }
        if let policyGeneration, claims.authorizationGeneration != policyGeneration {
            return .policyGenerationMismatch
        }
        if let offlineDeadline {
            if now > offlineDeadline { return .offlineExpired }
        } else if claims.expiresAt <= now {
            return .expired
        }
        return .valid
    }
}

/// Coalesces concurrent session verification/refresh operations.
public actor APSessionRefreshManager {
    private var inFlight: Task<Result<APSessionStatusResponse, Error>, Never>?
    private var inFlightID: UUID?

    public init() {}

    /// Runs `operation` once while it is in flight and shares the result with concurrent callers.
    public func coalesce(
        _ operation: @escaping @Sendable () async -> Result<APSessionStatusResponse, Error>
    ) async -> Result<APSessionStatusResponse, Error> {
        if let inFlight {
            return await inFlight.value
        }
        let id = UUID()
        let task = Task { await operation() }
        inFlight = task
        inFlightID = id
        let result = await task.value
        if inFlightID == id {
            inFlight = nil
            inFlightID = nil
        }
        return result
    }
}

/// Manages secure session persistence and local validation.
public actor APSessionManager {
    private let persistence: APPersistenceManager
    private let validator: APSessionValidator
    private let clock: any APClock
    private let refreshManager = APSessionRefreshManager()

    public init(
        persistence: APPersistenceManager,
        validator: APSessionValidator = APSessionValidator(),
        clock: any APClock = APSystemClock()
    ) {
        self.persistence = persistence
        self.validator = validator
        self.clock = clock
    }

    /// Loads the stored authorization, if any.
    public func storedAuthorization() -> APStoredAuthorization? {
        do {
            return try persistence.authorization.load()
        } catch {
            return nil
        }
    }

    /// Stores a verified authorization token together with the current verification time.
    @discardableResult
    public func store(token: APAuthorizationToken, now: Date) throws -> APStoredAuthorization {
        let stored = APStoredAuthorization(
            token: token.rawValue,
            claims: token.claims,
            storedAt: now,
            lastVerifiedAt: now
        )
        do {
            try persistence.authorization.save(stored)
            try persistence.session.save(.init(sessionID: token.claims.sessionID, lastVerifiedAt: now))
        } catch let error as APError {
            throw error
        } catch {
            throw APError.security(.secureStorageFailure("Could not store authorization."))
        }
        return stored
    }

    /// Marks the stored authorization as verified at the supplied time.
    public func markVerified(at date: Date) throws {
        guard var stored = storedAuthorization() else { return }
        stored.lastVerifiedAt = date
        do {
            try persistence.authorization.save(stored)
            try persistence.session.save(.init(sessionID: stored.claims.sessionID, lastVerifiedAt: date))
        } catch {
            throw APError.security(.secureStorageFailure("Could not update verification time."))
        }
    }

    /// Clears stored authorization and session metadata.
    public func clear() throws {
        do {
            try persistence.clearAuthorization()
        } catch let error as APError {
            throw error
        } catch {
            throw APError.security(.secureStorageFailure("Could not clear authorization."))
        }
    }

    /// Validates the stored authorization locally.
    public func validateLocal(
        configuration: APConfiguration,
        installationID: String,
        requiresDeviceBinding: Bool,
        policyGeneration: Int?,
        offlineDeadline: Date?,
        now: Date
    ) -> (stored: APStoredAuthorization?, state: APSessionState) {
        guard let stored = storedAuthorization() else { return (nil, .missing) }
        let state = validator.validateLocal(
            claims: stored.claims,
            configuration: configuration,
            installationID: installationID,
            requiresDeviceBinding: requiresDeviceBinding,
            now: now,
            policyGeneration: policyGeneration,
            offlineDeadline: offlineDeadline
        )
        return (stored, state)
    }

    /// Coalesced remote session operation.
    public func coalescedRemoteSessionOperation(
        _ operation: @escaping @Sendable () async -> Result<APSessionStatusResponse, Error>
    ) async -> Result<APSessionStatusResponse, Error> {
        await refreshManager.coalesce(operation)
    }
}
