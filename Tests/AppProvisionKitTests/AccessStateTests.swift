import XCTest
@testable import AppProvisionKit

final class AccessStateTests: XCTestCase {
    private var factory: TestTokenFactory!
    private var clock: TestClock!
    private var store: InMemorySecureStore!

    override func setUp() {
        super.setUp()
        factory = TestTokenFactory()
        clock = TestClock(APFixtures.baseDate)
        store = InMemorySecureStore()
    }

    private func makeManager(
        policy: APAccessPolicy? = nil,
        configuration: APConfiguration? = nil,
        server: FakeProvisionServer? = nil
    ) throws -> (APProvisionManager, FakeProvisionServer, TestClock) {
        let testClock = TestClock(APFixtures.baseDate)
        let testFactory = TestTokenFactory()
        let server = try server ?? FakeProvisionServer(
            factory: testFactory,
            clock: testClock,
            policy: policy ?? APFixtures.policy()
        )
        let config = configuration ?? APFixtures.configuration(factory: testFactory)
        let manager = APProvisionManager(
            configuration: config,
            transport: server.transport(),
            secureStore: store,
            clock: testClock,
            sleeper: { _ in }
        )
        return (manager, server, testClock)
    }

    func testPublicApplicationIsUnrestricted() async throws {
        let (manager, _, _) = try makeManager(policy: APFixtures.policy(mode: .publicAccess))
        let state = await manager.initialize()
        XCTAssertEqual(state, .unrestricted)
        let summary = await manager.currentSummary
        XCTAssertTrue(summary.allowsAccess)
        XCTAssertEqual(summary.policyMode, .publicAccess)
        XCTAssertEqual(summary.policyRevision, 1)
    }

    func testAccessCodeApplicationRequiresAuthorization() async throws {
        let (manager, _, _) = try makeManager()
        let state = await manager.initialize()
        XCTAssertEqual(state, .authorizationRequired)
        XCTAssertTrue(state.requiresAccessCode)
        let summary = await manager.currentSummary
        XCTAssertFalse(summary.allowsAccess)
        let authStatus = await manager.authorizationStatus
        XCTAssertEqual(authStatus, .required)
    }

