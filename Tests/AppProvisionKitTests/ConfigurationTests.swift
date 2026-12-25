import XCTest
@testable import AppProvisionKit

final class ConfigurationTests: XCTestCase {
    private let factory = TestTokenFactory()

    func testValidConfigurationPassesValidation() throws {
        let config = APFixtures.configuration(factory: factory)
        XCTAssertNoThrow(try config.validate())
        XCTAssertEqual(config.sdkVersion, APCapabilities.sdkVersion)
        XCTAssertEqual(config.applicationIdentity.applicationID, "ap_app_test")
    }

    func testEmptyApplicationIDFails() {
        let config = APConfiguration(
            applicationID: "",
            bundleIdentifier: "com.example.test",
            environment: .production,
            serverURL: URL(string: "https://example.com")!,
            trustedSigningKeys: [APTrustedSigningKey(keyID: "k1", publicKeyBase64: factory.publicKeyBase64)],
            appVersion: "1.0",
            buildNumber: "1"
        )
        assertAPError(try config.validate(), equals: .configuration(.missingApplicationID))
    }

    func testInvalidApplicationIDCharactersFail() {
        let config = APConfiguration(
            applicationID: "bad id!",
            bundleIdentifier: "com.example.test",
            environment: .production,
            serverURL: URL(string: "https://example.com")!,
            trustedSigningKeys: [APTrustedSigningKey(keyID: "k1", publicKeyBase64: factory.publicKeyBase64)],
            appVersion: "1.0",
            buildNumber: "1"
        )
        assertAPError(try config.validate(), equals: .configuration(.invalidApplicationID))
    }

    func testEmptyBundleIdentifierFails() {
        let config = APConfiguration(
            applicationID: "ap_app_test",
            bundleIdentifier: "  ",
            environment: .production,
            serverURL: URL(string: "https://example.com")!,
            trustedSigningKeys: [APTrustedSigningKey(keyID: "k1", publicKeyBase64: factory.publicKeyBase64)],
            appVersion: "1.0",
            buildNumber: "1"
        )
        assertAPError(try config.validate(), equals: .configuration(.missingBundleIdentifier))
    }

    func testHTTPRejectedInProductionEvenWithFlag() {
        let config = APFixtures.configuration(
            factory: factory,
            environment: .production,
            allowsInsecureHTTP: true,
            serverURL: URL(string: "http://localhost:3000")!
        )
        assertAPError(try config.validate(), equals: .configuration(.insecureServerURL))
    }

    func testHTTPRejectedInDevelopmentWithoutFlag() {
        let config = APFixtures.configuration(
            factory: factory,
            environment: .development,
            allowsInsecureHTTP: false,
            serverURL: URL(string: "http://localhost:3000")!
        )
        assertAPError(try config.validate(), equals: .configuration(.insecureServerURL))
    }

    func testHTTPAllowedInDevelopmentWithFlag() throws {
        let config = APFixtures.configuration(
            factory: factory,
            environment: .development,
            allowsInsecureHTTP: true,
            serverURL: URL(string: "http://localhost:3000")!
        )
        XCTAssertNoThrow(try config.validate())
    }

    func testMissingSigningKeyFails() {
        let config = APConfiguration(
            applicationID: "ap_app_test",
            bundleIdentifier: "com.example.test",
            environment: .production,
            serverURL: URL(string: "https://example.com")!,
            trustedSigningKeys: [],
            appVersion: "1.0",
            buildNumber: "1"
        )
        assertAPError(try config.validate(), equals: .configuration(.missingSigningKey))
    }

    func testInvalidSigningKeyFails() {
        let config = APConfiguration(
            applicationID: "ap_app_test",
            bundleIdentifier: "com.example.test",
            environment: .production,
            serverURL: URL(string: "https://example.com")!,
            trustedSigningKeys: [APTrustedSigningKey(keyID: "k1", publicKeyBase64: "not-a-key")],
            appVersion: "1.0",
            buildNumber: "1"
        )
        assertAPError(try config.validate(), equals: .configuration(.invalidSigningKey("k1")))
    }

    func testInvalidOfflineOverrideFails() {
        let config = APFixtures.configuration(factory: factory, maximumOfflineDurationOverride: -1)
        assertAPError(try config.validate(), equals: .configuration(.invalidOfflineDuration))
    }

    func testInvalidRevalidationOverrideFails() {
        let config = APFixtures.configuration(factory: factory, revalidationIntervalOverride: 0)
        assertAPError(try config.validate(), equals: .configuration(.invalidRevalidationInterval))
    }

    func testManagerReturnsConfigurationErrorForInvalidConfiguration() async {
        let config = APFixtures.configuration(
            factory: factory,
            environment: .production,
            serverURL: URL(string: "http://insecure.example.com")!
        )
        let manager = APProvisionManager(
            configuration: config,
            transport: MockTransport { _ in throw APNetworkError.transport("should not be called") },
            secureStore: InMemorySecureStore(),
            clock: TestClock(),
            sleeper: nil
        )
        let state = await manager.initialize()
        XCTAssertEqual(state, .configurationError)
        let summary = await manager.currentSummary
        XCTAssertEqual(summary.state, .configurationError)
    }

    func testEnvironmentCodableRoundTrip() throws {
        for environment in APEnvironment.allCases {
            let data = try APJSON.encoder.encode(environment)
            let decoded = try APJSON.decoder.decode(APEnvironment.self, from: data)
            XCTAssertEqual(decoded, environment)
        }
    }

    func testRequestBuilderSetsVersionedHeadersAndQuery() throws {
        let config = APFixtures.configuration(factory: factory)
        let builder = APRequestBuilder(configuration: config)
        let context = APContextPayload(
            applicationID: "ap_app_test",
            environment: .production,
            bundleIdentifier: "com.example.test",
            appVersion: "1.0.0",
            buildNumber: "10",
            sdkVersion: APCapabilities.sdkVersion,
            installationID: "ap_inst_abc",
            accountID: nil,
            requestID: "req-1"
        )
        let request = try builder.request(.policy, queryItems: context.queryItems, requestID: "req-1")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-AP-Application-ID"), "ap_app_test")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-AP-Environment"), "production")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-AP-SDK-Version"), APCapabilities.sdkVersion)
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-AP-Request-ID"), "req-1")
        let url = try XCTUnwrap(request.url)
        let components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        let items = components.queryItems ?? []
        XCTAssertTrue(items.contains(URLQueryItem(name: "applicationId", value: "ap_app_test")))
        XCTAssertTrue(items.contains(URLQueryItem(name: "installationId", value: "ap_inst_abc")))
        XCTAssertEqual(components.path, "/api/v1/policy")
    }
}
