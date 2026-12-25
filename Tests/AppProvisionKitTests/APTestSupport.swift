import Foundation
import CryptoKit
import XCTest
@testable import AppProvisionKit

// MARK: - Test doubles (used only in tests, never in production)

final class InMemorySecureStore: APSecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: Data] = [:]

    func data(forKey key: String) throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return values[key]
    }

    func set(_ data: Data, forKey key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        values[key] = data
    }

    func remove(forKey key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        values.removeValue(forKey: key)
    }
}

final class TestClock: APClock, @unchecked Sendable {
    private let lock = NSLock()
    private var current: Date

    init(_ start: Date = Date(timeIntervalSince1970: 1_800_000_000)) {
        self.current = start
    }

    func now() -> Date {
        lock.lock()
        defer { lock.unlock() }
        return current
    }

    func advance(_ seconds: TimeInterval) {
        lock.lock()
        current = current.addingTimeInterval(seconds)
        lock.unlock()
    }
}

final class MockTransport: APHTTPTransport, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    private let lock = NSLock()
    private var handler: Handler
    private var recorded: [URLRequest] = []

    init(_ handler: @escaping Handler) {
        self.handler = handler
    }

    func setHandler(_ handler: @escaping Handler) {
        lock.withLock { self.handler = handler }
    }

    func requests() -> [URLRequest] {
        lock.withLock { recorded }
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let current: Handler = lock.withLock {
            recorded.append(request)
            return handler
        }
        return try await current(request)
    }
}

// MARK: - Token factory

final class TestTokenFactory: @unchecked Sendable {
    let privateKey: P256.Signing.PrivateKey
    let keyID: String

    init(keyID: String = "k1") {
        self.privateKey = P256.Signing.PrivateKey()
        self.keyID = keyID
    }

    var publicKeyBase64: String {
        privateKey.publicKey.x963Representation.base64EncodedString()
    }

    private struct Header: Encodable {
        let alg: String
        let kid: String
        let typ: String
    }

    func sign(payloadData: Data) throws -> String {
        let header = Header(alg: "ES256", kid: keyID, typ: "JWT")
        let headerData = try JSONEncoder().encode(header)
        let headerPart = APBase64URL.encode(headerData)
        let payloadPart = APBase64URL.encode(payloadData)
        let signingInput = Data("\(headerPart).\(payloadPart)".utf8)
        let signature = try privateKey.signature(for: signingInput)
        let signaturePart = APBase64URL.encode(signature.rawRepresentation)
        return "\(headerPart).\(payloadPart).\(signaturePart)"
    }

    func policyToken(
        policy: APAccessPolicy,
        issuedAt: Date = Date(timeIntervalSince1970: 1_800_000_000),
        expiresAt: Date = Date(timeIntervalSince1970: 1_800_000_000 + 604_800)
    ) throws -> String {
        let claims = APPolicyTokenClaims(
            applicationID: policy.applicationID,
            environment: policy.environment,
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            policy: policy
        )
        return try sign(payloadData: APJSON.encoder.encode(claims))
    }

    func authorizationToken(
        applicationID: String = "ap_app_test",
        environment: APEnvironment = .production,
        authorizationID: String = "ap_aut_test",
        sessionID: String = "ap_ses_test",
        installationID: String? = "ap_inst_test",
        deviceBound: Bool = true,
        issuedAt: Date,
        expiresAt: Date,
        policyRevision: Int = 1,
        authorizationGeneration: Int = 1,
        keyID: String? = nil
    ) throws -> String {
        let claims = APAuthorizationClaims(
            applicationID: applicationID,
            environment: environment,
            authorizationID: authorizationID,
            sessionID: sessionID,
            installationID: installationID,
            deviceBound: deviceBound,
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            policyRevision: policyRevision,
            authorizationGeneration: authorizationGeneration
        )
        return try sign(payloadData: APJSON.encoder.encode(claims))
    }
}

// MARK: - Fixtures

enum APFixtures {
    static let baseDate = Date(timeIntervalSince1970: 1_800_000_000)