    func testMaintenanceMode() async throws {
        let policy = APFixtures.policy(mode: .maintenance, maintenanceMessage: "Back soon")
        let (manager, _, _) = try makeManager(policy: policy)
        let state = await manager.initialize()
        XCTAssertEqual(state, .maintenance)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.message, "Back soon")
        let maintenance = await manager.isMaintenanceMode
        XCTAssertTrue(maintenance)
    }

    func testEmergencyLockdownIsMaintenance() async throws {
        let policy = APFixtures.policy(mode: .emergencyLockdown, maintenanceMessage: "Locked down")
        let (manager, _, _) = try makeManager(policy: policy)
        let state = await manager.initialize()
        XCTAssertEqual(state, .maintenance)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.message, "Locked down")
    }

    func testVersionRestriction() async throws {
        let policy = APFixtures.policy(mode: .versionRestricted, minimumAppVersion: "2.0.0", minimumBuildNumber: "50")
        let (manager, _, _) = try makeManager(policy: policy)
        let state = await manager.initialize()
        XCTAssertEqual(state, .versionRestricted)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.requiredMinimumVersion, "2.0.0")
        XCTAssertEqual(summary.requiredMinimumBuild, "50")
        let versionSupported = await manager.isVersionSupported
        XCTAssertFalse(versionSupported)
    }

    func testApplicationNotFoundIsConfigurationError() async throws {
        let testClock = TestClock(APFixtures.baseDate)
        let testFactory = TestTokenFactory()
        let config = APFixtures.configuration(factory: testFactory)
        let transport = MockTransport { request in
            try jsonResponse(request, ["error": ["code": "application_not_found", "message": "Application is not registered."]], status: 404)
        }
        let manager = APProvisionManager(
            configuration: config,
            transport: transport,
            secureStore: InMemorySecureStore(),
            clock: testClock,
            sleeper: nil
        )
        let state = await manager.initialize()
        XCTAssertEqual(state, .configurationError)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.message, "Application is not registered.")
    }

    func testInvalidPolicySignatureIsConfigurationError() async throws {
        let testClock = TestClock(APFixtures.baseDate)
        let testFactory = TestTokenFactory()
        let attacker = TestTokenFactory(keyID: "k1")
        let policy = APFixtures.policy()
        let forgedToken = try attacker.policyToken(policy: policy)
        let config = APFixtures.configuration(factory: testFactory)
        let transport = MockTransport { request in
            try encodedResponse(request, APPolicyResponse(policyToken: forgedToken))
        }
        let manager = APProvisionManager(
            configuration: config,
            transport: transport,
            secureStore: InMemorySecureStore(),
            clock: testClock,
            sleeper: nil
        )
        let state = await manager.initialize()
        XCTAssertEqual(state, .configurationError)
    }

    func testInvalidCodeFormatLeavesApplicationUnauthorized() async throws {
        let (manager, server, _) = try makeManager()
        _ = await manager.initialize()
        let current = await manager.currentAccessState
        XCTAssertEqual(current, .authorizationRequired)

        do {
            _ = try await manager.redeemCode("   ")
            XCTFail("Expected an error")
        } catch let error as APError {
            XCTAssertEqual(error, .authorization(.invalidCodeFormat))
        }
        let afterInvalid = await manager.currentAccessState
        XCTAssertEqual(afterInvalid, .authorizationRequired)
        XCTAssertEqual(server.redeemRequestCount, 0)
    }

    func testRejectedCodeLeavesApplicationUnauthorized() async throws {
        let (manager, server, _) = try makeManager()
        _ = await manager.initialize()
        server.redeemErrorCode = "invalid_code"
        server.redeemErrorMessage = "The access code is not valid."
        do {
            _ = try await manager.redeemCode("WRONG-CODE-1234")
            XCTFail("Expected an error")
        } catch let error as APError {
            XCTAssertEqual(error, .authorization(.invalidCode))
        }
        let current = await manager.currentAccessState
        XCTAssertEqual(current, .authorizationRequired)
        let authStatus = await manager.authorizationStatus
        XCTAssertEqual(authStatus, .required)
    }

    func testRedeemedCodeEstablishesSignedSession() async throws {
        let (manager, server, _) = try makeManager()
        _ = await manager.initialize()
        let state = try await manager.redeemCode("Test-Code-ABCD")
        XCTAssertEqual(state, .authorized)
        let summary = await manager.currentSummary
        XCTAssertTrue(summary.allowsAccess)
        XCTAssertEqual(summary.authorizationID, "ap_aut_redeemed")
        XCTAssertEqual(summary.sessionID, "ap_ses_redeemed")
        XCTAssertNotNil(summary.authorizationExpiresAt)
        XCTAssertEqual(server.redeemRequestCount, 1)
        XCTAssertEqual(server.lastRedeemBody?.code, "Test-Code-ABCD")
        let installationID = await manager.deviceIdentity()?.installationID
        XCTAssertEqual(server.lastRedeemInstallationID, installationID)
        XCTAssertNotNil(server.lastRedeemBody?.idempotencyKey)
        // Stored in secure storage.
        let stored = try APAuthorizationStore(store: store).load()
        XCTAssertEqual(stored?.claims.sessionID, "ap_ses_redeemed")
    }

    func testRedeemedTokenForDifferentInstallationIsRejected() async throws {
        let testClock = TestClock(APFixtures.baseDate)
        let testFactory = TestTokenFactory()
        let policy = APFixtures.policy()
        let config = APFixtures.configuration(factory: testFactory)
        let transport = MockTransport { request in
            let path = request.url?.path ?? ""
            if path == "/api/v1/policy" {
                let token = try testFactory.policyToken(policy: policy)
                return try encodedResponse(request, APPolicyResponse(policyToken: token))
            }
            // Token bound to another installation.
            let token = try testFactory.authorizationToken(
                installationID: "ap_inst_someone_else",
                issuedAt: testClock.now(),
                expiresAt: testClock.now().addingTimeInterval(600)
            )
            return try encodedResponse(request, APAuthorizationResponse(
                authorizationToken: token,
                authorizationId: "ap_aut_test",
                sessionId: "ap_ses_test",
                expiresAt: testClock.now().addingTimeInterval(600),
                policyToken: nil,
                status: "authorized"
            ))
        }
        let manager = APProvisionManager(
            configuration: config,
            transport: transport,
            secureStore: InMemorySecureStore(),
            clock: testClock,
            sleeper: nil
        )
        _ = await manager.initialize()
        do {
            _ = try await manager.redeemCode("SOME-CODE-1234")
            XCTFail("Expected verification to fail")
        } catch let error as APError {
            XCTAssertEqual(error, .security(.deviceMismatch))
        }
        let current = await manager.currentAccessState
        XCTAssertEqual(current, .authorizationRequired)
    }

    func testRedeemServerErrorMappings() async throws {
        let cases: [(String, APAuthorizationError, APAccessState)] = [
            ("code_expired", .codeExpired, .authorizationRequired),
            ("code_revoked", .codeRevoked, .authorizationRequired),
            ("code_disabled", .codeDisabled, .authorizationRequired),
            ("code_not_yet_active", .codeNotYetActive, .authorizationRequired),
            ("code_limit_reached", .codeLimitReached, .authorizationRequired),
            ("rate_limited", .rateLimited, .authorizationRequired),
            ("authorizations_disabled", .newAuthorizationsDisabled, .authorizationRequired),
            ("provisioning_disabled", .provisioningDisabled, .authorizationRequired),
            ("redemptions_disabled", .redemptionsDisabled, .authorizationRequired)
        ]
        for (serverCode, expected, expectedState) in cases {
            let testClock = TestClock(APFixtures.baseDate)
            let testFactory = TestTokenFactory()
            let server = try FakeProvisionServer(factory: testFactory, clock: testClock, policy: APFixtures.policy())
            server.redeemErrorCode = serverCode
            let config = APFixtures.configuration(factory: testFactory)
            let manager = APProvisionManager(
                configuration: config,
                transport: server.transport(),
                secureStore: InMemorySecureStore(),
                clock: testClock,
                sleeper: nil
            )
            _ = await manager.initialize()
            do {
                _ = try await manager.redeemCode("VALID-CODE-1234")
                XCTFail("Expected \(serverCode) to fail")
            } catch let error as APError {
                XCTAssertEqual(error, .authorization(expected), "for \(serverCode)")
            }
            let state = await manager.currentAccessState
            XCTAssertEqual(state, expectedState, "for \(serverCode)")
        }
    }

    func testDeviceRevokedDuringInitialization() async throws {
        let testClock = TestClock(APFixtures.baseDate)
        let testFactory = TestTokenFactory()
        let server = try FakeProvisionServer(factory: testFactory, clock: testClock, policy: APFixtures.policy())
        server.deviceRevoked = true
        let config = APFixtures.configuration(factory: testFactory, registersDeviceOnInitialize: true)
        let manager = APProvisionManager(
            configuration: config,
            transport: server.transport(),
            secureStore: InMemorySecureStore(),
            clock: testClock,
            sleeper: nil
        )
        let state = await manager.initialize()
        XCTAssertEqual(state, .deviceRestricted)
    }

    func testUnrestrictedClearsNothingButReportsUnrestricted() async throws {
        let testClock = TestClock(APFixtures.baseDate)
        let testFactory = TestTokenFactory()
        let server = try FakeProvisionServer(factory: testFactory, clock: testClock, policy: APFixtures.policy(mode: .publicAccess))
        let manager = APProvisionManager(
            configuration: APFixtures.configuration(factory: testFactory),
            transport: server.transport(),
            secureStore: InMemorySecureStore(),
            clock: testClock,
            sleeper: nil
        )
        _ = await manager.initialize()
        let unrestrictedState = await manager.currentAccessState
        XCTAssertEqual(unrestrictedState, .unrestricted)
        let unrestrictedStatus = await manager.authorizationStatus
        XCTAssertEqual(unrestrictedStatus, .unrestricted)
    }

    func testAccountRestrictedWithoutAllowedAccount() async throws {
        let policy = APFixtures.policy(mode: .accountRestricted, allowedAccountIds: ["acct_allowed"])
        let localClock = TestClock(APFixtures.baseDate)
        let localFactory = TestTokenFactory()
        let localServer = try FakeProvisionServer(factory: localFactory, clock: localClock, policy: policy)
        let config = APFixtures.configuration(factory: localFactory, accountIdentity: "acct_other")
        let localManager = APProvisionManager(
            configuration: config,
            transport: localServer.transport(),
            secureStore: InMemorySecureStore(),
            clock: localClock,
            sleeper: nil
        )
        let state = await localManager.initialize()
        let manager = localManager
        XCTAssertEqual(state, .authorizationRequired)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.message, "This account is not allowed to access the application.")
    }

    func testStateStreamYieldsCurrentAndChanges() async throws {
        let (manager, _, _) = try makeManager()
        let stream = await manager.states()
        var iterator = stream.makeAsyncIterator()
        let first = await iterator.next()
        XCTAssertEqual(first, .uninitialized)
        _ = await manager.initialize()
        var states: [APAccessState] = []
        while let state = await iterator.next() {
            states.append(state)
            if state == .authorizationRequired { break }
            if states.count > 10 { break }
        }
        XCTAssertTrue(states.contains(.authorizationRequired))
    }

    @MainActor
    func testAccessManagerObservationUpdatesOnMainActor() async throws {
        let (manager, _, _) = try makeManager()
        let observer = APAccessManager(provisionManager: manager)
        XCTAssertEqual(observer.accessState, .uninitialized)
        XCTAssertFalse(observer.allowsAccess)
        _ = await manager.initialize()
        for _ in 0..<100 {
            if observer.accessState == .authorizationRequired { break }
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(observer.accessState, .authorizationRequired)
        XCTAssertTrue(observer.requiresAccessCode)
        XCTAssertFalse(observer.allowsAccess)
        XCTAssertEqual(observer.policy?.mode, .accessCodeRequired)
        observer.stopObserving()
    }
}

