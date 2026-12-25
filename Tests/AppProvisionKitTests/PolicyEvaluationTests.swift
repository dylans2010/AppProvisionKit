import XCTest
@testable import AppProvisionKit

final class PolicyEvaluationTests: XCTestCase {
    private let evaluator = APPolicyEvaluator()

    private func evaluate(
        _ policy: APAccessPolicy,
        appVersion: String = "1.0.0",
        build: String = "10",
        accountID: String? = nil,
        offlineEnabled: Bool = true,
        maxOffline: TimeInterval? = nil
    ) -> APPolicyEvaluation {
        evaluator.evaluate(
            policy: policy,
            appVersion: appVersion,
            buildNumber: build,
            accountID: accountID,
            offlineAuthorizationEnabled: offlineEnabled,
            maximumOfflineDurationOverride: maxOffline,
            revalidationIntervalOverride: nil
        )
    }

    func testPublicPolicyIsUnrestricted() {
        let result = evaluate(APFixtures.policy(mode: .publicAccess))
        XCTAssertEqual(result.outcome, .unrestricted)
        XCTAssertFalse(result.requiresAuthorization)
    }

    func testVersionRestrictedModeAllowsSupportedVersion() {
        let result = evaluate(APFixtures.policy(mode: .versionRestricted), appVersion: "2.0.0", build: "5")
        XCTAssertEqual(result.outcome, .unrestricted)
    }

    func testAccessCodeModeRequiresAuthorization() {
        let result = evaluate(APFixtures.policy(mode: .accessCodeRequired))
        XCTAssertEqual(result.outcome, .requiresAuthorization)
        XCTAssertTrue(result.requiresAuthorization)
        XCTAssertTrue(result.allowsNewAuthorizations)
    }

    func testAuthorizedDevicesModeRequiresAuthorization() {
        let result = evaluate(APFixtures.policy(mode: .authorizedDevicesOnly))
        XCTAssertEqual(result.outcome, .requiresAuthorization)
        XCTAssertTrue(result.deviceBindingRequired)
    }

    func testMaintenanceModeReturnsMaintenanceMessage() {
        let policy = APFixtures.policy(mode: .maintenance, maintenanceMessage: "Back at 10:00")
        let result = evaluate(policy)
        XCTAssertEqual(result.outcome, .maintenance(message: "Back at 10:00"))
        XCTAssertFalse(result.requiresAuthorization)
    }

    func testEmergencyLockdownReturnsLockdown() {
        let policy = APFixtures.policy(mode: .emergencyLockdown, maintenanceMessage: "Locked")
        let result = evaluate(policy)
        XCTAssertEqual(result.outcome, .lockedDown(message: "Locked"))
    }

    func testMinimumAppVersionRestrictsOldVersion() {
        let policy = APFixtures.policy(mode: .accessCodeRequired, minimumAppVersion: "2.1.0")
        XCTAssertEqual(evaluate(policy, appVersion: "2.0.9").outcome, .versionRestricted)
        XCTAssertEqual(evaluate(policy, appVersion: "2.1.0").outcome, .requiresAuthorization)
        XCTAssertEqual(evaluate(policy, appVersion: "2.1").outcome, .requiresAuthorization)
        XCTAssertEqual(evaluate(policy, appVersion: "2.10.0").outcome, .requiresAuthorization)
    }

    func testMinimumBuildNumberRestrictsOldBuild() {
        let policy = APFixtures.policy(mode: .publicAccess, minimumBuildNumber: "100")
        XCTAssertEqual(evaluate(policy, build: "99").outcome, .versionRestricted)
        XCTAssertEqual(evaluate(policy, build: "100").outcome, .unrestricted)
        XCTAssertEqual(evaluate(policy, build: "250").outcome, .unrestricted)
    }

    func testAccountRestrictedAllowsListedAccount() {
        let policy = APFixtures.policy(mode: .accountRestricted, allowedAccountIds: ["acct_1"])
        XCTAssertEqual(evaluate(policy, accountID: "acct_1").outcome, .requiresAuthorization)
        XCTAssertEqual(evaluate(policy, accountID: "acct_2").outcome, .accountRestricted)
        XCTAssertEqual(evaluate(policy, accountID: nil).outcome, .accountRestricted)
    }

