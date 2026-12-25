import Foundation

/// The revision identifier of a verified application snapshot.
public struct APSnapshotRevision: Codable, Sendable, Equatable, Hashable, CustomStringConvertible {
    public let value: String

    public init(_ value: String) { self.value = value }

    public var description: String { value }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        value = try container.decode(String.self)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(value)
    }
}

/// Errors produced while verifying or applying an application snapshot.
public enum APSnapshotError: Error, Sendable, Equatable, CustomStringConvertible {
    case malformed
    case unsupportedType
    case applicationMismatch
    case environmentMismatch
    case notYetValid
    case expired
    case revisionMismatch
    case staleSnapshot
    case supersededByRevocation

    public var description: String {
        switch self {
        case .malformed: return "The application snapshot is malformed."
        case .unsupportedType: return "The snapshot token type is not supported."
        case .applicationMismatch: return "The snapshot belongs to a different application."
        case .environmentMismatch: return "The snapshot belongs to a different environment."
        case .notYetValid: return "The snapshot is not yet valid."
        case .expired: return "The snapshot has expired."
        case .revisionMismatch: return "The snapshot revision does not match its signed token."
        case .staleSnapshot: return "A newer verified snapshot is already applied."
        case .supersededByRevocation: return "A newer verified revocation or security state supersedes this snapshot."
        }
    }

    public var userFacingMessage: String {
        switch self {
        case .supersededByRevocation, .staleSnapshot: return "The application state could not be updated with older information."
        default: return "The application state snapshot could not be verified."
        }
    }
}

public struct APSnapshotApplication: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let bundleIdentifier: String

    public init(id: String, name: String, bundleIdentifier: String) {
        self.id = id
        self.name = name
        self.bundleIdentifier = bundleIdentifier
    }
}

public struct APSnapshotPolicy: Codable, Sendable, Equatable {
    public let mode: String
    public let revision: Int
    public let authorizationGeneration: Int
    public let provisioningEnabled: Bool
    public let customMessage: String?
    public let maintenanceMessage: String?
    public let minimumAppVersion: String?
    public let minimumBuildNumber: String?

    public init(mode: String, revision: Int, authorizationGeneration: Int, provisioningEnabled: Bool, customMessage: String? = nil, maintenanceMessage: String? = nil, minimumAppVersion: String? = nil, minimumBuildNumber: String? = nil) {
        self.mode = mode
        self.revision = revision
        self.authorizationGeneration = authorizationGeneration
        self.provisioningEnabled = provisioningEnabled
        self.customMessage = customMessage
        self.maintenanceMessage = maintenanceMessage
        self.minimumAppVersion = minimumAppVersion
        self.minimumBuildNumber = minimumBuildNumber
    }
}

public struct APSnapshotAuthorization: Codable, Sendable, Equatable {
    public let authorizationID: String
    public let sessionID: String
    public let installationID: String?
    public let expiresAt: Date?
    public let deviceBound: Bool

    public init(authorizationID: String, sessionID: String, installationID: String?, expiresAt: Date?, deviceBound: Bool) {
        self.authorizationID = authorizationID
        self.sessionID = sessionID
        self.installationID = installationID
        self.expiresAt = expiresAt
        self.deviceBound = deviceBound
    }
}

public struct APSnapshotProfileRef: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let precedence: Int
    public let revision: Int

    public init(id: String, name: String, precedence: Int, revision: Int) {
        self.id = id
        self.name = name
        self.precedence = precedence
        self.revision = revision
    }
}

public struct APSnapshotGroupRef: Codable, Sendable, Equatable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// The public, unauthenticated section of an application snapshot. It never
/// contains private administrative records or authorization-dependent data.
public struct APSnapshotPublicState: Codable, Sendable, Equatable {
    public let application: APSnapshotApplication
    public let environment: String
    public let serverTime: Date
    public let policy: APSnapshotPolicy
    public let policyToken: String
    public let capabilitiesKnown: [String]
    public let maintenance: APMaintenanceState
    public let announcements: [APAnnouncement]
    public let release: APReleaseState
    public let update: APUpdateRequirement
    public let features: [String: APFeatureFlagSnapshot]
    public let configuration: APConfigurationSnapshot
    public let authorizationError: String?

