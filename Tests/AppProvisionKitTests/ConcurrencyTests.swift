import XCTest
@testable import AppProvisionKit

/// Serializes responses and records counts for concurrency tests.
final class SharedServerState: @unchecked Sendable {
    private let lock = NSLock()
    private var policyCount = 0
    private var refreshCount = 0
    private var verifyCount = 0

    func incPolicy() -> Int { lock.lock(); defer { lock.unlock() }; policyCount += 1; return policyCount }
    func incRefresh() -> Int { lock.lock(); defer { lock.unlock() }; refreshCount += 1; return refreshCount }
    func incVerify() -> Int { lock.lock(); defer { lock.unlock() }; verifyCount += 1; return verifyCount }
    var policies: Int { lock.lock(); defer { lock.unlock() }; return policyCount }
    var refreshes: Int { lock.lock(); defer { lock.unlock() }; return refreshCount }
}

final class ConcurrencyTests: XCTestCase {
    func testConcurrentInitializationCoalescesPolicyRequest() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy()
        let token = try factory.policyToken(policy: policy)
        let state = SharedServerState()
        let transport = MockTransport { request in
            _ = state.incPolicy()
            try await Task.sleep(nanoseconds: 50_000_000)
            return try encodedResponse(request, APPolicyResponse(policyToken: token))
        }
        let manager = APProvisionManager(
            configuration: APFixtures.configuration(factory: factory),
            transport: transport,
            secureStore: InMemorySecureStore(),
            clock: clock,
            sleeper: nil
        )
        async let a = manager.initialize()
        async let b = manager.initialize()
        async let c = manager.initialize()
        let results = await [a, b, c]
        XCTAssertEqual(results, [.authorizationRequired, .authorizationRequired, .authorizationRequired])
        XCTAssertEqual(state.policies, 1)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.policyRevision, 1)
    }

    func testConcurrentSessionRefreshCoalescesNetworkRequest() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let store = InMemorySecureStore()
        let policy = APFixtures.policy()
        let shared = SharedServerState()
        let identity = APDeviceIdentity(installationID: "ap_inst_concurrency", platform: "test", osVersion: "1.0", createdAt: clock.now())
        try APDeviceStore(store: store).save(identity)
        let token = try factory.authorizationToken(
            installationID: identity.installationID,
            issuedAt: clock.now(),
            expiresAt: clock.now().addingTimeInterval(3_600)
        )
        let claims = try APJSON.decoder.decode(APAuthorizationClaims.self, from: APBase64URL.decode(String(token.split(separator: ".")[1]))!)
        try APAuthorizationStore(store: store).save(APStoredAuthorization(token: token, claims: claims, storedAt: clock.now(), lastVerifiedAt: clock.now()))
        let policyToken = try factory.policyToken(policy: policy)
        let transport = MockTransport { request in
            let path = request.url?.path ?? ""
            if path == "/api/v1/policy" {
                _ = shared.incPolicy()
                return try encodedResponse(request, APPolicyResponse(policyToken: policyToken))
            }
            if path == "/api/v1/sessions/refresh" {
                _ = shared.incRefresh()
                try await Task.sleep(nanoseconds: 80_000_000)
                let fresh = try factory.authorizationToken(
                    installationID: identity.installationID,
                    issuedAt: clock.now(),
                    expiresAt: clock.now().addingTimeInterval(7_200),
                    policyRevision: policy.revision,
                    authorizationGeneration: policy.authorizationGeneration
                )
                return try encodedResponse(request, APSessionStatusResponse(
                    status: "valid",
                    message: nil,
                    authorizationToken: fresh,
                    authorizationId: "ap_aut_test",
                    sessionId: "ap_ses_test",
                    expiresAt: clock.now().addingTimeInterval(7_200),
                    policyToken: policyToken,
                    revalidateAfterSeconds: 3_600,
                    minimumAppVersion: nil,
                    minimumBuildNumber: nil
                ))
            }
            return try jsonResponse(request, ["error": ["code": "not_found", "message": "Not found"]], status: 404)
        }
        let manager = APProvisionManager(
            configuration: APFixtures.configuration(factory: factory),
            transport: transport,
            secureStore: store,
            clock: clock,
            sleeper: nil
        )
        _ = await manager.initialize()
        // Policy was fetched once during initialize; refresh requests should coalesce.
        async let a = manager.refreshAccess()
        async let b = manager.refreshAccess()
        async let c = manager.refreshAccess()
        let results = await [a, b, c]
        XCTAssertEqual(results, [.authorized, .authorized, .authorized])
        XCTAssertEqual(shared.refreshes, 1)
        XCTAssertEqual(shared.policies, 2) // initialize + one shared refresh access policy load
    }

    func testConcurrentStateObserversAllReceiveUpdates() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .publicAccess)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let manager = APProvisionManager(
            configuration: APFixtures.configuration(factory: factory),
            transport: server.transport(),
            secureStore: InMemorySecureStore(),
            clock: clock,
            sleeper: nil
        )
        let s1 = await manager.states()
        let s2 = await manager.states()
        var i1 = s1.makeAsyncIterator()
        var i2 = s2.makeAsyncIterator()
        let first1 = await i1.next()
        let first2 = await i2.next()
        XCTAssertEqual(first1, .uninitialized)
        XCTAssertEqual(first2, .uninitialized)
        _ = await manager.initialize()
        var last1: APAccessState?
        var last2: APAccessState?
        for _ in 0..<10 {
            if let next = await i1.next(), next != .uninitialized { last1 = next; break }
        }
        for _ in 0..<10 {
            if let next = await i2.next(), next != .uninitialized { last2 = next; break }
        }
        XCTAssertEqual(last1, .unrestricted)
        XCTAssertEqual(last2, .unrestricted)
    }

    func testRedeemIdempotencyKeyIsUniquePerAttempt() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: APFixtures.policy())
        let manager = APProvisionManager(
            configuration: APFixtures.configuration(factory: factory),
            transport: server.transport(),
            secureStore: InMemorySecureStore(),
            clock: clock,
            sleeper: nil
        )
        _ = await manager.initialize()
        _ = try await manager.redeemCode("CODE-ONE-1111")
        let first = server.lastRedeemBody?.idempotencyKey
        _ = try await manager.redeemCode("CODE-TWO-2222")
        let second = server.lastRedeemBody?.idempotencyKey
        XCTAssertNotNil(first)
        XCTAssertNotNil(second)
        XCTAssertNotEqual(first, second)
    }

    func testDiagnosticsRedactSensitiveMessages() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let diagnostics = APDiagnosticsManager(
            configuration: APLogConfiguration(level: .debug, redactSensitiveData: true),
            clock: clock
        )
        await diagnostics.record(.authorization, level: .error, message: "token: abc.def.ghi code=SECRET123")
        let events = await diagnostics.recordedEvents()
        XCTAssertEqual(events.count, 1)
        XCTAssertFalse(events[0].message.contains("SECRET123"))
        XCTAssertFalse(events[0].message.contains("abc.def.ghi"))
        let health = await diagnostics.health()
        XCTAssertEqual(health.sdkVersion, APCapabilities.sdkVersion)
    }

    func testDebugLoggingDoesNotBypassProvisioning() async throws {
        let clock = TestClock(APFixtures.baseDate)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        var config = APFixtures.configuration(factory: factory)
        config = APConfiguration(
            applicationID: config.applicationID,
            bundleIdentifier: config.bundleIdentifier,
            environment: config.environment,
            serverURL: config.serverURL,
            trustedSigningKeys: config.trustedSigningKeys,
            appVersion: config.appVersion,
            buildNumber: config.buildNumber,
            keychainService: config.keychainService,
            networkConfiguration: config.networkConfiguration,
            logging: APLogConfiguration(level: .debug)
        )
        let manager = APProvisionManager(
            configuration: config,
            transport: server.transport(),
            secureStore: InMemorySecureStore(),
            clock: clock,
            sleeper: nil
        )
        let state = await manager.initialize()
        XCTAssertEqual(state, .authorizationRequired)
    }

    func testBoundedDiagnosticEventLog() async {
        let diagnostics = APDiagnosticsManager(
            configuration: APLogConfiguration(level: .disabled),
            capacity: 3
        )
        for index in 0..<10 {
            await diagnostics.record(.network, message: "event \(index)")
        }
        let events = await diagnostics.recordedEvents()
        XCTAssertEqual(events.count, 3)
        XCTAssertEqual(events.first?.message, "event 7")
        XCTAssertEqual(events.last?.message, "event 9")
    }
}