    func testPrivateModeDisablesNewAuthorizations() {
        let result = evaluate(APFixtures.policy(mode: .privateAccess))
        XCTAssertEqual(result.outcome, .requiresAuthorization)
        XCTAssertFalse(result.allowsNewAuthorizations)
    }

    func testProvisioningDisabledDisablesNewAuthorizationsAndKeepsExistingOnlyWhenConfigured() {
        let disabled = evaluate(APFixtures.policy(provisioningEnabled: false))
        XCTAssertEqual(disabled.outcome, .requiresAuthorization)
        XCTAssertFalse(disabled.allowsNewAuthorizations)
        XCTAssertFalse(disabled.keepAuthorizedUsersAuthorized)

        let keep = evaluate(APFixtures.policy(provisioningEnabled: false, keepAuthorizedUsersAuthorized: true))
        XCTAssertEqual(keep.outcome, .requiresAuthorization)
        XCTAssertFalse(keep.allowsNewAuthorizations)
        XCTAssertFalse(keep.keepAuthorizedUsersAuthorized)
    }

    func testAllowNewAuthorizationsFalsePropagates() {
        let result = evaluate(APFixtures.policy(mode: .accessCodeRequired, allowNewAuthorizations: false))
        XCTAssertFalse(result.allowsNewAuthorizations)
    }

    func testOfflineSettings() {
        let enabled = evaluate(APFixtures.policy(maxOffline: 120), maxOffline: nil)
        XCTAssertTrue(enabled.allowsOfflineAuthorization)
        XCTAssertEqual(enabled.maximumOfflineDuration, 120)

        let disabledByPolicy = evaluate(APFixtures.policy(allowOffline: false))
        XCTAssertFalse(disabledByPolicy.allowsOfflineAuthorization)

        let disabledByConfig = evaluate(APFixtures.policy(), offlineEnabled: false)
        XCTAssertFalse(disabledByConfig.allowsOfflineAuthorization)

        let zero = evaluate(APFixtures.policy(maxOffline: 0))
        XCTAssertFalse(zero.allowsOfflineAuthorization)

        let overridden = evaluate(APFixtures.policy(), maxOffline: 5)
        XCTAssertEqual(overridden.maximumOfflineDuration, 5)
    }

    func testVersionComparisonHelpers() {
        XCTAssertTrue(APVersionComparison.isValidVersion("1"))
        XCTAssertTrue(APVersionComparison.isValidVersion("1.2.3"))
        XCTAssertFalse(APVersionComparison.isValidVersion("1..2"))
        XCTAssertFalse(APVersionComparison.isValidVersion("v1.2"))
        XCTAssertEqual(APVersionComparison.compare("1.2.3", "1.2.3"), 0)
        XCTAssertEqual(APVersionComparison.compare("1.2", "1.2.0"), 0)
        XCTAssertEqual(APVersionComparison.compare("1.10.0", "1.9.9"), 1)
        XCTAssertEqual(APVersionComparison.compareBuild("10", "9"), 1)
        XCTAssertEqual(APVersionComparison.compareBuild("10", "10"), 0)
    }

    func testPolicyValidation() {
        XCTAssertNoThrow(try APFixtures.policy().validate())
        let badSchema = APFixtures.policy()
        let bad = APAccessPolicy(
            schemaVersion: 99,
            applicationID: badSchema.applicationID,
            environment: badSchema.environment,
            mode: .publicAccess
        )
        XCTAssertThrowsError(try bad.validate()) { error in
            XCTAssertEqual(error as? APPolicyError, .unsupportedSchema(99))
        }
    }

    func testPolicyCodableRoundTrip() throws {
        let policy = APFixtures.policy(mode: .accessCodeRequired, customMessage: "Enter your code", revision: 3, authorizationGeneration: 2)
        let data = try APJSON.encoder.encode(policy)
        let decoded = try APJSON.decoder.decode(APAccessPolicy.self, from: data)
        XCTAssertEqual(decoded, policy)
    }
}