    public init(application: APSnapshotApplication, environment: String, serverTime: Date, policy: APSnapshotPolicy, policyToken: String, capabilitiesKnown: [String], maintenance: APMaintenanceState, announcements: [APAnnouncement], release: APReleaseState, update: APUpdateRequirement, features: [String: APFeatureFlagSnapshot], configuration: APConfigurationSnapshot, authorizationError: String? = nil) {
        self.application = application
        self.environment = environment
        self.serverTime = serverTime
        self.policy = policy
        self.policyToken = policyToken
        self.capabilitiesKnown = capabilitiesKnown
        self.maintenance = maintenance
        self.announcements = announcements
        self.release = release
        self.update = update
        self.features = features
        self.configuration = configuration
        self.authorizationError = authorizationError
    }
}

/// The authorization-dependent section of a snapshot. It is present only when
/// the request carried a valid signed authorization token, and the whole
/// snapshot JWS is integrity-protected by the server signing key.
public struct APSnapshotAuthorizedState: Codable, Sendable, Equatable {
    public let authorization: APSnapshotAuthorization
    public let capabilities: [String: APCapabilityStatus]
    public let activeCapabilities: [String]
    public let profiles: [APSnapshotProfileRef]
    public let groups: [APSnapshotGroupRef]
    public let features: [String: APFeatureFlagSnapshot]
    public let configuration: APConfigurationSnapshot
    public let release: APReleaseState
    public let update: APUpdateRequirement
    public let maintenance: APMaintenanceState
    public let announcements: [APAnnouncement]

    public init(authorization: APSnapshotAuthorization, capabilities: [String: APCapabilityStatus], activeCapabilities: [String], profiles: [APSnapshotProfileRef], groups: [APSnapshotGroupRef], features: [String: APFeatureFlagSnapshot], configuration: APConfigurationSnapshot, release: APReleaseState, update: APUpdateRequirement, maintenance: APMaintenanceState, announcements: [APAnnouncement]) {
        self.authorization = authorization
        self.capabilities = capabilities
        self.activeCapabilities = activeCapabilities
        self.profiles = profiles
        self.groups = groups
        self.features = features
        self.configuration = configuration
        self.release = release
        self.update = update
        self.maintenance = maintenance
        self.announcements = announcements
    }
}

/// A consolidated, integrity-protected application state snapshot.
public struct APApplicationSnapshot: Codable, Sendable, Equatable {
    public let typ: String
    public let applicationID: String
    public let environment: APEnvironment
    public let issuedAt: Date
    public let expiresAt: Date
    public let snapshotRevision: String
    public let publicState: APSnapshotPublicState
    public let authorized: APSnapshotAuthorizedState?

    enum CodingKeys: String, CodingKey {
        case typ, applicationID, environment, issuedAt, expiresAt, snapshotRevision
        case publicState = "public"
        case authorized
    }

    public init(typ: String = "ap-snapshot", applicationID: String, environment: APEnvironment, issuedAt: Date, expiresAt: Date, snapshotRevision: String, publicState: APSnapshotPublicState, authorized: APSnapshotAuthorizedState? = nil) {
        self.typ = typ
        self.applicationID = applicationID
        self.environment = environment
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.snapshotRevision = snapshotRevision
        self.publicState = publicState
        self.authorized = authorized
    }

    /// The revision identifier wrapper.
    public var revision: APSnapshotRevision { APSnapshotRevision(snapshotRevision) }

    /// True when the snapshot contains verified authorization-dependent state.
    public var hasAuthorizedSection: Bool { authorized != nil }

    /// The active capability identifiers from the authorized section.
    public var activeCapabilities: Set<APCapabilityID> {
        Set((authorized?.activeCapabilities ?? []).map { APCapabilityID($0) })
    }
}

/// The HTTP envelope returned by `GET /api/v1/snapshot`.
public struct APSnapshotEnvelope: Codable, Sendable, Equatable {
    public let snapshotToken: String
    public let snapshotRevision: String
    public let issuedAt: Date
    public let expiresAt: Date
    public let snapshot: APApplicationSnapshot