    static func policy(
        applicationID: String = "ap_app_test",
        environment: APEnvironment = .production,
        mode: APPolicyMode = .accessCodeRequired,
        provisioningEnabled: Bool = true,
        keepAuthorizedUsersAuthorized: Bool = true,
        allowNewAuthorizations: Bool = true,
        requireSessionRevalidation: Bool = false,
        minimumAppVersion: String? = nil,
        minimumBuildNumber: String? = nil,
        maxOffline: Int = 86_400,
        allowOffline: Bool = true,
        sessionDuration: Int = 3_600,
        revalidationInterval: Int = 3_600,
        deviceBindingRequired: Bool = true,
        allowedAccountIds: [String] = [],
        customMessage: String? = nil,
        maintenanceMessage: String? = nil,
        revision: Int = 1,
        authorizationGeneration: Int = 1
    ) -> APAccessPolicy {
        APAccessPolicy(
            applicationID: applicationID,
            environment: environment,
            mode: mode,
            provisioningEnabled: provisioningEnabled,
            keepAuthorizedUsersAuthorized: keepAuthorizedUsersAuthorized,
            allowNewAuthorizations: allowNewAuthorizations,
            requireSessionRevalidation: requireSessionRevalidation,
            minimumAppVersion: minimumAppVersion,
            minimumBuildNumber: minimumBuildNumber,
            maximumOfflineAuthorizationDurationSeconds: maxOffline,
            allowOfflineAuthorization: allowOffline,
            sessionDurationSeconds: sessionDuration,
            revalidationIntervalSeconds: revalidationInterval,
            deviceBindingRequired: deviceBindingRequired,
            allowedAccountIds: allowedAccountIds,
            customMessage: customMessage,
            maintenanceMessage: maintenanceMessage,
            revision: revision,
            authorizationGeneration: authorizationGeneration,
            updatedAt: baseDate
        )
    }

    static func configuration(
        factory: TestTokenFactory,
        environment: APEnvironment = .production,
        appVersion: String = "1.0.0",
        buildNumber: String = "10",
        allowsInsecureHTTP: Bool = false,
        serverURL: URL = URL(string: "https://provision.example.com")!,
        offlineEnabled: Bool = true,
        maximumOfflineDurationOverride: TimeInterval? = nil,
        revalidationIntervalOverride: TimeInterval? = nil,
        registersDeviceOnInitialize: Bool = false,
        accountIdentity: String? = nil,
        retryPolicy: APRetryPolicy = APRetryPolicy(maxAttempts: 1, baseDelaySeconds: 0)
    ) -> APConfiguration {
        APConfiguration(
            applicationID: "ap_app_test",
            bundleIdentifier: "com.example.test",
            environment: environment,
            serverURL: serverURL,
            trustedSigningKeys: [APTrustedSigningKey(keyID: factory.keyID, publicKeyBase64: factory.publicKeyBase64)],
            appVersion: appVersion,
            buildNumber: buildNumber,
            allowsInsecureHTTP: allowsInsecureHTTP,
            keychainService: "com.example.test.provisioning",
            offlineAuthorizationEnabled: offlineEnabled,
            maximumOfflineDurationOverride: maximumOfflineDurationOverride,
            revalidationIntervalOverride: revalidationIntervalOverride,
            networkConfiguration: APNetworkConfiguration(retryPolicy: retryPolicy),
            logging: APLogConfiguration(level: .disabled),
            accountIdentity: accountIdentity,
            registersDeviceOnInitialize: registersDeviceOnInitialize
        )
    }
}

// MARK: - Response helpers

func httpResponse(_ request: URLRequest, status: Int = 200) -> HTTPURLResponse {
    HTTPURLResponse(
        url: request.url!,
        statusCode: status,
        httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": "application/json"]
    )!
}

func jsonResponse(_ request: URLRequest, _ object: Any, status: Int = 200) throws -> (Data, HTTPURLResponse) {
    let data = try JSONSerialization.data(withJSONObject: object)
    return (data, httpResponse(request, status: status))
}

func encodedResponse<T: Encodable>(_ request: URLRequest, _ value: T, status: Int = 200) throws -> (Data, HTTPURLResponse) {
    let data = try APJSON.encoder.encode(value)
    return (data, httpResponse(request, status: status))
}

