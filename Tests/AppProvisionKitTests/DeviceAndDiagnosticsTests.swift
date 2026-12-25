import XCTest
import CryptoKit
@testable import AppProvisionKit

private struct FailingProbeStore: APSecureStore {
    struct ProbeFailure: Error {}
    func data(forKey key: String) throws -> Data? { throw ProbeFailure() }
    func set(_ data: Data, forKey key: String) throws { throw ProbeFailure() }
    func remove(forKey key: String) throws { throw ProbeFailure() }
}

private func signSnapshot(_ snapshot: APApplicationSnapshot, factory: TestTokenFactory) throws -> String {
    let payload = try APJSON.encoder.encode(snapshot)
    return try factory.sign(payloadData: payload)
}

private func signedEnvelope(_ snapshot: APApplicationSnapshot, factory: TestTokenFactory) throws -> APSnapshotEnvelope {
    let token = try signSnapshot(snapshot, factory: factory)
    return APSnapshotEnvelope(snapshotToken: token, snapshotRevision: snapshot.snapshotRevision, issuedAt: snapshot.issuedAt, expiresAt: snapshot.expiresAt, snapshot: snapshot)
}

private func makeContext(_ configuration: APConfiguration, installationID: String = "ap_inst_test") -> APContextPayload {
    APContextPayload(
        applicationID: configuration.applicationID,
        environment: configuration.environment,
        bundleIdentifier: configuration.bundleIdentifier,
        appVersion: configuration.appVersion,
        buildNumber: configuration.buildNumber,
        sdkVersion: configuration.sdkVersion,
        installationID: installationID
    )
}

final class DeviceAndDiagnosticsTests: XCTestCase {
    private let now = APFixtures.baseDate

    // MARK: - Proof of possession

    func testProofOfPossessionSigningInputMatchesServerFormat() {
        let input = APProofOfPossessionManager.signingInput(
            challengeID: "ap_chl_abc123",
            nonce: "nonce-value",
            applicationID: "ap_app_test",
            environment: .production,
            installationID: "ap_inst_test",
            purpose: "sensitive_operation"
        )
        XCTAssertEqual(input, "apk-pop-v1|ap_chl_abc123|nonce-value|ap_app_test|production|ap_inst_test|sensitive_operation")

        let challenge = APChallenge(challengeId: "ap_chl_abc123", nonce: "nonce-value", purpose: "sensitive_operation", expiresAt: now.addingTimeInterval(120), algorithm: "ES256", signingInputTemplate: nil)
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        XCTAssertEqual(
            APProofOfPossessionManager.signingInput(challenge: challenge, context: makeContext(configuration)),
            input
        )
    }

    func testDeviceKeyManagerGeneratesSpkiKeyAndSignsVerifiably() async throws {
        let keyManager = APDeviceKeyManager(store: InMemorySecureStore(), keyTag: "test.pop")
        let missing = await keyManager.existingPublicKeyBase64()
        XCTAssertNil(missing)
        let publicKeyBase64 = try await keyManager.publicKeyBase64()
        let spki = try XCTUnwrap(Data(base64Encoded: publicKeyBase64))
        XCTAssertEqual(spki.count, 91)
        XCTAssertEqual(Array(spki.prefix(4)), [0x30, 0x59, 0x30, 0x13])
        let publicKey = try P256.Signing.PublicKey(derRepresentation: spki)
        let message = Data("apk-pop-v1|challenge|payload".utf8)
        let signatureData = try await keyManager.sign(message)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: signatureData)
        XCTAssertTrue(publicKey.isValidSignature(signature, for: message))
        let tampered = Data("apk-pop-v1|challenge|other".utf8)
        XCTAssertFalse(publicKey.isValidSignature(signature, for: tampered))

        // The key is stable until deleted.
        let again = try await keyManager.publicKeyBase64()
        XCTAssertEqual(again, publicKeyBase64)
        let existing = await keyManager.existingPublicKeyBase64()
        XCTAssertEqual(existing, publicKeyBase64)
        let hardwareBacked = await keyManager.hardwareBacked
        if hardwareBacked {
            XCTAssertTrue(APDeviceKeyManager.secureEnclaveAvailable)
        }
        let description = await keyManager.keyDescription()
        XCTAssertTrue(description.contains("P-256"))
        XCTAssertFalse(description.contains(publicKeyBase64))