    public init(snapshotToken: String, snapshotRevision: String, issuedAt: Date, expiresAt: Date, snapshot: APApplicationSnapshot) {
        self.snapshotToken = snapshotToken
        self.snapshotRevision = snapshotRevision
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.snapshot = snapshot
    }
}

/// Verifies signed application snapshots with the trusted signing keys.
///
/// The token must be an ES256 JWS with the payload type `ap-snapshot`, bound to
/// the configured application and environment, and inside its validity window.
public struct APSnapshotValidator: Sendable {
    private let verifier: APTokenVerifier
    private let clockSkewSeconds: TimeInterval

    public init(configuration: APConfiguration, clockSkewSeconds: TimeInterval = 60) throws {
        let securityConfiguration = APSecurityConfiguration(trustedKeys: configuration.trustedSigningKeys, clockSkewSeconds: clockSkewSeconds)
        self.verifier = try APTokenVerifier(configuration: securityConfiguration)
        self.clockSkewSeconds = clockSkewSeconds
    }

    /// Verifies a snapshot token and returns its signed payload.
    public func verify(snapshotToken: String, configuration: APConfiguration, now: Date) throws -> APApplicationSnapshot {
        let verified: (header: APTokenHeader, payload: APApplicationSnapshot)
        do {
            verified = try verifier.verifySignedPayload(snapshotToken, as: APApplicationSnapshot.self)
        } catch let error as APSecurityError {
            throw APError.security(error)
        } catch {
            throw APError.security(.tokenMalformed)
        }
        let snapshot = verified.payload
        do {
            guard snapshot.typ == "ap-snapshot" else { throw APSnapshotError.unsupportedType }
            guard snapshot.applicationID == configuration.applicationID else { throw APSnapshotError.applicationMismatch }
            guard snapshot.environment == configuration.environment else { throw APSnapshotError.environmentMismatch }
            guard !snapshot.snapshotRevision.isEmpty else { throw APSnapshotError.malformed }
            guard snapshot.publicState.environment == configuration.environment.rawValue else { throw APSnapshotError.environmentMismatch }
            guard snapshot.issuedAt.timeIntervalSince(now) <= clockSkewSeconds else { throw APSnapshotError.notYetValid }
            guard snapshot.expiresAt > now else { throw APSnapshotError.expired }
        } catch let error as APSnapshotError {
            throw APError.snapshot(error)
        }
        return snapshot
    }

    /// Verifies an HTTP envelope: the signed token is authoritative, and the
    /// unsigned envelope fields must agree with the verified payload.
    public func verify(envelope: APSnapshotEnvelope, configuration: APConfiguration, now: Date) throws -> APApplicationSnapshot {
        let verified = try verify(snapshotToken: envelope.snapshotToken, configuration: configuration, now: now)
        do {
            guard envelope.snapshotRevision == verified.snapshotRevision else { throw APSnapshotError.revisionMismatch }
            guard envelope.snapshot.applicationID == verified.applicationID,
                  envelope.snapshot.environment == verified.environment,
                  envelope.snapshot.snapshotRevision == verified.snapshotRevision
            else {
                throw APSnapshotError.malformed
            }
        } catch let error as APSnapshotError {
            throw APError.snapshot(error)
        }
        return verified
    }
}

/// Persisted form of the last verified snapshot. Kept in secure storage so a
/// modified app container cannot inject an unsigned snapshot.
public struct APStoredSnapshot: Codable, Sendable, Equatable {
    public let schemaVersion: Int
    public let snapshotToken: String?
    public let snapshot: APApplicationSnapshot
    public let verifiedAt: Date
    public let lastRevocationAt: Date?

    public init(snapshotToken: String?, snapshot: APApplicationSnapshot, verifiedAt: Date, lastRevocationAt: Date?) {
        self.schemaVersion = 1
        self.snapshotToken = snapshotToken
        self.snapshot = snapshot
        self.verifiedAt = verifiedAt
        self.lastRevocationAt = lastRevocationAt
    }
}

