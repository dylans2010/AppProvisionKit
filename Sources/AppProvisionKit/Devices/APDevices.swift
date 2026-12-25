import Foundation

/// A privacy-conscious, application-scoped installation identity.
///
/// The identifier is a random value stored in the Keychain. It is not derived
/// from hardware identifiers and may change after secure storage removal,
/// device migration, or a reinstall.
public struct APDeviceIdentity: Codable, Sendable, Equatable {
    public let installationID: String
    public let platform: String
    public let osVersion: String
    public let createdAt: Date

    public init(installationID: String, platform: String, osVersion: String, createdAt: Date) {
        self.installationID = installationID
        self.platform = platform
        self.osVersion = osVersion
        self.createdAt = createdAt
    }
}

/// The result of registering installation metadata with the server.
public struct APDeviceRegistration: Codable, Sendable, Equatable {
    public let deviceID: String
    public let authorized: Bool
    public let revoked: Bool
    public let authorizedAt: Date?
    public let lastVerifiedAt: Date?

    public init(deviceID: String, authorized: Bool, revoked: Bool, authorizedAt: Date?, lastVerifiedAt: Date?) {
        self.deviceID = deviceID
        self.authorized = authorized
        self.revoked = revoked
        self.authorizedAt = authorizedAt
        self.lastVerifiedAt = lastVerifiedAt
    }
}

/// Describes whether installation authorization is allowed.
public enum APDeviceRevocationStatus: String, Codable, Sendable, Equatable {
    case active
    case revoked
    case unknown
}

/// Authorization facts for an installation.
public struct APDeviceAuthorization: Codable, Sendable, Equatable {
    public let installationID: String
    public let authorized: Bool
    public let deviceBound: Bool
    public let authorizedAt: Date?
    public let lastVerifiedAt: Date?

    public init(installationID: String, authorized: Bool, deviceBound: Bool, authorizedAt: Date?, lastVerifiedAt: Date?) {
        self.installationID = installationID
        self.authorized = authorized
        self.deviceBound = deviceBound
        self.authorizedAt = authorizedAt
        self.lastVerifiedAt = lastVerifiedAt
    }
}

/// Manages the installation identity and installation metadata registration.
public actor APDeviceManager {
    private let store: APDeviceStore
    private let clock: any APClock
    private var identity: APDeviceIdentity?

    public init(store: APDeviceStore, clock: any APClock = APSystemClock()) {
        self.store = store
        self.clock = clock
    }

    /// Loads the stored installation identity, or creates and stores a random one.
    public func ensureIdentity() throws -> APDeviceIdentity {
        if let identity { return identity }
        if let stored = try? store.load() {
            identity = stored
            return stored
        }
        let created = APDeviceIdentity(
            installationID: APDeviceManager.generateInstallationID(),
            platform: APDeviceManager.platformName(),
            osVersion: APDeviceManager.osVersionString(),
            createdAt: clock.now()
        )
        do {
            try store.save(created)
        } catch {
            throw APError.security(.secureStorageFailure("Could not store installation identity."))
        }
        identity = created
        return created
    }

    /// Clears the cached identity (the secure store value is kept unless removed separately).
    public func resetCache() { identity = nil }

    /// Creates a random installation identifier.
    public static func generateInstallationID() -> String {
        "ap_inst_" + APSecureRandom.uuidString().replacingOccurrences(of: "-", with: "").lowercased()
    }

    /// The current platform name.
    public static func platformName() -> String {
        #if os(iOS)
        return "iOS"
        #elseif os(macOS)
        return "macOS"
        #elseif os(tvOS)
        return "tvOS"
        #elseif os(watchOS)
        return "watchOS"
        #elseif os(visionOS)
        return "visionOS"
        #else
        return "unknown"
        #endif
    }

    /// The current OS version string without hardware identifiers.
    public static func osVersionString() -> String {
        let version = ProcessInfo.processInfo.operatingSystemVersion
        if version.patchVersion > 0 {
            return "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"
        }
        return "\(version.majorVersion).\(version.minorVersion)"
    }

    /// Registers or updates installation metadata on the server.
    public func register(
        apiClient: APAPIClient,
        context: APContextPayload,
        identity: APDeviceIdentity
    ) async throws -> APDeviceRegistration {
        let payload = APDeviceRegisterPayload(
            context: context,
            platform: identity.platform,
            osVersion: identity.osVersion
        )
        do {
            let response = try await apiClient.registerDevice(request: payload)
            return APDeviceRegistration(
                deviceID: response.deviceId,
                authorized: response.authorized,
                revoked: response.revoked,
                authorizedAt: response.authorizedAt,
                lastVerifiedAt: response.lastVerifiedAt
            )
        } catch let error as APNetworkError {
            throw APError.network(error)
        }
    }
}
