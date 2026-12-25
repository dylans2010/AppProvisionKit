import XCTest
import CryptoKit
@testable import AppProvisionKit

final class TokenSecurityTests: XCTestCase {
    private let factory = TestTokenFactory()
    private let otherFactory = TestTokenFactory(keyID: "k1")
    private var now: Date { APFixtures.baseDate }

    private func verifier() throws -> APTokenVerifier {
        try APTokenVerifier(configuration: APSecurityConfiguration(trustedKeys: [
            APTrustedSigningKey(keyID: factory.keyID, publicKeyBase64: factory.publicKeyBase64)
        ]))
    }

    func testValidAuthorizationTokenVerifies() throws {
        let raw = try factory.authorizationToken(
            installationID: "ap_inst_1",
            issuedAt: now,
            expiresAt: now.addingTimeInterval(600)
        )
        let token = try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )
        XCTAssertEqual(token.claims.applicationID, "ap_app_test")
        XCTAssertEqual(token.claims.environment, .production)
        XCTAssertEqual(token.claims.authorizationID, "ap_aut_test")
        XCTAssertEqual(token.keyID, "k1")
    }

    func testTamperedSignatureFails() throws {
        let raw = try factory.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        var parts = raw.split(separator: ".").map(String.init)
        var sig = parts[2]
        let first = sig.removeFirst()
        sig.append(first)
        parts[2] = sig
        let tampered = parts.joined(separator: ".")
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            tampered,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .signatureInvalid)
        }
    }

    func testTamperedPayloadFails() throws {
        let raw = try factory.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        var parts = raw.split(separator: ".").map(String.init)
        let payload = APBase64URL.decode(parts[1])!
        let json = String(decoding: payload, as: UTF8.self).replacingOccurrences(of: "ap_aut_test", with: "ap_aut_evil")
        parts[1] = APBase64URL.encode(Data(json.utf8))
        let tampered = parts.joined(separator: ".")
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            tampered,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        ))
    }

    func testTokenFromUntrustedKeyFails() throws {
        let raw = try otherFactory.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .signatureInvalid)
        }
    }

    func testUnknownKeyIDFails() throws {
        let unknown = TestTokenFactory(keyID: "unknown")
        let raw = try unknown.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            guard case APSecurityError.missingSigningKey("unknown")? = error as? APSecurityError else {
                return XCTFail("Unexpected error: \(error)")
            }
        }
    }

    func testExpiredTokenFails() throws {
        let raw = try factory.authorizationToken(installationID: "ap_inst_1", issuedAt: now.addingTimeInterval(-1200), expiresAt: now.addingTimeInterval(-1))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .tokenExpired)
        }
    }

    func testTokenNotYetValidFails() throws {
        let raw = try factory.authorizationToken(installationID: "ap_inst_1", issuedAt: now.addingTimeInterval(600), expiresAt: now.addingTimeInterval(1200))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .tokenNotYetValid)
        }
    }

    func testApplicationBindingMismatchFails() throws {
        let raw = try factory.authorizationToken(applicationID: "ap_app_other", installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .applicationMismatch)
        }
    }

    func testEnvironmentBindingMismatchFails() throws {
        let raw = try factory.authorizationToken(environment: .development, installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_1",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .environmentMismatch)
        }
    }

    func testDeviceBindingMismatchFails() throws {
        let raw = try factory.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(600))
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: "ap_inst_2",
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .deviceMismatch)
        }
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: nil,
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .deviceMismatch)
        }
    }

    func testMalformedTokenFails() throws {
        for raw in ["", "abc", "a.b", "a.b.c.d"] {
            XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
                raw,
                configuration: APFixtures.configuration(factory: factory),
                installationID: "ap_inst_1",
                now: now
            )) { error in
                XCTAssertEqual(error as? APSecurityError, .tokenMalformed)
            }
        }
    }

    func testUnexpectedTokenTypeIsRejected() throws {
        struct Header: Encodable { let alg = "ES256"; let kid = "k1"; let typ = "JWT" }
        struct Payload: Encodable { let typ = "ap-policy" }
        let header = APBase64URL.encode(try JSONEncoder().encode(Header()))
        let payload = APBase64URL.encode(try JSONEncoder().encode(Payload()))
        let input = Data("\(header).\(payload)".utf8)
        let signature = try factory.privateKey.signature(for: input).rawRepresentation
        let raw = "\(header).\(payload).\(APBase64URL.encode(signature))"
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: nil,
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .tokenMalformed)
        }
    }

    func testUnsupportedAlgorithmFails() throws {
        let header = APBase64URL.encode(try JSONEncoder().encode(["alg": "none", "kid": "k1"]))
        let payload = APBase64URL.encode(try JSONEncoder().encode(["typ": "ap-authorization"]))
        let raw = "\(header).\(payload).\(APBase64URL.encode(Data("sig".utf8)))"
        XCTAssertThrowsError(try verifier().verifyAuthorizationToken(
            raw,
            configuration: APFixtures.configuration(factory: factory),
            installationID: nil,
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .unsupportedAlgorithm("none"))
        }
    }

    func testValidPolicyTokenVerifies() throws {
        let policy = APFixtures.policy(revision: 4)
        let token = try factory.policyToken(policy: policy, issuedAt: now, expiresAt: now.addingTimeInterval(86_400))
        let signed = try verifier().verifyPolicyToken(
            token,
            configuration: APFixtures.configuration(factory: factory),
            now: now
        )
        XCTAssertEqual(signed.policy, policy)
        XCTAssertEqual(signed.keyID, "k1")
    }

    func testInvalidPolicySignatureFails() throws {
        let policy = APFixtures.policy()
        let token = try otherFactory.policyToken(policy: policy, issuedAt: now, expiresAt: now.addingTimeInterval(86_400))
        XCTAssertThrowsError(try verifier().verifyPolicyToken(
            token,
            configuration: APFixtures.configuration(factory: factory),
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .signatureInvalid)
        }
    }

    func testPolicyForOtherApplicationFails() throws {
        let policy = APFixtures.policy(applicationID: "ap_app_other")
        let token = try factory.policyToken(policy: policy, issuedAt: now, expiresAt: now.addingTimeInterval(86_400))
        XCTAssertThrowsError(try verifier().verifyPolicyToken(
            token,
            configuration: APFixtures.configuration(factory: factory),
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .applicationMismatch)
        }
    }

    func testPolicyForOtherEnvironmentFails() throws {
        let policy = APFixtures.policy(environment: .beta)
        let token = try factory.policyToken(policy: policy, issuedAt: now, expiresAt: now.addingTimeInterval(86_400))
        XCTAssertThrowsError(try verifier().verifyPolicyToken(
            token,
            configuration: APFixtures.configuration(factory: factory),
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .environmentMismatch)
        }
    }

    func testExpiredPolicyTokenFails() throws {
        let policy = APFixtures.policy()
        let token = try factory.policyToken(policy: policy, issuedAt: now.addingTimeInterval(-172_800), expiresAt: now.addingTimeInterval(-1))
        XCTAssertThrowsError(try verifier().verifyPolicyToken(
            token,
            configuration: APFixtures.configuration(factory: factory),
            now: now
        )) { error in
            XCTAssertEqual(error as? APSecurityError, .tokenExpired)
        }
    }

    func testKeyRotationSupportsOldAndNewKeys() throws {
        let newFactory = TestTokenFactory(keyID: "k2")
        let configuration = APSecurityConfiguration(trustedKeys: [
            APTrustedSigningKey(keyID: "k1", publicKeyBase64: factory.publicKeyBase64),
            APTrustedSigningKey(keyID: "k2", publicKeyBase64: newFactory.publicKeyBase64)
        ])
        let verifier = try APTokenVerifier(configuration: configuration)
        let config = APConfiguration(
            applicationID: "ap_app_test",
            bundleIdentifier: "com.example.test",
            environment: .production,
            serverURL: URL(string: "https://provision.example.com")!,
            trustedSigningKeys: [
                APTrustedSigningKey(keyID: "k1", publicKeyBase64: factory.publicKeyBase64),
                APTrustedSigningKey(keyID: "k2", publicKeyBase64: newFactory.publicKeyBase64)
            ],
            appVersion: "1.0",
            buildNumber: "1"
        )
        let oldToken = try factory.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(300))
        let newToken = try newFactory.authorizationToken(installationID: "ap_inst_1", issuedAt: now, expiresAt: now.addingTimeInterval(300))
        XCTAssertNoThrow(try verifier.verifyAuthorizationToken(oldToken, configuration: config, installationID: "ap_inst_1", now: now))
        XCTAssertNoThrow(try verifier.verifyAuthorizationToken(newToken, configuration: config, installationID: "ap_inst_1", now: now))
    }

    func testRedactionRemovesTokensAndSecrets() {
        let message = "token: abc.def.ghi code=SECRET123 Authorization: Bearer xyz"
        let redacted = APRedaction.redact(message)
        XCTAssertFalse(redacted.contains("SECRET123"))
        XCTAssertFalse(redacted.contains("abc.def.ghi"))
        XCTAssertTrue(redacted.contains("[redacted"))
        XCTAssertEqual(APRedaction.codeHint("ABCD1234"), "AB••••4")
        XCTAssertEqual(APRedaction.codeHint("ABC"), "****")
    }
}
