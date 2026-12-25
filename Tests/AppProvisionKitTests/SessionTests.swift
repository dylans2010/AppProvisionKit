import XCTest
@testable import AppProvisionKit

final class SessionTests: XCTestCase {
    private struct Harness {
        let manager: APProvisionManager
        let server: FakeProvisionServer
        let clock: TestClock
        let store: InMemorySecureStore
        let factory: TestTokenFactory
    }

    private func makeHarness(
        policy: APAccessPolicy? = nil,
        configuration: APConfiguration? = nil
    ) throws -> Harness {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let effectivePolicy = policy ?? APFixtures.policy()
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: effectivePolicy)
        let config = configuration ?? APFixtures.configuration(factory: factory)
        let manager = APProvisionManager(
            configuration: config,
            transport: server.transport(),
            secureStore: store,
            clock: clock,
            sleeper: nil
        )
        return Harness(manager: manager, server: server, clock: clock, store: store, factory: factory)
    }

    @discardableResult
    private func installAuthorization(
        harness: Harness,
        policy: APAccessPolicy,
        expiresIn: TimeInterval = 3_600,
        issuedAt: TimeInterval = 0,
        lastVerifiedAt: Date? = nil,
        sessionID: String = "ap_ses_test",
        authorizationID: String = "ap_aut_test",
        installationID: String? = nil,
        policyRevision: Int? = nil,
        generation: Int? = nil,
        deviceBound: Bool = true,
        keyID: String? = nil
    ) throws -> APDeviceIdentity {
        let identity = APDeviceIdentity(
            installationID: "ap_inst_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())",
            platform: "test",
            osVersion: "1.0",
            createdAt: harness.clock.now()
        )
        try APDeviceStore(store: harness.store).save(identity)
        let token = try harness.factory.authorizationToken(
            authorizationID: authorizationID,
            sessionID: sessionID,
            installationID: installationID ?? identity.installationID,
            deviceBound: deviceBound,
            issuedAt: harness.clock.now().addingTimeInterval(issuedAt),
            expiresAt: harness.clock.now().addingTimeInterval(expiresIn),
            policyRevision: policyRevision ?? policy.revision,
            authorizationGeneration: generation ?? policy.authorizationGeneration,
            keyID: keyID
        )
        let claims = try APJSON.decoder.decode(
            APAuthorizationClaims.self,
            from: APBase64URL.decode(String(token.split(separator: ".")[1]))!
        )
        let stored = APStoredAuthorization(
            token: token,
            claims: claims,
            storedAt: harness.clock.now().addingTimeInterval(issuedAt),
            lastVerifiedAt: lastVerifiedAt
        )
        try APAuthorizationStore(store: harness.store).save(stored)
        return identity
    }

    func testValidStoredAuthorizationBecomesAuthorizedWithoutVerificationWithinInterval() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorized)
        let summary = await harness.manager.currentSummary
        XCTAssertTrue(summary.allowsAccess)
        XCTAssertFalse(summary.isOfflineAuthorized)
        XCTAssertEqual(harness.server.verifyRequestCount, 0)
        let status = await harness.manager.authorizationStatus
        XCTAssertEqual(status, .valid)
    }

    func testStoredAuthorizationPastRevalidationIntervalIsVerifiedRemotely() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorized)
        XCTAssertEqual(harness.server.verifyRequestCount, 1)
    }

    func testVerifyReturnsRevokedClearsAuthorization() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        harness.server.verifyStatus = "revoked"
        harness.server.verifyMessage = "Revoked by administrator"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationRevoked)
        let summary = await harness.manager.currentSummary
        XCTAssertEqual(summary.message, "Revoked by administrator")
        XCTAssertNil(try APAuthorizationStore(store: harness.store).load())
    }

    func testVerifyReturnsExpiredTriggersRefresh() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        harness.server.verifyStatus = "expired"
        harness.server.refreshStatus = "valid"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorized)
        XCTAssertEqual(harness.server.refreshRequestCount, 1)
        let stored = try APAuthorizationStore(store: harness.store).load()
        XCTAssertEqual(stored?.claims.expiresAt, harness.server.renewExpiresAt)
    }

    func testExpiredSessionRefreshRevokedClearsAuthorization() async throws {
        let harness = try makeHarness()
        try installAuthorization(
            harness: harness,
            policy: harness.server.policy,
            expiresIn: -10,
            lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200)
        )
        harness.server.refreshStatus = "revoked"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationRevoked)
        XCTAssertNil(try APAuthorizationStore(store: harness.store).load())
    }

    func testExpiredSessionRefreshFailsLeavesExpiredState() async throws {
        let harness = try makeHarness()
        try installAuthorization(
            harness: harness,
            policy: harness.server.policy,
            expiresIn: -10,
            lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200)
        )
        harness.server.refreshStatus = "expired"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationExpired)
        let status = await harness.manager.authorizationStatus
        XCTAssertEqual(status, .expired)
    }

    func testDeviceRevokedOnVerify() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        harness.server.verifyStatus = "device_revoked"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .deviceRestricted)
    }

    func testPolicyGenerationMismatchRevokesLocally() async throws {
        let policy = APFixtures.policy(authorizationGeneration: 2)
        let harness = try makeHarness(policy: policy)
        try installAuthorization(
            harness: harness,
            policy: harness.server.policy,
            lastVerifiedAt: harness.clock.now(),
            generation: 1
        )
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationRevoked)
        XCTAssertNil(try APAuthorizationStore(store: harness.store).load())
        XCTAssertEqual(harness.server.verifyRequestCount, 0)
    }

    func testPolicyRevisionChangeTriggersRemoteVerification() async throws {
        let policy = APFixtures.policy(requireSessionRevalidation: true, revision: 2)
        let harness = try makeHarness(policy: policy)
        try installAuthorization(
            harness: harness,
            policy: harness.server.policy,
            lastVerifiedAt: harness.clock.now(),
            policyRevision: 1
        )
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorized)
        XCTAssertEqual(harness.server.verifyRequestCount, 1)
    }

    func testVerifyRevalidationRequiredClearsAuthorization() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        harness.server.verifyStatus = "revalidation_required"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationRequired)
        XCTAssertNil(try APAuthorizationStore(store: harness.store).load())
    }

    func testVerifyPolicyChangedRevokes() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        harness.server.verifyStatus = "policy_changed"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationRevoked)
    }

    func testVerifyMaintenance() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now().addingTimeInterval(-7_200))
        harness.server.verifyStatus = "maintenance"
        harness.server.verifyMessage = "Down for updates"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .maintenance)
        let summary = await harness.manager.currentSummary
        XCTAssertEqual(summary.message, "Down for updates")
    }

    func testVerifyVersionRestricted() async throws {
        let policy = APFixtures.policy(requireSessionRevalidation: true, minimumAppVersion: "2.0.0", minimumBuildNumber: "20")
        let harness = try makeHarness(policy: policy)
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        harness.server.verifyStatus = "version_restricted"
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .versionRestricted)
        let summary = await harness.manager.currentSummary
        XCTAssertEqual(summary.requiredMinimumVersion, "2.0.0")
    }

    func testStoredAuthorizationForDifferentDeviceRequiresNewCode() async throws {
        let harness = try makeHarness()
        let identity = try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        // Overwrite installation identity, simulating a token copied from another installation.
        let other = APDeviceIdentity(installationID: "ap_inst_other", platform: "test", osVersion: "1.0", createdAt: harness.clock.now())
        XCTAssertNotEqual(identity.installationID, other.installationID)
        try APDeviceStore(store: harness.store).save(other)
        let state = await harness.manager.initialize()
        XCTAssertEqual(state, .authorizationRequired)
    }

    func testClearAuthorizationRevokesRemotelyAndSetsRequired() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        _ = await harness.manager.initialize()
        let authorizedState = await harness.manager.currentAccessState
        XCTAssertEqual(authorizedState, .authorized)
        try await harness.manager.clearAuthorization()
        let currentState = await harness.manager.currentAccessState
        XCTAssertEqual(currentState, .authorizationRequired)
        XCTAssertNil(try APAuthorizationStore(store: harness.store).load())
        XCTAssertEqual(harness.server.revokeRequestCount, 1)
    }

    func testClearAuthorizationSucceedsWhenRemoteRevokeFails() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        _ = await harness.manager.initialize()
        harness.server.failRevokeWith = .offline
        try await harness.manager.clearAuthorization()
        let currentState = await harness.manager.currentAccessState
        XCTAssertEqual(currentState, .authorizationRequired)
        XCTAssertNil(try APAuthorizationStore(store: harness.store).load())
    }

    func testClearAuthorizationOnPublicPolicyReturnsUnrestricted() async throws {
        let policy = APFixtures.policy(mode: .publicAccess)
        let harness = try makeHarness(policy: policy)
        _ = await harness.manager.initialize()
        try await harness.manager.clearAuthorization()
        let state = await harness.manager.currentAccessState
        XCTAssertEqual(state, .unrestricted)
    }

    func testExplicitRefreshRenewsSession() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        _ = await harness.manager.initialize()
        harness.clock.advance(120)
        let state = await harness.manager.refreshAccess()
        XCTAssertEqual(state, .authorized)
        XCTAssertEqual(harness.server.refreshRequestCount, 1)
        let summary = await harness.manager.currentSummary
        XCTAssertEqual(summary.authorizationExpiresAt, harness.server.renewExpiresAt)
    }

    func testExplicitRefreshOnRevokedSessionRevokes() async throws {
        let harness = try makeHarness()
        try installAuthorization(harness: harness, policy: harness.server.policy, lastVerifiedAt: harness.clock.now())
        _ = await harness.manager.initialize()
        harness.server.refreshStatus = "revoked"
        await harness.manager.refreshAccess()
        let state = await harness.manager.currentAccessState
        XCTAssertEqual(state, .authorizationRevoked)
    }

    func testSessionValidatorLocalRules() {
        let configuration = APFixtures.configuration(factory: TestTokenFactory())
        let now = APFixtures.baseDate
        let claims = APAuthorizationClaims(
            applicationID: "ap_app_test",
            environment: .production,
            authorizationID: "ap_aut",
            sessionID: "ap_ses",
            installationID: "ap_inst_1",
            deviceBound: true,
            issuedAt: now.addingTimeInterval(-10),
            expiresAt: now.addingTimeInterval(600),
            policyRevision: 1,
            authorizationGeneration: 1
        )
        let validator = APSessionValidator()
        XCTAssertEqual(validator.validateLocal(claims: claims, configuration: configuration, installationID: "ap_inst_1", requiresDeviceBinding: true, now: now), .valid)
        XCTAssertEqual(validator.validateLocal(claims: claims, configuration: configuration, installationID: "ap_inst_2", requiresDeviceBinding: true, now: now), .bindingMismatch)
        XCTAssertEqual(validator.validateLocal(claims: claims, configuration: configuration, installationID: "ap_inst_1", requiresDeviceBinding: true, now: now.addingTimeInterval(700)), .expired)
        XCTAssertEqual(validator.validateLocal(claims: claims, configuration: configuration, installationID: "ap_inst_1", requiresDeviceBinding: true, now: now, policyGeneration: 2), .policyGenerationMismatch)
        XCTAssertEqual(validator.validateLocal(claims: claims, configuration: configuration, installationID: "ap_inst_1", requiresDeviceBinding: true, now: now, offlineDeadline: now.addingTimeInterval(-1)), .offlineExpired)
        XCTAssertEqual(validator.validateLocal(claims: claims, configuration: configuration, installationID: "ap_inst_1", requiresDeviceBinding: true, now: now.addingTimeInterval(-500)), .notYetValid)
    }

    func testRedeemThenRefreshStoresFreshToken() async throws {
        let harness = try makeHarness()
        _ = await harness.manager.initialize()
        _ = try await harness.manager.redeemCode("VALID-CODE-ABCD")
        let storedAfterRedeem = try APAuthorizationStore(store: harness.store).load()
        harness.clock.advance(60)
        let state = await harness.manager.refreshAccess()
        XCTAssertEqual(state, .authorized)
        let storedAfterRefresh = try APAuthorizationStore(store: harness.store).load()
        XCTAssertNotEqual(storedAfterRedeem?.token, storedAfterRefresh?.token)
        XCTAssertEqual(storedAfterRefresh?.claims.sessionID, "ap_ses_redeemed")
        XCTAssertEqual(storedAfterRefresh?.claims.expiresAt, harness.server.renewExpiresAt)
    }
}