        try await keyManager.deleteKey()
        let afterDelete = await keyManager.existingPublicKeyBase64()
        XCTAssertNil(afterDelete)
    }

    func testProofOfPossessionChallengeResponseFlowVerifiesSignature() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let keyManager = APDeviceKeyManager(store: InMemorySecureStore(), keyTag: "test.flow")
        let context = makeContext(configuration)
        let challengeID = "ap_chl_test1"
        let nonce = "nonce-test-value"
        let purpose = "sensitive_operation"
        let challenge = APChallenge(
            challengeId: challengeID,
            nonce: nonce,
            purpose: purpose,
            expiresAt: now.addingTimeInterval(120),
            algorithm: "ES256",
            signingInputTemplate: APProofOfPossessionManager.signingInput(challengeID: challengeID, nonce: nonce, applicationID: context.applicationId, environment: context.environment, installationID: context.installationId, purpose: purpose)
        )
        let transport = MockTransport { request in
            let path = request.url?.path ?? ""
            if path == "/api/v1/devices/challenge" {
                let body = try APJSON.decoder.decode(APDeviceChallengeRequest.self, from: request.httpBody ?? Data())
                XCTAssertEqual(body.purpose, purpose)
                XCTAssertEqual(body.context.installationId, context.installationId)
                return try encodedResponse(request, challenge)
            }
            if path == "/api/v1/devices/verify" {
                let body = try APJSON.decoder.decode(APDeviceChallengeVerifyRequest.self, from: request.httpBody ?? Data())
                XCTAssertEqual(body.challengeId, challengeID)
                let publicKeyBase64 = try await keyManager.publicKeyBase64()
                let publicKey = try P256.Signing.PublicKey(derRepresentation: XCTUnwrap(Data(base64Encoded: publicKeyBase64)))
                let signature = try P256.Signing.ECDSASignature(derRepresentation: XCTUnwrap(Data(base64Encoded: body.signature)))
                let input = APProofOfPossessionManager.signingInput(challenge: challenge, context: context)
                XCTAssertTrue(publicKey.isValidSignature(signature, for: Data(input.utf8)))
                let response = APChallengeResponse(
                    verified: true,
                    challengeId: challengeID,
                    deviceId: "ap_inst_test",
                    trustState: .posVerified,
                    verifiedAt: clock.now(),
                    proofToken: "ap-pop-token",
                    expiresAt: clock.now().addingTimeInterval(300)
                )
                return try encodedResponse(request, response)
            }
            return try jsonResponse(request, ["error": ["code": "not_found", "message": "Not found"]], status: 404)
        }
        let client = APAPIClient(configuration: configuration, transport: transport)
        let pop = APProofOfPossessionManager(configuration: configuration, keyManager: keyManager, apiClient: client, clock: clock)
        let response = try await pop.verify(context: context, purpose: purpose)
        XCTAssertTrue(response.verified)
        XCTAssertEqual(response.trustState, .posVerified)
        XCTAssertEqual(response.challengeId, challengeID)
        XCTAssertEqual(response.proofToken, "ap-pop-token")

        // Expired challenges are rejected locally before any signature is sent.
        let expiredChallenge = APChallenge(challengeId: "ap_chl_old", nonce: "old", purpose: purpose, expiresAt: now.addingTimeInterval(-1), algorithm: "ES256", signingInputTemplate: nil)
        do {
            _ = try await pop.signChallenge(expiredChallenge, context: context)
            XCTFail("Expected an expired challenge error")
        } catch let error as APError {
            XCTAssertEqual(error, .security(.tokenExpired))
        }
        let wrongAlgorithm = APChallenge(challengeId: "ap_chl_alg", nonce: "n", purpose: purpose, expiresAt: now.addingTimeInterval(120), algorithm: "RS256", signingInputTemplate: nil)
        do {
            _ = try await pop.signChallenge(wrongAlgorithm, context: context)
            XCTFail("Expected an unsupported algorithm error")
        } catch let error as APError {
            XCTAssertEqual(error, .security(.unsupportedAlgorithm("RS256")))
        }
    }

    func testDeviceTrustManagerRegistersPublicKeyAndTracksTrustState() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let store = InMemorySecureStore()
        let context = makeContext(configuration)
        final class Box: @unchecked Sendable {
            var revoked = false
            var lastPublicKeyBase64: String?
        }
        let box = Box()
        let transport = MockTransport { request in
            let path = request.url?.path ?? ""
            if path == "/api/v1/devices/register" {
                let body = try APJSON.decoder.decode(APDeviceRegisterPayload.self, from: request.httpBody ?? Data())
                box.lastPublicKeyBase64 = body.publicKey
                XCTAssertNotNil(body.publicKey)
                let response = APDeviceRegisterResponse(deviceId: "ap_inst_test", authorized: !box.revoked, revoked: box.revoked, authorizedAt: box.revoked ? nil : clock.now(), lastVerifiedAt: clock.now())
                return try encodedResponse(request, response)
            }
            if path == "/api/v1/devices/challenge" {
                let challenge = APChallenge(challengeId: "ap_chl_trust", nonce: "nonce-trust", purpose: "proof_of_possession", expiresAt: clock.now().addingTimeInterval(120), algorithm: "ES256", signingInputTemplate: nil)
                return try encodedResponse(request, challenge)
            }
            if path == "/api/v1/devices/verify" {
                let response = APChallengeResponse(verified: true, challengeId: "ap_chl_trust", deviceId: "ap_inst_test", trustState: .posVerified, verifiedAt: clock.now(), proofToken: "proof", expiresAt: clock.now().addingTimeInterval(300))
                return try encodedResponse(request, response)
            }
            return try jsonResponse(request, ["error": ["code": "not_found", "message": "Not found"]], status: 404)
        }
        let client = APAPIClient(configuration: configuration, transport: transport)
        let manager = APDeviceTrustManager(configuration: configuration, apiClient: client, secureStore: store, clock: clock)
        let initialTrust = await manager.trustState
        XCTAssertEqual(initialTrust, .unverified)
        let registration = try await manager.register(context: context, platform: "ios", osVersion: "18.0")
        XCTAssertFalse(registration.revoked)
        let afterRegister = await manager.trustState
        XCTAssertEqual(afterRegister, .unverified)
        XCTAssertNotNil(box.lastPublicKeyBase64)
        let spkiData = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(box.lastPublicKeyBase64)))
        XCTAssertNoThrow(try P256.Signing.PublicKey(derRepresentation: spkiData))

        let verified = try await manager.verifyProofOfPossession(context: context)
        XCTAssertTrue(verified.verified)
        let afterVerify = await manager.trustState
        XCTAssertEqual(afterVerify, .posVerified)
        let publicKey = try await manager.publicKeyBase64()
        XCTAssertEqual(publicKey, box.lastPublicKeyBase64)

        try await manager.reset()
        let afterReset = await manager.trustState
        XCTAssertEqual(afterReset, .unverified)

        box.revoked = true
        let revokedRegistration = try await manager.register(context: context)
        XCTAssertTrue(revokedRegistration.revoked)
        let afterRevoked = await manager.trustState
        XCTAssertEqual(afterRevoked, .revoked)
    }

    // MARK: - Access requests client flow

    func testAccessRequestManagerStoresTokenSendsHeaderAndClaims() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let context = makeContext(configuration)
        let store = InMemorySecureStore()
        let transport = MockTransport { request in
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? ""
            switch (method, path) {
            case ("POST", "/api/v1/access-requests"):
                let body = try APJSON.decoder.decode(APAccessRequestPayload.self, from: request.httpBody ?? Data())
                XCTAssertEqual(body.reason, "Testing the beta")
                XCTAssertEqual(body.context.installationId, context.installationId)
                let receipt = APAccessRequestReceipt(requestId: "ap_req_1", status: .pending, requestToken: "reqtok_secret", createdAt: clock.now(), message: "submitted")
                return try encodedResponse(request, receipt)
            case ("GET", "/api/v1/access-requests/ap_req_1"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-ap-request-token"), "reqtok_secret")
                return try encodedResponse(request, APAccessRequest(requestId: "ap_req_1", status: .approved, message: "approved", approvalExpiresAt: clock.now().addingTimeInterval(600), createdAt: clock.now()))
            case ("POST", "/api/v1/access-requests/ap_req_1/claim"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-ap-request-token"), "reqtok_secret")
                let body = try APJSON.decoder.decode(APSessionTokenContextPayload.self, from: request.httpBody ?? Data())
                XCTAssertEqual(body.context.installationId, context.installationId)
                return try encodedResponse(request, APAuthorizationResponse(authorizationToken: "auth-token", authorizationId: "ap_aut_1", sessionId: "ap_ses_1", expiresAt: clock.now().addingTimeInterval(600), policyToken: "policy-token", status: "authorized"))
            case ("POST", "/api/v1/access-requests"):
                return try jsonResponse(request, ["error": ["code": "unexpected", "message": "unexpected"]], status: 500)
            case ("POST", "/api/v1/access-requests/ap_req_2"):
                return try jsonResponse(request, ["error": ["code": "unexpected", "message": "unexpected"]], status: 500)
            case ("POST", "/api/v1/access-requests/ap_req_2/claim"), ("GET", "/api/v1/access-requests/ap_req_2"):
                return try jsonResponse(request, ["error": ["code": "unexpected", "message": "unexpected"]], status: 500)
            default:
                if method == "DELETE" && path == "/api/v1/access-requests/ap_req_2" {
                    XCTAssertEqual(request.value(forHTTPHeaderField: "x-ap-request-token"), "reqtok_cancel")
                    return try encodedResponse(request, APAccessRequest(requestId: "ap_req_2", status: .cancelled))
                }
                return try jsonResponse(request, ["error": ["code": "not_found", "message": "Not found"]], status: 404)
            }
        }
        let client = APAPIClient(configuration: configuration, transport: transport)
        let manager = APAccessRequestManager(configuration: configuration, apiClient: client, store: store, clock: clock)
        let submitted = try await manager.submit(context: context, reason: "Testing the beta")
        XCTAssertEqual(submitted.requestID, "ap_req_1")
        XCTAssertEqual(submitted.status, .pending)
        XCTAssertEqual(submitted.requestToken, "reqtok_secret")
        let storedRequestToken = await manager.requestToken(for: "ap_req_1")
        XCTAssertEqual(storedRequestToken, "reqtok_secret")

        let polled = try await manager.status(requestID: "ap_req_1", context: context)
        XCTAssertEqual(polled.status, .approved)
        let pollResult = try await manager.poll(requestID: "ap_req_1", context: context)
        XCTAssertEqual(pollResult.status, .approved)
        XCTAssertFalse(pollResult.isAuthorized)

        let claimed = try await manager.claim(requestID: "ap_req_1", context: context)
        XCTAssertEqual(claimed.status, .completed)
        XCTAssertTrue(claimed.isAuthorized)
        XCTAssertEqual(claimed.authorizationID, "ap_aut_1")
        XCTAssertEqual(claimed.sessionID, "ap_ses_1")
        XCTAssertEqual(claimed.authorizationToken, "auth-token")
        let tokenAfterClaim = await manager.requestToken(for: "ap_req_1")
        XCTAssertNil(tokenAfterClaim)

        // Cancellation path uses the DELETE endpoint and the stored token.
        _ = try? store.set(Data("reqtok_cancel".utf8), forKey: "access_request_token_ap_req_2")
        let cancelled = try await manager.cancel(requestID: "ap_req_2", context: context)
        XCTAssertEqual(cancelled.status, .cancelled)
        await manager.forget(requestID: "ap_req_2")
        let forgotten = await manager.requestToken(for: "ap_req_2")
        XCTAssertNil(forgotten)

        let requests = transport.requests()
        XCTAssertTrue(requests.contains { $0.url?.path == "/api/v1/access-requests/ap_req_1/claim" && $0.value(forHTTPHeaderField: "x-ap-request-token") == "reqtok_secret" })
    }


    func testAccessRequestManagerPolicyAndAvailabilityErrors() async throws {
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let context = makeContext(configuration)
        let store = InMemorySecureStore()
        let unavailable = APAccessRequestManager(configuration: configuration, apiClient: nil, store: store, clock: TestClock(now))
        do {
            _ = try await unavailable.submit(context: context)
            XCTFail("Expected an unavailable error")
        } catch let error as APError {
            guard case .authorization(.serverRejected(let code, _)) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(code, "access_requests_unavailable")
        }
        let disabled = APAccessRequestManager(configuration: configuration, apiClient: nil, store: store, policy: APAccessRequestPolicy(allowsSubmission: false), clock: TestClock(now))
        do {
            _ = try await disabled.submit(context: context)
            XCTFail("Expected a disabled error")
        } catch let error as APError {
            guard case .authorization(.serverRejected(let code, _)) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(code, "access_request_submission_disabled")
        }
        do {
            _ = try await unavailable.status(requestID: "ap_req_missing", context: context)
            XCTFail("Expected a missing token error")
        } catch let error as APError {
            guard case .authorization(.serverRejected(let code, _)) = error else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(code, "missing_request_token")
        }
    }

    // MARK: - Snapshots

    func testSnapshotValidatorVerifiesSignedTokenAndRejectsMismatchesAndTampering() throws {
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let snapshot = makeTestSnapshot(issuedAt: now, expiresAt: now.addingTimeInterval(300), revision: "rev-1")
        let validator = try APSnapshotValidator(configuration: configuration)
        let token = try signSnapshot(snapshot, factory: factory)
        let verified = try validator.verify(snapshotToken: token, configuration: configuration, now: now)
        XCTAssertEqual(verified.snapshotRevision, "rev-1")
        XCTAssertEqual(verified.applicationID, "ap_app_test")
        XCTAssertEqual(verified.environment, .production)
        XCTAssertFalse(verified.hasAuthorizedSection)

        var tampered = String(token.dropLast())
        tampered += token.hasSuffix("A") ? "B" : "A"
        XCTAssertThrowsError(try validator.verify(snapshotToken: tampered, configuration: configuration, now: now))

        let expired = makeTestSnapshot(issuedAt: now.addingTimeInterval(-600), expiresAt: now.addingTimeInterval(-1), revision: "rev-old")
        let expiredToken = try signSnapshot(expired, factory: factory)
        XCTAssertThrowsError(try validator.verify(snapshotToken: expiredToken, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .snapshot(.expired) = apError else {
                return XCTFail("Expected expired snapshot error, got \(error)")
            }
        }

        let future = makeTestSnapshot(issuedAt: now.addingTimeInterval(600), expiresAt: now.addingTimeInterval(900), revision: "rev-future")
        let futureToken = try signSnapshot(future, factory: factory)
        XCTAssertThrowsError(try validator.verify(snapshotToken: futureToken, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .snapshot(.notYetValid) = apError else {
                return XCTFail("Expected not-yet-valid snapshot error, got \(error)")
            }
        }

        let wrongEnvironment = makeTestSnapshot(environment: .beta, issuedAt: now, expiresAt: now.addingTimeInterval(300), revision: "rev-beta")
        let wrongEnvironmentToken = try signSnapshot(wrongEnvironment, factory: factory)
        XCTAssertThrowsError(try validator.verify(snapshotToken: wrongEnvironmentToken, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .snapshot(.environmentMismatch) = apError else {
                return XCTFail("Expected environment mismatch, got \(error)")
            }
        }

        let wrongApplication = makeTestSnapshot(applicationID: "ap_app_other", issuedAt: now, expiresAt: now.addingTimeInterval(300), revision: "rev-app")
        let wrongApplicationToken = try signSnapshot(wrongApplication, factory: factory)
        XCTAssertThrowsError(try validator.verify(snapshotToken: wrongApplicationToken, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .snapshot(.applicationMismatch) = apError else {
                return XCTFail("Expected application mismatch, got \(error)")
            }
        }

        let wrongType = APApplicationSnapshot(typ: "ap-other", applicationID: "ap_app_test", environment: .production, issuedAt: now, expiresAt: now.addingTimeInterval(300), snapshotRevision: "rev-type", publicState: snapshot.publicState, authorized: nil)
        let wrongTypeToken = try signSnapshot(wrongType, factory: factory)
        XCTAssertThrowsError(try validator.verify(snapshotToken: wrongTypeToken, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .snapshot(.unsupportedType) = apError else {
                return XCTFail("Expected unsupported type, got \(error)")
            }
        }

        // A token signed by an unknown key is rejected.
        let stranger = TestTokenFactory(keyID: "k1")
        XCTAssertNotEqual(stranger.publicKeyBase64, factory.publicKeyBase64)
        let strangerToken = try signSnapshot(snapshot, factory: stranger)
        XCTAssertThrowsError(try validator.verify(snapshotToken: strangerToken, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .security(.missingSigningKey("k1")) = apError else {
                return XCTFail("Expected missing signing key, got \(error)")
            }
        }

        // Envelope verification: the signed token is authoritative.
        let envelope = try signedEnvelope(snapshot, factory: factory)
        let fromEnvelope = try validator.verify(envelope: envelope, configuration: configuration, now: now)
        XCTAssertEqual(fromEnvelope.snapshotRevision, "rev-1")
        let mismatchedEnvelope = APSnapshotEnvelope(snapshotToken: envelope.snapshotToken, snapshotRevision: "rev-other", issuedAt: envelope.issuedAt, expiresAt: envelope.expiresAt, snapshot: envelope.snapshot)
        XCTAssertThrowsError(try validator.verify(envelope: mismatchedEnvelope, configuration: configuration, now: now)) { error in
            guard let apError = error as? APError, case .snapshot(.revisionMismatch) = apError else {
                return XCTFail("Expected revision mismatch, got \(error)")
            }
        }
    }

    func testSnapshotStateManagerRejectsStaleAndSupersededSnapshots() async throws {
        let store = InMemorySecureStore()
        let clock = TestClock(now)
        let state = APApplicationStateManager(store: store, clock: clock)
        let first = makeTestSnapshot(issuedAt: now, expiresAt: now.addingTimeInterval(300), revision: "r1")
        try await state.apply(first, snapshotToken: "token-1", verifiedAt: now)
        let appliedRevision = await state.revision
        XCTAssertEqual(appliedRevision, APSnapshotRevision("r1"))

        let stale = makeTestSnapshot(issuedAt: now.addingTimeInterval(-60), expiresAt: now.addingTimeInterval(300), revision: "r0")
        do {
            _ = try await state.apply(stale)
            XCTFail("Expected stale snapshot rejection")
        } catch let error as APError {
            guard case .snapshot(.staleSnapshot) = error else { return XCTFail("Unexpected error: \(error)") }
        }

        let feature = APFeatureFlagSnapshot(value: .bool(true), type: "boolean", revision: 1, source: "rule")
        let newer = makeTestSnapshot(issuedAt: now.addingTimeInterval(10), expiresAt: now.addingTimeInterval(300), revision: "r2", features: ["new.search.engine": feature])
        try await state.apply(newer)
        let updated = await state.currentSnapshot
        XCTAssertEqual(updated?.snapshotRevision, "r2")
        XCTAssertEqual(updated?.publicState.features["new.search.engine"], feature)

        let revocation = makeTestSnapshot(issuedAt: now.addingTimeInterval(100), expiresAt: now.addingTimeInterval(400), revision: "r3", authorizationError: "revoked")
        try await state.apply(revocation)
        let revocationTime = await state.lastRevocationAt
        XCTAssertEqual(revocationTime, now.addingTimeInterval(100))
        XCTAssertTrue(APApplicationStateManager.indicatesRevocation(revocation))
        XCTAssertFalse(APApplicationStateManager.indicatesRevocation(newer))

        let olderThanRevocation = makeTestSnapshot(issuedAt: now.addingTimeInterval(50), expiresAt: now.addingTimeInterval(400), revision: "r4")
        do {
            _ = try await state.apply(olderThanRevocation)
            XCTFail("Expected superseded snapshot rejection")
        } catch let error as APError {
            guard case .snapshot(.supersededByRevocation) = error else { return XCTFail("Unexpected error: \(error)") }
        }

        // Cached snapshot state survives a new manager and keeps the revocation guard.
        let restored = APApplicationStateManager(store: store, clock: clock)
        let cached = await restored.loadCachedSnapshot()
        XCTAssertEqual(cached?.snapshotRevision, "r3")
        let restoredRevocationTime = await restored.lastRevocationAt
        XCTAssertEqual(restoredRevocationTime, now.addingTimeInterval(100))
        do {
            _ = try await restored.apply(olderThanRevocation)
            XCTFail("Expected superseded snapshot rejection after cache restore")
        } catch let error as APError {
            guard case .snapshot(.supersededByRevocation) = error else { return XCTFail("Unexpected error: \(error)") }
        }

        await state.clear()
        let afterClear = await state.currentSnapshot
        XCTAssertNil(afterClear)
    }

    func testApplyVerifiedRejectsOlderEnvelopeAfterNewerSnapshot() async throws {
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let validator = try APSnapshotValidator(configuration: configuration)
        let store = InMemorySecureStore()
        let state = APApplicationStateManager(store: store, clock: TestClock(now))
        let newerSnapshot = makeTestSnapshot(issuedAt: now, expiresAt: now.addingTimeInterval(300), revision: "rev-new")
        try await state.apply(newerSnapshot, snapshotToken: "t-new", verifiedAt: now)
        let olderSnapshot = makeTestSnapshot(issuedAt: now.addingTimeInterval(-30), expiresAt: now.addingTimeInterval(270), revision: "rev-old")
        let olderEnvelope = try signedEnvelope(olderSnapshot, factory: factory)
        do {
            _ = try await state.applyVerified(envelope: olderEnvelope, validator: validator, configuration: configuration, now: now)
            XCTFail("Expected stale snapshot rejection")
        } catch let error as APError {
            guard case .snapshot(.staleSnapshot) = error else { return XCTFail("Unexpected error: \(error)") }
        }
        let newerEnvelope = try signedEnvelope(makeTestSnapshot(issuedAt: now.addingTimeInterval(10), expiresAt: now.addingTimeInterval(300), revision: "rev-next"), factory: factory)
        let applied = try await state.applyVerified(envelope: newerEnvelope, validator: validator, configuration: configuration, now: now)
        XCTAssertEqual(applied.snapshotRevision, "rev-next")
    }

    // MARK: - Manager integration

    func testInitializeAppliesSignedSnapshotAndPublishesEvents() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let feature = APFeatureFlagSnapshot(value: .bool(true), type: "boolean", revision: 2, source: "rule")
        let announcement = APAnnouncement(id: "a1", title: "Welcome", message: "Hello", priority: .high, expiresAt: now.addingTimeInterval(3600))
        let snapshot = makeTestSnapshot(
            issuedAt: now,
            expiresAt: now.addingTimeInterval(300),
            revision: "rev-snap-1",
            announcements: [announcement],
            features: ["new.search.engine": feature],
            configuration: APConfigurationSnapshot(revision: 2, values: ["refresh.interval": .int(120), "search": .object(["maximumResults": .int(50), "semanticSearchEnabled": .bool(true)])])
        )
        server.snapshotEnvelope = try signedEnvelope(snapshot, factory: factory)
        let store = InMemorySecureStore()
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: store, clock: clock, sleeper: nil)
        let subscription = manager.events.subscribe()
        let collector = Task { () -> [APEvent] in
            var seen: [APEvent] = []
            for await event in subscription {
                seen.append(event)
                if case .announcementsUpdated = event { break }
            }
            return seen
        }
        let state = await manager.initialize()
        let seen = await collector.value
        subscription.cancel()

        XCTAssertEqual(state, .authorizationRequired)
        XCTAssertTrue(seen.contains { if case .accessStateChanged(.initializing) = $0 { return true } else { return false } })
        XCTAssertTrue(seen.contains { if case .accessStateChanged(.authorizationRequired) = $0 { return true } else { return false } })
        XCTAssertTrue(seen.contains { if case .snapshotUpdated(let revision) = $0 { return revision.value == "rev-snap-1" } else { return false } })
        XCTAssertTrue(seen.contains { if case .featureFlagsUpdated = $0 { return true } else { return false } })
        XCTAssertTrue(seen.contains { if case .remoteConfigurationUpdated = $0 { return true } else { return false } })
        XCTAssertEqual(server.snapshotRequestCount, 1)

        let searchEnabled = await manager.features.isEnabled("new.search.engine", default: false)
        XCTAssertTrue(searchEnabled)
        let interval = await manager.remoteConfiguration.integer("refresh.interval", default: 60)
        XCTAssertEqual(interval, 120)
        let decoded = await manager.remoteConfiguration.decode("search", as: TestSearchSettings.self, default: TestSearchSettings(maximumResults: 5, semanticSearchEnabled: false))
        XCTAssertEqual(decoded, TestSearchSettings(maximumResults: 50, semanticSearchEnabled: true))
        let announcementIDs = await manager.announcements.active.map { $0.id }
        XCTAssertEqual(announcementIDs, ["a1"])
        let revision = await manager.state.revision
        XCTAssertEqual(revision, APSnapshotRevision("rev-snap-1"))
        let capabilitiesBefore = await manager.hasCapability(.cloudSync)
        XCTAssertFalse(capabilitiesBefore)

        // A second signed snapshot with an authorized section updates capability, profile, and group state.
        let authorized = makeTestAuthorizedState(
            activeCapabilities: ["cloud.sync"],
            capabilities: ["cloud.sync": APCapabilityStatus(capabilityId: "cloud.sync", status: .granted, sources: ["profile:p1"], expiresAt: nil, reason: nil)],
            profiles: [APSnapshotProfileRef(id: "p1", name: "Internal Development", precedence: 10, revision: 1)],
            groups: [APSnapshotGroupRef(id: "g1", name: "Beta Testers")],
            features: ["new.search.engine": APFeatureFlagSnapshot(value: .bool(true), type: "boolean", revision: 3, source: "rule")],
            configuration: APConfigurationSnapshot(revision: 3, values: ["refresh.interval": .int(90)])
        )
        let authorizedSnapshot = makeTestSnapshot(
            issuedAt: now.addingTimeInterval(5),
            expiresAt: now.addingTimeInterval(305),
            revision: "rev-snap-2",
            features: ["new.search.engine": feature],
            configuration: APConfigurationSnapshot(revision: 2, values: ["refresh.interval": .int(120)]),
            authorized: authorized
        )
        server.snapshotEnvelope = try signedEnvelope(authorizedSnapshot, factory: factory)
        let redeemState = try await manager.redeemCode("Test-Code-ABCD")
        XCTAssertEqual(redeemState, .authorized)
        let cloud = await manager.hasCapability(.cloudSync)
        let developer = await manager.hasCapability(.developerTools)
        XCTAssertTrue(cloud)
        XCTAssertFalse(developer)
        let activeCapabilities = await manager.activeCapabilities
        XCTAssertEqual(activeCapabilities, [.cloudSync])
        let profiles = await manager.profiles.activeProfiles
        XCTAssertEqual(profiles.map { $0.id }, ["p1"])
        let groups = await manager.groups.activeGroupIDs
        XCTAssertEqual(groups, ["g1"])
        let authorizedInterval = await manager.remoteConfiguration.integer("refresh.interval", default: 60)
        XCTAssertEqual(authorizedInterval, 90)
        let latestRevision = await manager.state.revision
        XCTAssertEqual(latestRevision, APSnapshotRevision("rev-snap-2"))
    }

    func testRefreshAppliesVerifiedRevocationSnapshotAndClearsAuthorization() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let store = InMemorySecureStore()
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: store, clock: clock, sleeper: nil)
        let initial = await manager.initialize()
        XCTAssertEqual(initial, .authorizationRequired)
        let redeemed = try await manager.redeemCode("Test-Code-ABCD")
        XCTAssertEqual(redeemed, .authorized)
        let storedBefore = try APAuthorizationStore(store: store).load()
        XCTAssertNotNil(storedBefore)

        let revocationSnapshot = makeTestSnapshot(issuedAt: clock.now().addingTimeInterval(1), expiresAt: clock.now().addingTimeInterval(301), revision: "rev-revoked", authorizationError: "revoked")
        server.snapshotEnvelope = try signedEnvelope(revocationSnapshot, factory: factory)
        let refreshed = await manager.refreshAccess()
        XCTAssertEqual(refreshed, .authorizationRevoked)
        let current = await manager.currentAccessState
        XCTAssertEqual(current, .authorizationRevoked)
        let storedAfter = try APAuthorizationStore(store: store).load()
        XCTAssertNil(storedAfter)
        let revision = await manager.state.revision
        XCTAssertEqual(revision, APSnapshotRevision("rev-revoked"))
    }

    func testDeviceRevokedSnapshotRestrictsAccess() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: InMemorySecureStore(), clock: clock, sleeper: nil)
        _ = await manager.initialize()
        _ = try await manager.redeemCode("Test-Code-ABCD")
        let deviceRevokedSnapshot = makeTestSnapshot(issuedAt: clock.now().addingTimeInterval(1), expiresAt: clock.now().addingTimeInterval(301), revision: "rev-device", authorizationError: "device_revoked")
        server.snapshotEnvelope = try signedEnvelope(deviceRevokedSnapshot, factory: factory)
        let refreshed = await manager.refreshAccess()
        XCTAssertEqual(refreshed, .deviceRestricted)
        let trust = await manager.devices.trustState
        XCTAssertEqual(trust, .revoked)
    }

    func testExpiredSnapshotAfterAuthorizationExpiry() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: InMemorySecureStore(), clock: clock, sleeper: nil)
        _ = await manager.initialize()
        _ = try await manager.redeemCode("Test-Code-ABCD")
        let expiredSnapshot = makeTestSnapshot(issuedAt: clock.now().addingTimeInterval(1), expiresAt: clock.now().addingTimeInterval(301), revision: "rev-expired", authorizationError: "expired")
        server.snapshotEnvelope = try signedEnvelope(expiredSnapshot, factory: factory)
        let refreshed = await manager.refreshAccess()
        XCTAssertEqual(refreshed, .authorizationExpired)
    }

    func testConcurrentInitializationFetchesSnapshotOnce() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let snapshot = makeTestSnapshot(issuedAt: now, expiresAt: now.addingTimeInterval(300), revision: "rev-concurrent")
        server.snapshotEnvelope = try signedEnvelope(snapshot, factory: factory)
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: InMemorySecureStore(), clock: clock, sleeper: nil)
        let states = await withTaskGroup(of: APAccessState.self) { group in
            for _ in 0..<5 {
                group.addTask { await manager.initialize() }
            }
            var results: [APAccessState] = []
            for await state in group {
                results.append(state)
            }
            return results
        }
        XCTAssertEqual(states.count, 5)
        XCTAssertTrue(states.allSatisfy { $0 == .authorizationRequired })
        XCTAssertEqual(server.policyRequestCount, 1)
        XCTAssertEqual(server.snapshotRequestCount, 1)
    }

    func testSubsystemAccessorsAreAvailableWithoutManualSetup() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: InMemorySecureStore(), clock: clock, sleeper: nil)

        XCTAssertEqual(manager.events.subscriberCount, 0)
        let snapshot = await manager.state.currentSnapshot
        XCTAssertNil(snapshot)
        let enabled = await manager.features.isEnabled("new.search.engine", default: false)
        XCTAssertFalse(enabled)
        let interval = await manager.remoteConfiguration.integer("refresh.interval", default: 60)
        XCTAssertEqual(interval, 60)
        let capabilities = await manager.capabilities.activeCapabilities
        XCTAssertTrue(capabilities.isEmpty)
        let hasCapability = await manager.hasCapability("cloud.sync")
        XCTAssertFalse(hasCapability)
        let activeCapabilities = await manager.activeCapabilities
        XCTAssertTrue(activeCapabilities.isEmpty)
        let profiles = await manager.profiles.activeProfiles
        XCTAssertTrue(profiles.isEmpty)
        let groups = await manager.groups.activeGroupIDs
        XCTAssertTrue(groups.isEmpty)
        let release = await manager.releases.current
        XCTAssertFalse(release.eligible)
        let updateState = await manager.updates.currentState
        XCTAssertEqual(updateState, .unknown)
        let announcements = await manager.announcements.active
        XCTAssertTrue(announcements.isEmpty)
        let maintenanceActive = await manager.maintenance.isActive
        XCTAssertFalse(maintenanceActive)
        let token = await manager.accessRequests.requestToken(for: "ap_req_missing")
        XCTAssertNil(token)
        let trust = await manager.devices.trustState
        XCTAssertEqual(trust, .unverified)
        let stored = await manager.sessions.storedAuthorization()
        XCTAssertNil(stored)
        let recorded = await manager.diagnostics.recordedEvents()
        XCTAssertTrue(recorded.isEmpty)
        let securityDiagnostics = await manager.security.diagnostics()
        XCTAssertEqual(securityDiagnostics.localEventCount, 0)
        let context = APFeatureFlagContext(applicationID: "ap_app_test", environment: .production, installationID: "ap_inst_test", now: now)
        let assignments = await manager.rollouts.allAssignments(context: context)
        XCTAssertTrue(assignments.isEmpty)
    }

    // MARK: - Diagnostics and simulators

    func testStorageDiagnosticsProbeSucceedsAndFailsCleanly() {
        let result = APStorageDiagnostics.inspect(store: InMemorySecureStore())
        XCTAssertTrue(result.keychainAccessible)
        XCTAssertTrue(result.canWrite)
        XCTAssertTrue(result.canRead)
        XCTAssertTrue(result.canDelete)
        let check = APStorageDiagnostics().check(store: InMemorySecureStore())
        XCTAssertEqual(check.status, .pass)
        XCTAssertEqual(check.category, "keychain")

        let failing = APStorageDiagnostics.inspect(store: FailingProbeStore())
        XCTAssertFalse(failing.keychainAccessible)
        XCTAssertFalse(failing.canWrite)
        XCTAssertFalse(failing.canRead)
        XCTAssertFalse(failing.canDelete)
        let failingCheck = APStorageDiagnostics().check(store: FailingProbeStore())
        XCTAssertEqual(failingCheck.status, .fail)
    }

    func testEnvironmentAndIntegrationInspectorDetectMismatches() throws {
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let environmentInspector = APEnvironmentInspector()
        let mismatch = environmentInspector.inspect(configuration: configuration, policyEnvironment: .beta, snapshot: nil)
        XCTAssertTrue(mismatch.contains { $0.id == "environment.policy" && $0.status == .fail })
        let snapshot = makeTestSnapshot(issuedAt: now, expiresAt: now.addingTimeInterval(300))
        let matching = environmentInspector.inspect(configuration: configuration, policyEnvironment: .production, snapshot: snapshot, serverEnvironment: .production)
        XCTAssertTrue(matching.contains { $0.id == "environment.snapshot" && $0.status == .pass })
        XCTAssertTrue(matching.contains { $0.id == "environment.bundle" && $0.status == .pass })
        XCTAssertFalse(matching.contains { $0.status == .fail })
        let wrongSnapshot = makeTestSnapshot(applicationID: "ap_app_other", environment: .beta, issuedAt: now, expiresAt: now.addingTimeInterval(300))
        let wrong = environmentInspector.inspect(configuration: configuration, policyEnvironment: .production, snapshot: wrongSnapshot, serverEnvironment: .beta)
        XCTAssertTrue(wrong.contains { $0.id == "environment.snapshot" && $0.status == .fail })
        XCTAssertTrue(wrong.contains { $0.id == "environment.server" && $0.status == .fail })

        let integration = APIntegrationInspector()
        let checks = integration.inspect(configuration: configuration, accessState: .authorizationRequired, hasStoredAuthorization: false, hasCachedPolicy: false, snapshotAvailable: false, authorizationExpiresAt: nil, now: now)
        let byID = Dictionary(uniqueKeysWithValues: checks.map { ($0.id, $0.status) })
        XCTAssertEqual(byID["sdk.configuration"], .pass)
        XCTAssertEqual(byID["server.url"], .pass)
        XCTAssertEqual(byID["signing.keys"], .pass)
        XCTAssertEqual(byID["authorization.state"], .warning)
        XCTAssertEqual(byID["offline.behavior"], .pass)
        XCTAssertEqual(byID["sdk.compatibility"], .pass)
        XCTAssertEqual(byID["snapshot.availability"], .unknown)

        let missing = integration.inspect(configuration: nil, accessState: .configurationError, hasStoredAuthorization: false, hasCachedPolicy: false, snapshotAvailable: false)
        XCTAssertEqual(missing.count, 1)
        XCTAssertEqual(missing.first?.status, .fail)

        // Development HTTP is a warning; production HTTP is rejected by configuration validation.
        let developmentHTTP = APFixtures.configuration(factory: factory, environment: .development, allowsInsecureHTTP: true, serverURL: URL(string: "http://localhost:3000")!)
        let developmentChecks = integration.inspect(configuration: developmentHTTP, accessState: .uninitialized, hasStoredAuthorization: false, hasCachedPolicy: false, snapshotAvailable: false)
        XCTAssertTrue(developmentChecks.contains { $0.id == "server.url" && $0.status == .warning })
        let productionHTTP = APConfiguration(
            applicationID: "ap_app_test",
            bundleIdentifier: "com.example.test",
            environment: .production,
            serverURL: URL(string: "http://provision.example.com")!,
            trustedSigningKeys: configuration.trustedSigningKeys,
            allowsInsecureHTTP: true,
            keychainService: "com.example.test.provisioning",
            logging: APLogConfiguration(level: .disabled)
        )
        let productionChecks = integration.inspect(configuration: productionHTTP, accessState: .configurationError, hasStoredAuthorization: false, hasCachedPolicy: false, snapshotAvailable: false)
        XCTAssertTrue(productionChecks.contains { $0.id == "sdk.configuration" && $0.status == .fail })
        XCTAssertEqual(APConfigurationValidator.validateSDKConfiguration(configuration).status, .pass)

        let authorizationExpiring = integration.inspect(configuration: configuration, accessState: .authorized, hasStoredAuthorization: true, hasCachedPolicy: true, snapshotAvailable: true, authorizationExpiresAt: now.addingTimeInterval(120), now: now)
        XCTAssertTrue(authorizationExpiring.contains { $0.id == "session.expiration" && $0.status == .warning })
        let authorizationValid = integration.inspect(configuration: configuration, accessState: .authorized, hasStoredAuthorization: true, hasCachedPolicy: true, snapshotAvailable: true, authorizationExpiresAt: now.addingTimeInterval(7200), now: now)
        XCTAssertTrue(authorizationValid.contains { $0.id == "session.expiration" && $0.status == .pass })
    }

    func testNetworkInspectorDiagnosticsAndConfigurationDiagnostics() async {
        let inspector = APNetworkInspector()
        let unknownChecks = inspector.inspect(serverReachable: nil)
        XCTAssertEqual(unknownChecks.map { $0.status }, [.unknown, .unknown])
        let reachableChecks = inspector.inspect(serverReachable: true)
        XCTAssertEqual(reachableChecks.map { $0.status }, [.unknown, .pass])
        let unreachableChecks = inspector.inspect(serverReachable: false)
        XCTAssertEqual(unreachableChecks.map { $0.status }, [.unknown, .warning])
        XCTAssertFalse(inspector.check().detail.contains("guarantee the provisioning server is reachable") == false)

        let configuration = APConfigurationDiagnostics()
        let emptyChecks = configuration.inspect(snapshot: APConfigurationSnapshot())
        XCTAssertEqual(emptyChecks.first?.status, .unknown)
        let schema = APConfigurationSchema(entries: [APConfigurationSchemaEntry(key: "refresh.interval", type: .integer, required: true, minimum: 10)])
        let validChecks = configuration.inspect(snapshot: APConfigurationSnapshot(revision: 4, values: ["refresh.interval": .int(60)]), schema: schema)
        XCTAssertEqual(validChecks.map { $0.status }, [.pass, .pass])
        let invalidChecks = configuration.inspect(snapshot: APConfigurationSnapshot(revision: 4, values: ["refresh.interval": .int(5)]), schema: schema)
        XCTAssertTrue(invalidChecks.contains { $0.id == "remote_configuration.schema" && $0.status == .warning })
    }

    func testDiagnosticsReportRedactsSecretsAndSummarizesChecks() async {
        let clock = TestClock(now)
        let diagnostics = APDiagnosticsManager(configuration: APLogConfiguration(level: .disabled), clock: clock)
        await diagnostics.record(.authorization, level: .warning, message: "Failed with token=supersecret")
        let failing = APDiagnosticCheck(id: "x", title: "X", status: .fail, detail: "Authorization: Bearer abc.def.ghi token=supersecret", category: "test")
        let passing = APDiagnosticCheck(id: "y", title: "Y", status: .pass, detail: "ok", category: "test")
        let report = await diagnostics.makeReport(checks: [failing, passing])
        XCTAssertFalse(report.isHealthy)
        XCTAssertEqual(report.failedChecks.count, 1)
        XCTAssertEqual(report.warnings.count, 0)
        XCTAssertTrue(report.summary.contains("1 of 2"))
        let detail = report.checks.first { $0.id == "x" }?.detail ?? ""
        XCTAssertTrue(detail.contains("[redacted]"))
        XCTAssertFalse(detail.contains("supersecret"))
        XCTAssertFalse(detail.contains("abc.def.ghi"))
        XCTAssertEqual(report.recentDiagnosticEvents.count, 1)
        let healthy = await diagnostics.makeReport(checks: [passing])
        XCTAssertTrue(healthy.isHealthy)
        XCTAssertTrue(healthy.summary.contains("passed"))

        let center = APSecurityCenter(clock: clock)
        let snapshot = makeTestSnapshot(authorizationError: "revoked")
        await center.apply(snapshot)
        let securityDiagnostics = await center.diagnostics()
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let checks = securityDiagnostics.checks(configuration: configuration, snapshot: snapshot)
        let byID = Dictionary(uniqueKeysWithValues: checks.map { ($0.id, $0.status) })
        XCTAssertEqual(byID["security.signature_verification"], .pass)
        XCTAssertEqual(byID["security.authorization_error"], .warning)
        XCTAssertEqual(byID["security.emergency"], .pass)
        XCTAssertEqual(byID["security.events"], .pass)
    }

    func testProvisioningManagerDiagnosticReport() async throws {
        let clock = TestClock(now)
        let factory = TestTokenFactory()
        let policy = APFixtures.policy(mode: .accessCodeRequired)
        let server = try FakeProvisionServer(factory: factory, clock: clock, policy: policy)
        let configuration = APFixtures.configuration(factory: factory)
        let manager = APProvisionManager(configuration: configuration, transport: server.transport(), secureStore: InMemorySecureStore(), clock: clock, sleeper: nil)
        _ = await manager.initialize()
        let report = await manager.diagnosticReport()
        XCTAssertFalse(report.checks.isEmpty)
        XCTAssertFalse(report.summary.isEmpty)
        let byID = Dictionary(uniqueKeysWithValues: report.checks.map { ($0.id, $0.status) })
        XCTAssertEqual(byID["storage.keychain"], .pass)
        XCTAssertEqual(byID["sdk.configuration"], .pass)
        XCTAssertEqual(byID["sdk.compatibility"], .pass)
        XCTAssertNotNil(byID["policy.evaluation"])
        XCTAssertNotNil(byID["device.trust"])
        XCTAssertNotNil(byID["network.connectivity"])
        XCTAssertNotNil(byID["security.signature_verification"])
        XCTAssertTrue(report.checks.contains { $0.id == "environment.configuration" && $0.status == .pass })
    }

    func testPolicySimulatorNeverBypassesAuthorization() {
        let factory = TestTokenFactory()
        let configuration = APFixtures.configuration(factory: factory)
        let policy = APFixtures.policy(mode: .accessCodeRequired, allowOffline: true)
        for scenario in APSimulationScenario.allCases {
            let result = APPolicySimulator.simulate(scenario, policy: policy, configuration: configuration, now: now)
            XCTAssertTrue(result.isTestOnly)
            XCTAssertFalse(result.bypassedProductionAuthorization)
            XCTAssertEqual(result.scenario, scenario)
            XCTAssertFalse(result.message.isEmpty)
            XCTAssertNotEqual(result.resultingState, .authorized)
        }
        XCTAssertEqual(APPolicySimulator.simulate(.revokedAuthorization, policy: policy, configuration: configuration, now: now).resultingState, .authorizationRevoked)
        XCTAssertEqual(APPolicySimulator.simulate(.expiredAuthorization, policy: policy, configuration: configuration, now: now).resultingState, .authorizationExpired)
        XCTAssertEqual(APPolicySimulator.simulate(.invalidSignature, policy: policy, configuration: configuration, now: now).resultingState, .authorizationRequired)
        XCTAssertEqual(APPolicySimulator.simulate(.missingConfiguration, policy: policy, configuration: configuration, now: now).resultingState, .configurationError)
        XCTAssertEqual(APPolicySimulator.simulate(.maintenanceMode, policy: policy, configuration: configuration, now: now).resultingState, .maintenance)
        XCTAssertEqual(APPolicySimulator.simulate(.disabledFeatures, policy: policy, configuration: configuration, now: now).resultingState, .authorizationRequired)
        XCTAssertEqual(APPolicySimulator.simulate(.serverOutage, policy: policy, configuration: configuration, now: now).resultingState, .authorizationRequired)
        XCTAssertEqual(APPolicySimulator.simulate(.serverOutage, policy: APFixtures.policy(mode: .accessCodeRequired, allowOffline: false), configuration: configuration, now: now).resultingState, .offlineRestricted)

        let versioned = APFixtures.policy(mode: .accessCodeRequired, minimumAppVersion: "2.0.0")
        XCTAssertEqual(APPolicySimulator.simulate(.unsupportedVersion, policy: versioned, configuration: configuration, now: now).resultingState, .versionRestricted)
        let unversioned = APPolicySimulator.simulate(.unsupportedVersion, policy: policy, configuration: configuration, now: now)
        XCTAssertNotEqual(unversioned.resultingState, .versionRestricted)
        XCTAssertFalse(unversioned.bypassedProductionAuthorization)
    }
}

private struct TestSearchSettings: Codable, Sendable, Equatable {
    let maximumResults: Int
    let semanticSearchEnabled: Bool
}