/// A configurable fake server for manager tests.
final class FakeProvisionServer: @unchecked Sendable {
    private let lock = NSLock()
    let factory: TestTokenFactory
    let clock: TestClock
    var policy: APAccessPolicy
    var policyToken: String
    var authorizeOnRedeem: Bool = true
    var redeemErrorCode: String?
    var redeemErrorMessage: String?
    var deviceRevoked: Bool = false
    var verifyStatus: String = "valid"
    var verifyMessage: String?
    var refreshStatus: String = "valid"
    var refreshMessage: String?
    var policyRequestCount = 0
    var snapshotRequestCount = 0
    /// When set, `/api/v1/snapshot` returns this envelope. When nil the endpoint returns 404 (legacy server).
    var snapshotEnvelope: APSnapshotEnvelope?
    var verifyRequestCount = 0
    var refreshRequestCount = 0
    var revokeRequestCount = 0
    var redeemRequestCount = 0
    var failPolicyWith: APNetworkError?
    var failVerifyWith: APNetworkError?
    var failRefreshWith: APNetworkError?
    var failRedeemWith: APNetworkError?
    var failRevokeWith: APNetworkError?
    var lastRedeemBody: APCodeRedeemPayload?
    var lastRedeemInstallationID: String?
    var tokenExpiresAt: Date
    var renewExpiresAt: Date

    init(factory: TestTokenFactory, clock: TestClock, policy: APAccessPolicy) throws {
        self.factory = factory
        self.clock = clock
        self.policy = policy
        self.policyToken = try factory.policyToken(policy: policy)
        self.tokenExpiresAt = clock.now().addingTimeInterval(3_600)
        self.renewExpiresAt = clock.now().addingTimeInterval(7_200)
    }

    func refreshPolicyToken() throws {
        policyToken = try factory.policyToken(policy: policy)
    }

    func transport() -> MockTransport {
        MockTransport { [self] request in
            return try await handle(request)
        }
    }

    func handle(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try lock.withLock {
            try handleLocked(request)
        }
    }

