import XCTest
@testable import AppProvisionKit

final class NetworkingTests: XCTestCase {
    private let factory = TestTokenFactory()

    func testRetriesTransientServerErrorsThenSucceeds() async throws {
        let counter = LockedCounter()
        let transport = MockTransport { request in
            let count = counter.increment()
            if count < 3 {
                return try jsonResponse(request, ["error": ["code": "unavailable", "message": "Try again"]], status: 503)
            }
            return try encodedResponse(request, APHealthResponse(status: "ok"))
        }
        let config = APFixtures.configuration(
            factory: factory,
            retryPolicy: APRetryPolicy(maxAttempts: 3, baseDelaySeconds: 0.01, maximumDelaySeconds: 0.01)
        )
        let client = APAPIClient(configuration: config, transport: transport, sleeper: { _ in })
        let health = try await client.health()
        XCTAssertEqual(health.status, "ok")
        XCTAssertEqual(counter.value, 3)
    }

    func testRetryPolicyIsBounded() async throws {
        let counter = LockedCounter()
        let transport = MockTransport { request in
            _ = counter.increment()
            return try jsonResponse(request, ["error": ["code": "unavailable", "message": "Try again"]], status: 503)
        }
        let config = APFixtures.configuration(
            factory: factory,
            retryPolicy: APRetryPolicy(maxAttempts: 3, baseDelaySeconds: 0.01, maximumDelaySeconds: 0.01)
        )
        let client = APAPIClient(configuration: config, transport: transport, sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected failure")
        } catch let error as APNetworkError {
            guard case .retryExhausted(let attempts, let status) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(attempts, 3)
            XCTAssertEqual(status, 503)
        }
        XCTAssertEqual(counter.value, 3)
    }

    func testClientErrorsAreNotRetried() async throws {
        let counter = LockedCounter()
        let transport = MockTransport { request in
            _ = counter.increment()
            return try jsonResponse(request, ["error": ["code": "invalid_code", "message": "Invalid"]], status: 401)
        }
        let config = APFixtures.configuration(
            factory: factory,
            retryPolicy: APRetryPolicy(maxAttempts: 3, baseDelaySeconds: 0.01, maximumDelaySeconds: 0.01)
        )
        let client = APAPIClient(configuration: config, transport: transport, sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected failure")
        } catch let error as APNetworkError {
            XCTAssertEqual(error, .http(status: 401, code: "invalid_code", message: "Invalid"))
        }
        XCTAssertEqual(counter.value, 1)
    }

    func testTimeoutRetriesThenFails() async throws {
        let counter = LockedCounter()
        let transport = MockTransport { _ in
            _ = counter.increment()
            throw APNetworkError.timeout
        }
        let config = APFixtures.configuration(
            factory: factory,
            retryPolicy: APRetryPolicy(maxAttempts: 2, baseDelaySeconds: 0.01, maximumDelaySeconds: 0.01)
        )
        let client = APAPIClient(configuration: config, transport: transport, sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected failure")
        } catch let error as APNetworkError {
            XCTAssertEqual(error, .retryExhausted(attempts: 2, lastStatus: nil))
        }
        XCTAssertEqual(counter.value, 2)
    }

    func testCancellationPropagatesWithoutRetry() async throws {
        let counter = LockedCounter()
        let transport = MockTransport { _ in
            _ = counter.increment()
            throw CancellationError()
        }
        let config = APFixtures.configuration(
            factory: factory,
            retryPolicy: APRetryPolicy(maxAttempts: 3, baseDelaySeconds: 0.01, maximumDelaySeconds: 0.01)
        )
        let client = APAPIClient(configuration: config, transport: transport, sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected cancellation")
        } catch let error as APNetworkError {
            XCTAssertEqual(error, .cancelled)
        }
        XCTAssertEqual(counter.value, 1)
    }

