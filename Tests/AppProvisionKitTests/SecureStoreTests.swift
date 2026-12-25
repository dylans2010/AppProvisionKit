import XCTest
@testable import AppProvisionKit

final class SecureStoreTests: XCTestCase {
    func testInMemoryStoreIsolatesKeys() throws {
        let store = InMemorySecureStore()
        try store.set(Data("a".utf8), forKey: "one")
        try store.set(Data("b".utf8), forKey: "two")
        XCTAssertEqual(try store.data(forKey: "one"), Data("a".utf8))
        XCTAssertEqual(try store.data(forKey: "two"), Data("b".utf8))
        try store.remove(forKey: "one")
        XCTAssertNil(try store.data(forKey: "one"))
        XCTAssertEqual(try store.data(forKey: "two"), Data("b".utf8))
    }

    func testDeviceIdentityIsCreatedOnceAndPersisted() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let store = InMemorySecureStore()
        let persistence = APPersistenceManager(secureStore: store, namespace: "test")
        let manager1 = APDeviceManager(store: persistence.device, clock: clock)
        let first = try await manager1.ensureIdentity()
        XCTAssertTrue(first.installationID.hasPrefix("ap_inst_"))
        XCTAssertEqual(first.installationID.count, "ap_inst_".count + 32)
        XCTAssertFalse(first.installationID.contains("-"))
        let manager2 = APDeviceManager(store: persistence.device, clock: clock)
        let second = try await manager2.ensureIdentity()
        XCTAssertEqual(first, second)
    }

    func testAuthorizationStoreRoundTripAndClear() throws {
        let store = InMemorySecureStore()
        let authStore = APAuthorizationStore(store: store)
        XCTAssertNil(try authStore.load())
        let claims = APAuthorizationClaims(
            applicationID: "ap_app_test",
            environment: .production,
            authorizationID: "ap_aut_1",
            sessionID: "ap_ses_1",
            installationID: "ap_inst_1",
            deviceBound: true,
            issuedAt: APFixtures.baseDate,
            expiresAt: APFixtures.baseDate.addingTimeInterval(600),
            policyRevision: 2,
            authorizationGeneration: 3
        )
        let stored = APStoredAuthorization(token: "token", claims: claims, storedAt: APFixtures.baseDate, lastVerifiedAt: APFixtures.baseDate)
        try authStore.save(stored)
        let loaded = try XCTUnwrap(try authStore.load())
        XCTAssertEqual(loaded.claims, claims)
        XCTAssertEqual(loaded.token, "token")
        try authStore.clear()
        XCTAssertNil(try authStore.load())
    }

    func testCorruptStoredAuthorizationIsIgnored() throws {
        let store = InMemorySecureStore()
        try store.set(Data("not-json".utf8), forKey: "authorization")
        let authStore = APAuthorizationStore(store: store)
        XCTAssertNil(try authStore.load())
    }

    func testPolicyStoreRoundTrip() throws {
        let store = InMemorySecureStore()
        let policyStore = APPolicyStore(store: store)
        let policy = APFixtures.policy()
        let stored = APStoredPolicy(
            token: "policy-token",
            policy: policy,
            issuedAt: APFixtures.baseDate,
            expiresAt: APFixtures.baseDate.addingTimeInterval(86_400),
            receivedAt: APFixtures.baseDate,
            keyID: "k1"
        )
        try policyStore.save(stored)
        let loaded = try XCTUnwrap(try policyStore.load())
        XCTAssertEqual(loaded.policy, policy)
        XCTAssertEqual(loaded.token, "policy-token")
        try policyStore.clear()
        XCTAssertNil(try policyStore.load())
    }

    func testSessionManagerStoresMarksVerifiedAndClears() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let store = InMemorySecureStore()
        let persistence = APPersistenceManager(secureStore: store, namespace: "test")
        let sessionManager = APSessionManager(persistence: persistence, clock: clock)
        let factory = TestTokenFactory()
        let raw = try factory.authorizationToken(
            installationID: "ap_inst_1",
            issuedAt: clock.now(),
            expiresAt: clock.now().addingTimeInterval(600)
        )
        let claims = try APJSON.decoder.decode(APAuthorizationClaims.self, from: APBase64URL.decode(String(raw.split(separator: ".")[1]))!)
        let token = APAuthorizationToken(rawValue: raw, claims: claims, keyID: "k1")
        let stored = try await sessionManager.store(token: token, now: clock.now())
        XCTAssertEqual(stored.lastVerifiedAt, clock.now())
        clock.advance(100)
        try await sessionManager.markVerified(at: clock.now())
        let reloaded = await sessionManager.storedAuthorization()
        XCTAssertEqual(reloaded?.lastVerifiedAt, clock.now())
        try await sessionManager.clear()
        let cleared = await sessionManager.storedAuthorization()
        XCTAssertNil(cleared)
    }

    func testFailingSecureStoreSurfacesSecureStorageError() async {
        struct FailingStore: APSecureStore {
            func data(forKey key: String) throws -> Data? { throw APError.security(.keychainFailure(status: -1, operation: "read")) }
            func set(_ data: Data, forKey key: String) throws { throw APError.security(.keychainFailure(status: -1, operation: "write")) }
            func remove(forKey key: String) throws { throw APError.security(.keychainFailure(status: -1, operation: "delete")) }
        }
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let persistence = APPersistenceManager(secureStore: FailingStore(), namespace: "test")
        let deviceManager = APDeviceManager(store: persistence.device, clock: clock)
        do {
            _ = try await deviceManager.ensureIdentity()
            XCTFail("Expected secure storage failure")
        } catch let error as APError {
            guard case .security(.secureStorageFailure) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        let config = APFixtures.configuration(factory: factory)
        let server = try? FakeProvisionServer(factory: factory, clock: clock, policy: APFixtures.policy())
        let transport = server?.transport() ?? MockTransport { _ in throw APNetworkError.offline }
        let manager = APProvisionManager(configuration: config, transport: transport, secureStore: FailingStore(), clock: clock, sleeper: nil)
        let state = await manager.initialize()
        XCTAssertEqual(state, .configurationError)
    }

    func testKeychainManagerRejectsNothingOnReadOfMissingItem() throws {
        let manager = APKeychainManager(service: "com.appprovisionkit.tests.\(UUID().uuidString)")
        // A unique service has no items; read must return nil without requiring entitlements.
        let data = try? manager.data(forKey: "missing")
        XCTAssertNil(data)
    }

    func testCodeValidatorRules() {
        let validator = APCodeValidator(minimumLength: 4, maximumLength: 32)
        XCTAssertTrue(validator.validate("ABCD-1234").isValid)
        XCTAssertEqual(validator.validate("  ABCD-1234  ").normalized, "ABCD-1234")
        XCTAssertFalse(validator.validate("").isValid)
        XCTAssertFalse(validator.validate("ABC").isValid)
        XCTAssertFalse(validator.validate(String(repeating: "A", count: 33)).isValid)
        XCTAssertFalse(validator.validate("ABCD 1234").isValid)
        XCTAssertFalse(validator.validate("ABCD\n1234").isValid)
        XCTAssertFalse(validator.validate("ABCD-1234-é").isValid)
        XCTAssertTrue(validator.validate("custom_code.123!$").isValid)
    }
}