    private func handleLocked(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        let bodyData = request.httpBody
        switch path {
        case "/api/v1/health":
            return try encodedResponse(request, APHealthResponse(status: "ok", version: "1.0.0", time: "now", storage: "ok"))
        case "/api/v1/policy":
            policyRequestCount += 1
            if let fail = failPolicyWith { throw fail }
            return try encodedResponse(request, APPolicyResponse(policyToken: policyToken))
        case "/api/v1/snapshot":
            snapshotRequestCount += 1
            if let snapshotEnvelope {
                return try encodedResponse(request, snapshotEnvelope)
            }
            return try jsonResponse(request, ["error": ["code": "not_found", "message": "Not found"]], status: 404)
        case "/api/v1/devices/register":
            return try encodedResponse(request, APDeviceRegisterResponse(
                deviceId: "ap_inst_test",
                authorized: !deviceRevoked,
                revoked: deviceRevoked,
                authorizedAt: deviceRevoked ? nil : clock.now(),
                lastVerifiedAt: nil
            ))
        case "/api/v1/codes/redeem":
            redeemRequestCount += 1
            if let fail = failRedeemWith { throw fail }
            if let code = redeemErrorCode {
                return try jsonResponse(request, [
                    "error": ["code": code, "message": redeemErrorMessage ?? "Rejected"]
                ], status: 401)
            }
            let payload = try APJSON.decoder.decode(APCodeRedeemPayload.self, from: bodyData ?? Data())
            lastRedeemBody = payload
            lastRedeemInstallationID = payload.context.installationId
            let installationID = payload.context.installationId
            let token = try factory.authorizationToken(
                authorizationID: "ap_aut_redeemed",
                sessionID: "ap_ses_redeemed",
                installationID: installationID,
                issuedAt: clock.now(),
                expiresAt: tokenExpiresAt,
                policyRevision: policy.revision,
                authorizationGeneration: policy.authorizationGeneration
            )
            return try encodedResponse(request, APAuthorizationResponse(
                authorizationToken: token,
                authorizationId: "ap_aut_redeemed",
                sessionId: "ap_ses_redeemed",
                expiresAt: tokenExpiresAt,
                policyToken: policyToken,
                status: "authorized"
            ))
        case "/api/v1/sessions/verify":
            verifyRequestCount += 1
            if let fail = failVerifyWith { throw fail }
            let payload = try APJSON.decoder.decode(APSessionTokenPayload.self, from: bodyData ?? Data())
            let claims = try? APJSON.decoder.decode(APAuthorizationClaims.self, from: tokenPayloadData(payload.token))
            let status = verifyStatus
            var freshToken: String?
            if status == "valid", let claims {
                freshToken = try factory.authorizationToken(
                    applicationID: claims.applicationID,
                    environment: claims.environment,
                    authorizationID: claims.authorizationID,
                    sessionID: claims.sessionID,
                    installationID: claims.installationID,
                    deviceBound: claims.deviceBound,
                    issuedAt: clock.now(),
                    expiresAt: max(claims.expiresAt, clock.now().addingTimeInterval(600)),
                    policyRevision: policy.revision,
                    authorizationGeneration: policy.authorizationGeneration
                )
            }
            return try encodedResponse(request, APSessionStatusResponse(
                status: status,
                message: verifyMessage,
                authorizationToken: freshToken,
                authorizationId: claims?.authorizationID,
                sessionId: claims?.sessionID,
                expiresAt: status == "valid" ? clock.now().addingTimeInterval(3_600) : claims?.expiresAt,
                policyToken: policyToken,
                revalidateAfterSeconds: 3_600,
                minimumAppVersion: status == "version_restricted" ? policy.minimumAppVersion : nil,
                minimumBuildNumber: status == "version_restricted" ? policy.minimumBuildNumber : nil
            ))
        case "/api/v1/sessions/refresh":
            refreshRequestCount += 1
            if let fail = failRefreshWith { throw fail }
            let payload = try APJSON.decoder.decode(APSessionTokenPayload.self, from: bodyData ?? Data())
            let claims = try? APJSON.decoder.decode(APAuthorizationClaims.self, from: tokenPayloadData(payload.token))
            let status = refreshStatus
            var freshToken: String?
            if status == "valid", let claims {
                freshToken = try factory.authorizationToken(
                    applicationID: claims.applicationID,
                    environment: claims.environment,
                    authorizationID: claims.authorizationID,
                    sessionID: claims.sessionID,
                    installationID: claims.installationID,
                    deviceBound: claims.deviceBound,
                    issuedAt: clock.now(),
                    expiresAt: renewExpiresAt,
                    policyRevision: policy.revision,
                    authorizationGeneration: policy.authorizationGeneration
                )
            }
            return try encodedResponse(request, APSessionStatusResponse(
                status: status,
                message: refreshMessage,
                authorizationToken: freshToken,
                authorizationId: claims?.authorizationID,
                sessionId: claims?.sessionID,
                expiresAt: status == "valid" ? renewExpiresAt : nil,
                policyToken: policyToken,
                revalidateAfterSeconds: 3_600,
                minimumAppVersion: nil,
                minimumBuildNumber: nil
            ))
        case "/api/v1/sessions/revoke":
            revokeRequestCount += 1
            if let fail = failRevokeWith { throw fail }
            return try encodedResponse(request, APRevokeResponse(revoked: true, sessionId: "ap_ses_redeemed"))
        default:
            return try jsonResponse(request, ["error": ["code": "not_found", "message": "Not found"]], status: 404)
        }
    }

    private func tokenPayloadData(_ token: String) -> Data {
        let parts = token.split(separator: ".")
        guard parts.count == 3, let data = APBase64URL.decode(String(parts[1])) else { return Data() }
        return data
    }
}

extension XCTestCase {
    func assertAPError(
        _ expression: @autoclosure () throws -> Any,
        matches predicate: (APError) -> Bool,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        do {
            _ = try expression()
            XCTFail("Expected an APError to be thrown", file: file, line: line)
        } catch let error as APError {
            XCTAssertTrue(predicate(error), "Unexpected APError: \(error)", file: file, line: line)
        } catch {
            XCTFail("Unexpected error type: \(error)", file: file, line: line)
        }
    }

    func assertAPError(
        _ expression: @autoclosure () throws -> Any,
        equals expected: APError,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        do {
            _ = try expression()
            XCTFail("Expected an APError to be thrown", file: file, line: line)
        } catch let error as APError {
            XCTAssertEqual(error, expected, file: file, line: line)
        } catch {
            XCTFail("Unexpected error type: \(error)", file: file, line: line)
        }
    }
}
