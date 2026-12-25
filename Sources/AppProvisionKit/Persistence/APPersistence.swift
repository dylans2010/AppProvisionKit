import Foundation
import Security

/// Abstraction over secure storage. The production implementation is `APKeychainManager`.
public protocol APSecureStore: Sendable {
    func data(forKey key: String) throws -> Data?
    func set(_ data: Data, forKey key: String) throws
    func remove(forKey key: String) throws
}

/// Keychain Services implementation of `APSecureStore`.
///
/// Items use `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` and are not
/// synchronised to iCloud and not shared between applications by default.
public final class APKeychainManager: APSecureStore, @unchecked Sendable {
    private let service: String
    private let lock = NSLock()

    public init(service: String) {
        self.service = service
    }

    private func baseQuery(for key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key
        ]
    }

    public func data(forKey key: String) throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        var query = baseQuery(for: key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            return result as? Data
        case errSecItemNotFound:
            return nil
        default:
            throw APError.security(.keychainFailure(status: status, operation: "read"))
        }
    }

    public func set(_ data: Data, forKey key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        let query = baseQuery(for: key)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess { return }
        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw APError.security(.keychainFailure(status: addStatus, operation: "write"))
            }
            return
        }
        throw APError.security(.keychainFailure(status: updateStatus, operation: "update"))
    }

    public func remove(forKey key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        let status = SecItemDelete(baseQuery(for: key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw APError.security(.keychainFailure(status: status, operation: "delete"))
        }
    }
}

/// Stored authorization material. Tokens are kept only in secure storage.
public struct APStoredAuthorization: Codable, Sendable, Equatable {
    public let token: String
    public let claims: APAuthorizationClaims
    public let storedAt: Date
    public var lastVerifiedAt: Date?

    public init(token: String, claims: APAuthorizationClaims, storedAt: Date, lastVerifiedAt: Date? = nil) {
        self.token = token
        self.claims = claims
        self.storedAt = storedAt
        self.lastVerifiedAt = lastVerifiedAt
    }
}

/// Cached signed policy. Kept in secure storage so a modified app container
/// cannot trivially inject a policy without a valid signature.
public struct APStoredPolicy: Codable, Sendable, Equatable {
    public let token: String
    public let policy: APAccessPolicy
    public let issuedAt: Date
    public let expiresAt: Date
    public let receivedAt: Date
    public let keyID: String

    public init(token: String, policy: APAccessPolicy, issuedAt: Date, expiresAt: Date, receivedAt: Date, keyID: String) {
        self.token = token
        self.policy = policy
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.receivedAt = receivedAt
        self.keyID = keyID
    }
}

/// Stores and loads authorization data.
public struct APAuthorizationStore: Sendable {
    private let store: any APSecureStore
    private let key = "authorization"
    private let encoder = APJSON.encoder
    private let decoder = APJSON.decoder

    public init(store: any APSecureStore) { self.store = store }

    public func load() throws -> APStoredAuthorization? {
        guard let data = try store.data(forKey: key) else { return nil }
        do { return try decoder.decode(APStoredAuthorization.self, from: data) } catch { return nil }
    }

    public func save(_ authorization: APStoredAuthorization) throws {
        try store.set(try encoder.encode(authorization), forKey: key)
    }

    public func clear() throws {
        try store.remove(forKey: key)
    }
}

/// Stores and loads the cached signed policy.
public struct APPolicyStore: Sendable {
    private let store: any APSecureStore
    private let key = "policy"
    private let encoder = APJSON.encoder
    private let decoder = APJSON.decoder

    public init(store: any APSecureStore) { self.store = store }

    public func load() throws -> APStoredPolicy? {
        guard let data = try store.data(forKey: key) else { return nil }
        do { return try decoder.decode(APStoredPolicy.self, from: data) } catch { return nil }
    }

    public func save(_ policy: APStoredPolicy) throws {
        try store.set(try encoder.encode(policy), forKey: key)
    }

    public func clear() throws {
        try store.remove(forKey: key)
    }
}

/// Stores session-level metadata such as the last successful verification time.
public struct APSessionStore: Sendable {
    private let store: any APSecureStore
    private let key = "session"

    public struct Metadata: Codable, Sendable, Equatable {
        public var sessionID: String
        public var lastVerifiedAt: Date
        public var lastRefreshAt: Date?

        public init(sessionID: String, lastVerifiedAt: Date, lastRefreshAt: Date? = nil) {
            self.sessionID = sessionID
            self.lastVerifiedAt = lastVerifiedAt
            self.lastRefreshAt = lastRefreshAt
        }
    }

    public init(store: any APSecureStore) { self.store = store }

    public func load() throws -> Metadata? {
        guard let data = try store.data(forKey: key) else { return nil }
        return try? APJSON.decoder.decode(Metadata.self, from: data)
    }

    public func save(_ metadata: Metadata) throws {
        try store.set(try APJSON.encoder.encode(metadata), forKey: key)
    }

    public func clear() throws {
        try store.remove(forKey: key)
    }
}

/// Stores the installation identifier and basic local device facts.
public struct APDeviceStore: Sendable {
    private let store: any APSecureStore
    private let key = "installation"

    public init(store: any APSecureStore) { self.store = store }

    public func load() throws -> APDeviceIdentity? {
        guard let data = try store.data(forKey: key) else { return nil }
        return try? APJSON.decoder.decode(APDeviceIdentity.self, from: data)
    }

    public func save(_ identity: APDeviceIdentity) throws {
        try store.set(try APJSON.encoder.encode(identity), forKey: key)
    }

    public func clear() throws {
        try store.remove(forKey: key)
    }
}

/// Coordinates secure stores for authorization, policy, session, and device data.
public struct APPersistenceManager: Sendable {
    public let keychain: any APSecureStore
    public let authorization: APAuthorizationStore
    public let policy: APPolicyStore
    public let session: APSessionStore
    public let device: APDeviceStore
    public let namespace: String

    public init(secureStore: any APSecureStore, namespace: String) {
        self.keychain = secureStore
        self.namespace = namespace
        self.authorization = APAuthorizationStore(store: secureStore)
        self.policy = APPolicyStore(store: secureStore)
        self.session = APSessionStore(store: secureStore)
        self.device = APDeviceStore(store: secureStore)
    }

    /// Removes authorization and session metadata but keeps the installation identifier.
    public func clearAuthorization() throws {
        try authorization.clear()
        try session.clear()
    }
}