/// Atomically publishes verified application snapshots locally.
///
/// The manager enforces a monotonic guard: an older snapshot can never replace
/// a newer verified snapshot, and a snapshot older than a verified revocation
/// or security state is rejected. Consumers observe one consistent snapshot
/// value, never a partially updated mix of subsystem states.
public actor APApplicationStateManager {
    private let store: any APSecureStore
    private let clock: any APClock
    private let snapshotKey = "snapshot"
    private var current: APStoredSnapshot?
    private var didLoadCache = false

    public init(store: any APSecureStore, clock: any APClock = APSystemClock()) {
        self.store = store
        self.clock = clock
    }

    /// The current verified snapshot, when one has been applied.
    public var currentSnapshot: APApplicationSnapshot? { current?.snapshot }

    /// The current snapshot revision, when one has been applied.
    public var revision: APSnapshotRevision? { current.map { APSnapshotRevision($0.snapshot.snapshotRevision) } }

    /// The time of the last verified revocation or security state, when any.
    public var lastRevocationAt: Date? { current?.lastRevocationAt }

    /// Loads the cached verified snapshot once. Returns nil when no valid cache exists.
    @discardableResult
    public func loadCachedSnapshot() -> APApplicationSnapshot? {
        if didLoadCache { return current?.snapshot }
        didLoadCache = true
        if current != nil { return current?.snapshot }
        guard let data = try? store.data(forKey: snapshotKey), let stored = try? APJSON.decoder.decode(APStoredSnapshot.self, from: data) else {
            return nil
        }
        guard stored.snapshot.typ == "ap-snapshot", !stored.snapshot.applicationID.isEmpty, !stored.snapshot.snapshotRevision.isEmpty else { return nil }
        current = stored
        return stored.snapshot
    }

    /// True when a snapshot carries a verified revocation or emergency signal.
    public static func indicatesRevocation(_ snapshot: APApplicationSnapshot) -> Bool {
        let errors: Set<String> = ["revoked", "policy_changed", "device_revoked", "invalid_token", "expired"]
        if snapshot.authorized == nil, let authorizationError = snapshot.publicState.authorizationError, errors.contains(authorizationError) {
            return true
        }
        if snapshot.publicState.maintenance.emergency?.revokeAuthorizations == true {
            return true
        }
        return false
    }

    /// Applies a verified snapshot. Throws when the snapshot is stale or
    /// superseded by a newer verified revocation/security state.
    @discardableResult
    public func apply(_ snapshot: APApplicationSnapshot, snapshotToken: String? = nil, verifiedAt: Date? = nil) throws -> APApplicationSnapshot {
        let now = verifiedAt ?? clock.now()
        if let existing = current?.snapshot {
            if snapshot.issuedAt < existing.issuedAt {
                throw APError.snapshot(.staleSnapshot)
            }
            if snapshot.issuedAt == existing.issuedAt, snapshot.snapshotRevision != existing.snapshotRevision, snapshot.authorized == nil, existing.authorized != nil {
                throw APError.snapshot(.staleSnapshot)
            }
        }
        var revocationAt = current?.lastRevocationAt
        if let revocationAt, snapshot.issuedAt < revocationAt {
            throw APError.snapshot(.supersededByRevocation)
        }
        if Self.indicatesRevocation(snapshot) {
            revocationAt = max(revocationAt ?? .distantPast, snapshot.issuedAt)
        }
        let stored = APStoredSnapshot(snapshotToken: snapshotToken, snapshot: snapshot, verifiedAt: now, lastRevocationAt: revocationAt)
        current = stored
        didLoadCache = true
        if let data = try? APJSON.encoder.encode(stored) {
            try? store.set(data, forKey: snapshotKey)
        }
        return snapshot
    }

    /// Verifies an envelope with `validator`, then applies it atomically under the monotonic guard.
    @discardableResult
    public func applyVerified(envelope: APSnapshotEnvelope, validator: APSnapshotValidator, configuration: APConfiguration, now: Date? = nil) throws -> APApplicationSnapshot {
        let timestamp = now ?? clock.now()
        let snapshot = try validator.verify(envelope: envelope, configuration: configuration, now: timestamp)
        return try apply(snapshot, snapshotToken: envelope.snapshotToken, verifiedAt: timestamp)
    }

    /// Removes the cached snapshot from memory and secure storage.
    public func clear() {
        current = nil
        didLoadCache = true
        try? store.remove(forKey: snapshotKey)
    }
}