    func testTaskCancellationDuringRequestThrowsCancelled() async throws {
        let transport = MockTransport { _ in
            try await Task.sleep(nanoseconds: 5_000_000_000)
            throw APNetworkError.invalidResponse
        }
        let client = APAPIClient(configuration: APFixtures.configuration(factory: factory), transport: transport, sleeper: { _ in })
        let task = Task {
            try await client.health()
        }
        try await Task.sleep(nanoseconds: 30_000_000)
        task.cancel()
        do {
            _ = try await task.value
            XCTFail("Expected cancellation")
        } catch let error as APNetworkError {
            XCTAssertEqual(error, .cancelled)
        } catch is CancellationError {
            // Cancellation surfaced directly is also acceptable.
        }
    }

    func testMalformedResponseThrowsDecodingError() async throws {
        let transport = MockTransport { request in
            (Data("not-json".utf8), httpResponse(request))
        }
        let client = APAPIClient(configuration: APFixtures.configuration(factory: factory), transport: transport, sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected decoding failure")
        } catch let error as APNetworkError {
            guard case .decoding = error else { return XCTFail("Unexpected error: \(error)") }
        }
    }

    func testOversizedResponseIsRejected() async throws {
        let transport = MockTransport { request in
            let large = Data(repeating: 0x20, count: 2_048)
            return (large, httpResponse(request))
        }
        let base = APFixtures.configuration(factory: factory)
        let config = APConfiguration(
            applicationID: base.applicationID,
            bundleIdentifier: base.bundleIdentifier,
            environment: base.environment,
            serverURL: base.serverURL,
            trustedSigningKeys: base.trustedSigningKeys,
            appVersion: base.appVersion,
            buildNumber: base.buildNumber,
            keychainService: base.keychainService,
            networkConfiguration: APNetworkConfiguration(maximumResponseBytes: 64),
            logging: base.logging
        )
        let client = APAPIClient(configuration: config, transport: transport, sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected failure")
        } catch let error as APNetworkError {
            XCTAssertEqual(error, .responseTooLarge)
        }
    }

    func testNonHTTPResponseFails() async throws {
        struct WeirdTransport: APHTTPTransport {
            func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
                throw APNetworkError.invalidResponse
            }
        }
        let config = APFixtures.configuration(factory: factory)
        let transport = APURLSessionTransport(configuration: config.networkConfiguration)
        XCTAssertNotNil(transport)
        let client = APAPIClient(configuration: config, transport: WeirdTransport(), sleeper: { _ in })
        do {
            _ = try await client.health()
            XCTFail("Expected failure")
        } catch let error as APNetworkError {
            XCTAssertEqual(error, .invalidResponse)
        }
    }

    func testRetryPolicyDelayCaps() {
        let policy = APRetryPolicy(maxAttempts: 5, baseDelaySeconds: 0.5, maximumDelaySeconds: 2)
        XCTAssertEqual(policy.delay(forAttempt: 1), 0)
        XCTAssertEqual(policy.delay(forAttempt: 2), 0.5)
        XCTAssertEqual(policy.delay(forAttempt: 3), 1.0)
        XCTAssertEqual(policy.delay(forAttempt: 4), 2.0)
        XCTAssertEqual(policy.delay(forAttempt: 10), 2.0)
    }

    func testNetworkManagerHealthCheck() async throws {
        let transport = MockTransport { request in
            try encodedResponse(request, APHealthResponse(status: "ok"))
        }
        let config = APFixtures.configuration(factory: factory)
        let manager = APNetworkManager(configuration: config, transport: transport, logger: APLogger(configuration: config.logging))
        let healthy = await manager.checkHealth()
        XCTAssertTrue(healthy)
    }
}

final class LockedCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    func increment() -> Int {
        lock.lock()
        defer { lock.unlock() }
        count += 1
        return count
    }

    var value: Int {
        lock.lock()
        defer { lock.unlock() }
        return count
    }
}
