import XCTest
@testable import AppProvisionKit

final class OfflineTests: XCTestCase {
    private func installIdentityAndAuthorization(
        factory: TestTokenFactory,
        clock: TestClock,
        store: InMemorySecureStore,
        policy: APAccessPolicy,
        expiresIn: TimeInterval,
        lastVerifiedAt: Date
    ) throws {
        let identity = APDeviceIdentity(
            installationID: "ap_inst_offline_test",
            platform: "test",
            osVersion: "1.0",
            createdAt: clock.now()
        )
        try APDeviceStore(store: store).save(identity)
        let token = try factory.authorizationToken(
            installationID: identity.installationID,
            issuedAt: clock.now(),
            expiresAt: clock.now().addingTimeInterval(expiresIn),
            policyRevision: policy.revision,
            authorizationGeneration: policy.authorizationGeneration
        )
        let claims = try APJSON.decoder.decode(
            APAuthorizationClaims.self,
            from: APBase64URL.decode(String(token.split(separator: ".")[1]))!
        )
        try APAuthorizationStore(store: store).save(
            APStoredAuthorization(token: token, claims: claims, storedAt: lastVerifiedAt, lastVerifiedAt: lastVerifiedAt)
        )
    }

    private func seedOnlinePolicy(
        store: InMemorySecureStore,
        factory: TestTokenFactory,
        clock: TestClock,
        policy: APAccessPolicy
    ) throws {
        let token = try factory.policyToken(policy: policy)
        let storedPolicy = APStoredPolicy(
            token: token,
            policy: policy,
            issuedAt: clock.now(),
            expiresAt: clock.now().addingTimeInterval(604_800),
            receivedAt: clock.now(),
            keyID: factory.keyID
        )
        try APPolicyStore(store: store).save(storedPolicy)
    }

    private func make(
        store: InMemorySecureStore,
        factory: TestTokenFactory,
        clock: TestClock,
        server: FakeProvisionServer,
        configuration: APConfiguration? = nil
    ) -> APProvisionManager {
        let config = configuration ?? APFixtures.configuration(factory: factory)
        return APProvisionManager(
            configuration: config,
            transport: server.transport(),
            secureStore: store,
            clock: clock,
            sleeper: nil
        )
    }

    func testCachedPolicyAndValidAuthorizationGrantOfflineAuthorizedState() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy(maxOffline: 3_600)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        try seedOnlinePolicy(store: store, factory: factory, clock: clock, policy: policy)
        try installIdentityAndAuthorization(factory: factory, clock: clock, store: store, policy: policy, expiresIn: 7_200, lastVerifiedAt: clock.now())
        server.failPolicyWith = .offline
        server.failVerifyWith = .offline

        let manager = make(store: store, factory: factory, clock: clock, server: server)
        let state = await manager.initialize()
        XCTAssertEqual(state, .authorized)
        let summary = await manager.currentSummary
        XCTAssertTrue(summary.isOfflineAuthorized)
        XCTAssertTrue(summary.allowsAccess)
    }

    func testOfflineAuthorizationExpiresAfterConfiguredWindow() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy(maxOffline: 600)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        try seedOnlinePolicy(store: store, factory: factory, clock: clock, policy: policy)
        try installIdentityAndAuthorization(
            factory: factory,
            clock: clock,
            store: store,
            policy: policy,
            expiresIn: 86_400,
            lastVerifiedAt: clock.now().addingTimeInterval(-601)
        )
        server.failPolicyWith = .offline

        let manager = make(store: store, factory: factory, clock: clock, server: server)
        let state = await manager.initialize()
        XCTAssertEqual(state, .offlineRestricted)
    }

    func testOfflineDisabledByPolicyFailsClosed() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy(allowOffline: false)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        try seedOnlinePolicy(store: store, factory: factory, clock: clock, policy: policy)
        try installIdentityAndAuthorization(factory: factory, clock: clock, store: store, policy: policy, expiresIn: 86_400, lastVerifiedAt: clock.now())
        server.failPolicyWith = .offline

        let manager = make(store: store, factory: factory, clock: clock, server: server)
        let state = await manager.initialize()
        XCTAssertEqual(state, .offlineRestricted)
    }

    func testOfflineDisabledByConfigurationFailsClosed() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy()
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        try seedOnlinePolicy(store: store, factory: factory, clock: clock, policy: policy)
        try installIdentityAndAuthorization(factory: factory, clock: clock, store: store, policy: policy, expiresIn: 86_400, lastVerifiedAt: clock.now())
        server.failPolicyWith = .offline

        let config = APFixtures.configuration(factory: factory, offlineEnabled: false)
        let manager = make(store: store, factory: factory, clock: clock, server: server, configuration: config)
        let state = await manager.initialize()
        XCTAssertEqual(state, .offlineRestricted)
    }

    func testNoNetworkAndNoValidAuthorizationFailsClosed() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy()
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        server.failPolicyWith = .offline

        let manager = make(store: store, factory: factory, clock: clock, server: server)
        let state = await manager.initialize()
        XCTAssertEqual(state, .unavailable)
    }

    func testOfflineWithCachedPolicyButExpiredAuthorizationIsOfflineRestricted() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy()
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        try seedOnlinePolicy(store: store, factory: factory, clock: clock, policy: policy)
        try installIdentityAndAuthorization(factory: factory, clock: clock, store: store, policy: policy, expiresIn: -1, lastVerifiedAt: clock.now())
        server.failPolicyWith = .offline

        let manager = make(store: store, factory: factory, clock: clock, server: server)
        let state = await manager.initialize()
        XCTAssertEqual(state, .offlineRestricted)
    }

    func testServerReachableOfflineAuthFailsDuringVerify() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy(revalidationInterval: 1)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        try installIdentityAndAuthorization(
            factory: factory,
            clock: clock,
            store: store,
            policy: policy,
            expiresIn: 7_200,
            lastVerifiedAt: clock.now().addingTimeInterval(-10)
        )
        server.failVerifyWith = .timeout

        let manager = make(store: store, factory: factory, clock: clock, server: server)
        let state = await manager.initialize()
        XCTAssertEqual(state, .authorized)
        let summary = await manager.currentSummary
        XCTAssertTrue(summary.isOfflineAuthorized)
    }

    func testRedeemWhileOfflineFromUnauthorizedStateIsOfflineRestricted() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy()
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        server.failRedeemWith = .offline
        let manager = make(store: store, factory: factory, clock: clock, server: server)
        _ = await manager.initialize()
        do {
            _ = try await manager.redeemCode("SOME-CODE-1234")
            XCTFail("Expected offline error")
        } catch is APError {
            // expected
        }
        let state = await manager.currentAccessState
        XCTAssertEqual(state, .offlineRestricted)
    }
}
