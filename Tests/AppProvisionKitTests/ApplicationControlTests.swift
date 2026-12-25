import XCTest
@testable import AppProvisionKit

private struct SearchSettings: Codable, Sendable, Equatable {
    let maximumResults: Int
    let semanticSearchEnabled: Bool
}

final class ApplicationControlTests: XCTestCase {
    private let now = APFixtures.baseDate

    private func context(
        installationID: String = "ap_inst_test",
        platform: String? = "ios",
        appVersion: String = "2.0.0",
        buildNumber: String = "20",
        groupIDs: [String] = ["g1"],
        capabilityIDs: [String] = [],
        profileIDs: [String] = [],
        channelKey: String? = "production",
        time: Date? = nil
    ) -> APFeatureFlagContext {
        APFeatureFlagContext(
            applicationID: "ap_app_test",
            environment: .production,
            installationID: installationID,
            platform: platform,
            appVersion: appVersion,
            buildNumber: buildNumber,
            groupIDs: groupIDs,
            capabilityIDs: capabilityIDs,
            profileIDs: profileIDs,
            channelKey: channelKey,
            now: time ?? now
        )
    }

    // MARK: - Feature flag evaluation

    func testFeatureFlagEvaluatorFallbacksAndRulePrecedence() {
        let evaluator = APFeatureFlagEvaluator()
        let ctx = context()
        let flag = APFeatureFlag(
            key: "new.search.engine",
            type: .boolean,
            defaultValue: .bool(false),
            rules: [
                APFeatureFlagRule(id: "r-low", priority: 1, conditions: APFeatureTargetingRules(platforms: ["iOS"]), value: .bool(true)),
                APFeatureFlagRule(id: "r-high", priority: 5, conditions: APFeatureTargetingRules(platforms: ["ios"], groupIds: ["g1"], minimumAppVersion: "2.0.0"), value: .bool(false))
            ],
            rollout: APFeatureTargetingRules(installationIds: ["ap_inst_test"]),
            enabled: true,
            revision: 3
        )
        let matched = evaluator.evaluate(flag, context: ctx, default: .boolean(true))
        XCTAssertEqual(matched.value, .boolean(false))
        XCTAssertEqual(matched.source, .rule)
        XCTAssertEqual(matched.revision, 3)
        XCTAssertFalse(matched.usedDefault)

        let disabled = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(true), enabled: false)
        let disabledResult = evaluator.evaluate(disabled, context: ctx, default: .boolean(false))
        XCTAssertEqual(disabledResult.value, .boolean(false))
        XCTAssertEqual(disabledResult.source, .default)
        XCTAssertEqual(disabledResult.reason, "disabled_flag")
        XCTAssertTrue(disabledResult.usedDefault)

        let archived = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(true), archived: true)
        XCTAssertEqual(evaluator.evaluate(archived, context: ctx, default: .boolean(false)).reason, "archived_flag")

        let missing = evaluator.evaluate(nil, context: ctx, default: .boolean(true))
        XCTAssertEqual(missing.value, .boolean(true))
        XCTAssertEqual(missing.reason, "missing_flag")

        let rolloutExcluded = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(true), rollout: APFeatureTargetingRules(installationIds: ["someone_else"]))
        let excludedResult = evaluator.evaluate(rolloutExcluded, context: ctx, default: .boolean(false))
        XCTAssertEqual(excludedResult.source, .default)
        XCTAssertEqual(excludedResult.reason, "rollout_excluded")

        let future = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(true), activationAt: now.addingTimeInterval(60))
        XCTAssertEqual(evaluator.evaluate(future, context: ctx, default: .boolean(false)).reason, "not_yet_active")

        let expired = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(true), expiresAt: now.addingTimeInterval(-1))
        XCTAssertEqual(evaluator.evaluate(expired, context: ctx, default: .boolean(false)).reason, "expired_flag")

        let malformed = APFeatureFlag(
            key: "x",
            type: .boolean,
            defaultValue: .bool(false),
            rules: [APFeatureFlagRule(id: "bad", priority: 1, conditions: APFeatureTargetingRules(), value: .string("not-a-boolean"))]
        )
        let malformedResult = evaluator.evaluate(malformed, context: ctx, default: .boolean(true))
        XCTAssertEqual(malformedResult.value, .boolean(true))
        XCTAssertEqual(malformedResult.source, .fallback)
        XCTAssertEqual(malformedResult.reason, "malformed_rule_value")

        let defaultFlag = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(true))
        let defaultResult = evaluator.evaluate(defaultFlag, context: ctx, default: .boolean(false))
        XCTAssertEqual(defaultResult.value, .boolean(true))
        XCTAssertEqual(defaultResult.source, .flagDefault)

        let channelFlag = APFeatureFlag(key: "x", type: .boolean, defaultValue: .bool(false))
        let override = evaluator.evaluate(channelFlag, context: context(channelKey: "beta"), default: .boolean(false), channelOverrides: ["x": .bool(true)])
        XCTAssertEqual(override.value, .boolean(true))
        XCTAssertEqual(override.source, .channelOverride)

        let badgeFlag = APFeatureFlag(
            key: "badge.count",
            type: .integer,
            defaultValue: .int(60),
            rules: [APFeatureFlagRule(id: "android", priority: 1, conditions: APFeatureTargetingRules(platforms: ["android"]), value: .int(30))]
        )
        XCTAssertEqual(evaluator.evaluate(badgeFlag, context: ctx, default: .integer(0)).value, .integer(60))
        XCTAssertEqual(evaluator.evaluate(badgeFlag, context: context(platform: "android"), default: .integer(0)).value, .integer(30))

        let percentFlag = APFeatureFlag(
            key: "percent",
            type: .boolean,
            defaultValue: .bool(false),
            rules: [APFeatureFlagRule(id: "percent", priority: 1, conditions: APFeatureTargetingRules(percentage: 100), value: .bool(true))]
        )
        XCTAssertEqual(evaluator.evaluate(percentFlag, context: ctx, default: .boolean(false)).source, .rule)
        let zeroPercentFlag = APFeatureFlag(
            key: "percent.zero",
            type: .boolean,
            defaultValue: .bool(false),
            rules: [APFeatureFlagRule(id: "percent", priority: 1, conditions: APFeatureTargetingRules(percentage: 0), value: .bool(true))]
        )
        XCTAssertEqual(evaluator.evaluate(zeroPercentFlag, context: ctx, default: .boolean(false)).source, .flagDefault)
    }

    func testFeatureManagerReadsSnapshotWithTypedDefaults() async {
        let manager = APFeatureManager(clock: TestClock(now))
        let features: [String: APFeatureFlagSnapshot] = [
            "new.search.engine": APFeatureFlagSnapshot(value: .bool(true), type: "boolean", revision: 3, source: "rule"),
            "recommendation.engine": APFeatureFlagSnapshot(value: .string("ml"), type: "string", revision: 2, source: "flag_default"),
            "refresh.interval": APFeatureFlagSnapshot(value: .string("oops"), type: "integer", revision: 1, source: "rule"),
            "score": APFeatureFlagSnapshot(value: .double(1.5), type: "number", revision: 1, source: "rule"),
            "search": APFeatureFlagSnapshot(value: .object(["maximumResults": .int(50), "semanticSearchEnabled": .bool(true)]), type: "json", revision: 4, source: "rule")
        ]
        let snapshot = makeTestSnapshot(features: features)
        await manager.apply(snapshot)

        let searchEnabled = await manager.isEnabled("new.search.engine", default: false)
        let missingEnabled = await manager.isEnabled("missing.flag", default: true)
        XCTAssertTrue(searchEnabled)
        XCTAssertTrue(missingEnabled)
        let recommendation = await manager.string("recommendation.engine", default: "standard")
        XCTAssertEqual(recommendation, "ml")
        let wrongType = await manager.string("new.search.engine", default: "standard")
        XCTAssertEqual(wrongType, "standard")
        let malformedInteger = await manager.integer("refresh.interval", default: 60)
        XCTAssertEqual(malformedInteger, 60)
        let score = await manager.double("score", default: 0)
        XCTAssertEqual(score, 1.5)
        let missingDouble = await manager.double("missing.double", default: 2.5)
        XCTAssertEqual(missingDouble, 2.5)
        let decoded = await manager.decode("search", as: SearchSettings.self, default: SearchSettings(maximumResults: 5, semanticSearchEnabled: false))
        XCTAssertEqual(decoded, SearchSettings(maximumResults: 50, semanticSearchEnabled: true))
        let fallbackDecoded = await manager.decode("missing.json", as: SearchSettings.self, default: SearchSettings(maximumResults: 5, semanticSearchEnabled: false))
        XCTAssertEqual(fallbackDecoded, SearchSettings(maximumResults: 5, semanticSearchEnabled: false))

        let enabledAssignment = await manager.assignment(for: "new.search.engine", default: .boolean(false))
        XCTAssertEqual(enabledAssignment.value, .boolean(true))
        XCTAssertEqual(enabledAssignment.revision, 3)
        XCTAssertFalse(enabledAssignment.usedDefault)
        let missingAssignment = await manager.assignment(for: "missing.flag", default: .boolean(true))
        XCTAssertEqual(missingAssignment.source, .default)
        XCTAssertEqual(missingAssignment.reason, "missing_flag")
        XCTAssertEqual(missingAssignment.value, .boolean(true))
        let evaluated = await manager.evaluatedSnapshot(for: "recommendation.engine")
        XCTAssertEqual(evaluated?.source, "flag_default")
        let known = await manager.knownFlags
        XCTAssertEqual(known.count, 5)

        // Flags never grant capabilities: no authorized section means no capabilities.
        let capabilities = APCapabilityManager()
        await capabilities.apply(snapshot)
        let hasCloudSync = await capabilities.has(.cloudSync)
        XCTAssertFalse(hasCloudSync)

        let localResult = await manager.evaluateLocal(
            flag: APFeatureFlag(key: "local", type: .boolean, defaultValue: .bool(false), rules: [APFeatureFlagRule(id: "r", priority: 1, conditions: APFeatureTargetingRules(), value: .bool(true))]),
            context: context(),
            default: .boolean(false)
        )
        XCTAssertEqual(localResult.value, .boolean(true))
        XCTAssertEqual(localResult.source, .rule)
    }

    // MARK: - Remote configuration

    func testRemoteConfigurationTypedDecodingAndDefaults() async {
        let manager = APRemoteConfigurationManager(clock: TestClock(now))
        let configuration = APConfigurationSnapshot(revision: 3, values: [
            "refresh.interval": .int(120),
            "sampling.rate": .double(0.25),
            "semantic.enabled": .bool(true),
            "greeting": .string("hello"),
            "search": .object(["maximumResults": .int(50), "semanticSearchEnabled": .bool(true)]),
            "feature.list": .array([.string("a"), .string("b")]),
            "docs.url": .string("https://docs.example.com/guide")
        ])
        await manager.apply(makeTestSnapshot(configuration: APConfigurationSnapshot(revision: 1, values: ["greeting": .string("old")]), authorized: makeTestAuthorizedState(configuration: configuration)))

        let interval = await manager.integer("refresh.interval", default: 60)
        let rate = await manager.double("sampling.rate", default: 0)
        let enabled = await manager.boolean("semantic.enabled", default: false)
        let greeting = await manager.string("greeting", default: "hi")
        let array = await manager.array("feature.list", default: [])
        let dictionary = await manager.dictionary("search", default: [:])
        let url = await manager.url("docs.url", default: URL(string: "https://default.example"))
        let fallbackURL = await manager.url("missing.url", default: URL(string: "https://default.example"))
        let missingInteger = await manager.integer("missing.integer", default: 42)
        let decoded = await manager.decode("search", as: SearchSettings.self, default: SearchSettings(maximumResults: 1, semanticSearchEnabled: false))
        let wrongType = await manager.integer("greeting", default: 7)

        XCTAssertEqual(interval, 120)
        XCTAssertEqual(rate, 0.25)
        XCTAssertTrue(enabled)
        XCTAssertEqual(greeting, "hello")
        XCTAssertEqual(array, [.string("a"), .string("b")])
        XCTAssertEqual(dictionary["maximumResults"], .int(50))
        XCTAssertEqual(url?.absoluteString, "https://docs.example.com/guide")
        XCTAssertEqual(fallbackURL?.absoluteString, "https://default.example")
        XCTAssertEqual(missingInteger, 42)
        XCTAssertEqual(decoded, SearchSettings(maximumResults: 50, semanticSearchEnabled: true))
        XCTAssertEqual(wrongType, 7)

        let revision = await manager.revision
        XCTAssertEqual(revision, 3)
        let update = await manager.latestUpdate
        XCTAssertEqual(update?.revision, 3)
        XCTAssertEqual(update?.previousRevision, 1)
        XCTAssertTrue(update?.changedKeys.contains("refresh.interval") ?? false)
        let snapshot = await manager.current
        XCTAssertEqual(snapshot.revision, 3)
        let configurationValue = await manager.configuration
        XCTAssertEqual(configurationValue.integer("refresh.interval", default: 0), 120)
    }

    func testRemoteConfigurationValidatorRejectsSecretsAndInvalidValues() {
        let schema = APConfigurationSchema(entries: [
            APConfigurationSchemaEntry(key: "refresh.interval", type: .integer, required: true, minimum: 10, maximum: 600),
            APConfigurationSchemaEntry(key: "search", type: .dictionary),
            APConfigurationSchemaEntry(key: "docs.url", type: .url),
            APConfigurationSchemaEntry(key: "mode", type: .string, enumValues: ["standard", "semantic"], maxLength: 10),
            APConfigurationSchemaEntry(key: "note", type: .string)
        ])
        let valid = schema.validate(values: [
            "refresh.interval": .int(60),
            "search": .object(["maximumResults": .int(20)]),
            "docs.url": .string("https://docs.example.com"),
            "mode": .string("semantic"),
            "note": .string("hello")
        ])
        XCTAssertTrue(valid.valid)
        XCTAssertTrue(valid.errors.isEmpty)

        let invalid = schema.validate(values: [
            "refresh.interval": .int(5),
            "search": .array([.int(1)]),
            "docs.url": .string("ftp://docs.example.com"),
            "mode": .string("unknown-mode"),
            "undeclared": .int(1),
            "api.key": .string("value"),
            "note": .string("-----BEGIN PRIVATE KEY-----\nabc")
        ])
        XCTAssertFalse(invalid.valid)
        let keys = Set(invalid.errors.map(\.key))
        XCTAssertTrue(keys.contains("refresh.interval"))
        XCTAssertTrue(keys.contains("search"))
        XCTAssertTrue(keys.contains("docs.url"))
        XCTAssertTrue(keys.contains("mode"))
        XCTAssertTrue(keys.contains("undeclared"))
        XCTAssertTrue(keys.contains("api.key"))
        XCTAssertTrue(invalid.errors.contains { $0.key == "note" && $0.message.contains("private key material") })

        let missingRequired = schema.validate(values: [:])
        XCTAssertFalse(missingRequired.valid)
        XCTAssertTrue(missingRequired.errors.contains { $0.key == "refresh.interval" && $0.message.contains("required") })

        let forbiddenSchema = APConfigurationValidator.validate(values: [:], schema: [APConfigurationSchemaEntry(key: "database.password", type: .string)])
        XCTAssertFalse(forbiddenSchema.valid)
        XCTAssertTrue(forbiddenSchema.errors.contains { $0.message.contains("credentials or secrets") })

        let override = APConfigurationTargetedOverride(id: "o1", priority: 1, conditions: APFeatureTargetingRules(platforms: ["ios"]), values: ["refresh.interval": .string("bad")])
        let invalidOverride = APConfigurationValidator.validate(values: ["refresh.interval": .int(60)], schema: schema.entries, overrides: [override])
        XCTAssertFalse(invalidOverride.valid)
        XCTAssertTrue(invalidOverride.errors.contains { $0.message.contains("override o1") })

        let tooLong = APConfigurationValidator.validate(values: ["mode": .string("semantic-search-is-too-long")], schema: schema.entries)
        XCTAssertFalse(tooLong.valid)

        XCTAssertTrue(APConfigurationValidator.isForbiddenKey("admin_token"))
        XCTAssertFalse(APConfigurationValidator.isForbiddenKey("refresh.interval"))
        let urlWithInvalidType = APConfigurationValidator.validate(values: ["docs.url": .int(5)], schema: schema.entries)
        XCTAssertFalse(urlWithInvalidType.valid)
        let nullValue = APConfigurationValidator.validate(values: ["refresh.interval": .null], schema: schema.entries)
        XCTAssertFalse(nullValue.valid)
    }

    // MARK: - Versions and updates

    func testVersionComparatorNumericPrereleaseAndBuilds() {
        XCTAssertTrue(APVersionComparator.isValid("1.2.3"))
        XCTAssertTrue(APVersionComparator.isValid("v2.0.0-beta.1+build.5"))
        XCTAssertFalse(APVersionComparator.isValid("abc"))
        XCTAssertFalse(APVersionComparator.isValid(""))
        XCTAssertEqual(APVersionComparator.compare("1.2.0", "1.2"), 0)
        XCTAssertEqual(APVersionComparator.compare("v2.0.0", "1.99.99"), 1)
        XCTAssertEqual(APVersionComparator.compare("1.2.3+build5", "1.2.3"), 0)
        XCTAssertEqual(APVersionComparator.compare("1.0.0-beta.1", "1.0.0"), -1)
        XCTAssertEqual(APVersionComparator.compare("1.0.0-alpha", "1.0.0-beta"), -1)
        XCTAssertEqual(APVersionComparator.compare("1.0.0-2", "1.0.0-10"), -1)
        XCTAssertEqual(APVersionComparator.compare("1.0.0-beta.2", "1.0.0-beta.10"), -1)
        XCTAssertEqual(APVersionComparator.compare("1.0.0-beta", "1.0.0-beta.1"), -1)
        XCTAssertEqual(APVersionComparator.compare("1.0.0-1", "1.0.0-alpha"), -1)
        XCTAssertEqual(APVersionComparator.compare("10.0.0", "9.9.9"), 1)
        XCTAssertEqual(APVersionComparator.compareBuild("10", "9"), 1)
        XCTAssertEqual(APVersionComparator.compareBuild("10", "10.0"), -1)
        XCTAssertEqual(APVersionComparator.compareBuild("100", "99"), 1)
        XCTAssertEqual(APVersionComparator.compareBuild("1.0", "2"), -1)
        XCTAssertTrue(APVersionComparator.isVersion("1.5.0", atLeast: "1.0.0", atMost: "2.0.0"))
        XCTAssertFalse(APVersionComparator.isVersion("0.9.0", atLeast: "1.0.0", atMost: "2.0.0"))
        XCTAssertFalse(APVersionComparator.isVersion("2.1.0", atLeast: "1.0.0", atMost: "2.0.0"))
    }

    func testUpdatePolicyEvaluationRules() {
        let minimum = APUpdatePolicy(minimumSupportedVersion: "2.0.0", latestVersion: "3.0.0", releaseNotes: "Fixes", updateURL: "https://example.com/update")
        let unsupported = minimum.evaluate(appVersion: "1.0.0", buildNumber: "10", platform: "ios", channelKey: "production")
        XCTAssertEqual(unsupported.level, .unsupportedVersion)
        XCTAssertEqual(unsupported.reason, "below_minimum_supported_version")
        XCTAssertEqual(unsupported.updateURL, "https://example.com/update")

        let buildPolicy = APUpdatePolicy(minimumBuildNumber: "100")
        let unsupportedBuild = buildPolicy.evaluate(appVersion: "1.0.0", buildNumber: "99", platform: "ios", channelKey: nil)
        XCTAssertEqual(unsupportedBuild.level, .unsupportedBuild)
        XCTAssertEqual(unsupportedBuild.reason, "below_minimum_build_number")

        let forced = APUpdatePolicy(latestVersion: "3.0.0", forceUpdateBelowVersion: "2.0.0")
        let required = forced.evaluate(appVersion: "1.5.0", buildNumber: "10", platform: "ios", channelKey: nil)
        XCTAssertEqual(required.level, .required)
        XCTAssertEqual(required.reason, "below_forced_update_version")

        let recommendedPolicy = APUpdatePolicy(recommendedVersion: "3.0.0", latestVersion: "3.1.0")
        let recommended = recommendedPolicy.evaluate(appVersion: "2.0.0", buildNumber: "10", platform: "ios", channelKey: nil)
        XCTAssertEqual(recommended.level, .recommended)
        XCTAssertEqual(recommended.reason, "below_recommended_version")
        let available = recommendedPolicy.evaluate(appVersion: "3.0.5", buildNumber: "10", platform: "ios", channelKey: nil)
        XCTAssertEqual(available.level, .available)
        XCTAssertEqual(available.reason, "newer_version_available")
        let current = recommendedPolicy.evaluate(appVersion: "3.1.0", buildNumber: "10", platform: "ios", channelKey: nil)
        XCTAssertEqual(current.level, .upToDate)
        XCTAssertNil(current.reason)

        let scoped = APUpdatePolicy(
            minimumSupportedVersion: "1.0.0",
            latestVersion: "2.0.0",
            channelPolicies: ["beta": APUpdatePolicy.ChannelPolicy(minimumSupportedVersion: "2.5.0", recommendedVersion: "2.5.0", latestVersion: "2.5.0")],
            platformPolicies: ["ios": APUpdatePolicy.PlatformPolicy(minimumSupportedVersion: "3.0.0", minimumBuildNumber: "300", latestVersion: "3.2.0", updateURL: "https://apps.example.com")]
        )
        let iosResult = scoped.evaluate(appVersion: "2.6.0", buildNumber: "260", platform: "iOS", channelKey: "production")
        XCTAssertEqual(iosResult.level, .unsupportedVersion)
        XCTAssertEqual(iosResult.updateURL, "https://apps.example.com")
        let androidResult = scoped.evaluate(appVersion: "2.6.0", buildNumber: "260", platform: "android", channelKey: "production")
        XCTAssertEqual(androidResult.level, .available)
        let betaResult = scoped.evaluate(appVersion: "2.1.0", buildNumber: "260", platform: "android", channelKey: "beta")
        XCTAssertEqual(betaResult.level, .unsupportedVersion)
        XCTAssertEqual(betaResult.minimumVersion, "2.5.0")
    }

    func testUpdateStateMappingAndManager() async {
        let requirement = APUpdateRequirement(level: .required, message: "Update required.", minimumVersion: "2.0.0", latestVersion: "3.0.0", releaseNotes: "Notes", updateURL: "https://example.com/update", reason: "below_forced_update_version")
        XCTAssertEqual(APUpdateState.from(requirement), .updateRequired(requirement))
        XCTAssertTrue(APUpdateState.updateRequired(requirement).requiresUpdate)
        XCTAssertTrue(APUpdateState.updateRequired(requirement).isUpdateAvailable)
        XCTAssertFalse(APUpdateState.upToDate(APUpdateRequirement(level: .upToDate, message: "ok")).requiresUpdate)
        XCTAssertTrue(APUpdateState.versionUnsupported(requirement).isUnsupported)
        XCTAssertNil(APUpdateState.unknown.requirement)
        XCTAssertEqual(requirement.updateLink?.host, "example.com")
        XCTAssertNil(APUpdateRequirement(level: .available, message: "x", updateURL: "javascript:alert(1)").updateLink)

        let factory = TestTokenFactory()
        let config = APFixtures.configuration(factory: factory)
        let manager = APUpdateManager(configuration: config)
        let initial = await manager.currentState
        XCTAssertEqual(initial, .unknown)
        let snapshot = makeTestSnapshot(update: requirement)
        await manager.apply(snapshot)
        let state = await manager.currentState
        XCTAssertEqual(state, .updateRequired(requirement))
        let metadata = await manager.metadata
        XCTAssertEqual(metadata.currentVersion, "1.0.0")
        XCTAssertEqual(metadata.latestVersion, "3.0.0")
        XCTAssertEqual(metadata.updateURL, "https://example.com/update")
        let local = await manager.evaluate(policy: APUpdatePolicy(minimumSupportedVersion: "2.0.0"), platform: "ios")
        XCTAssertEqual(local.level, .unsupportedVersion)
    }

    // MARK: - Rollouts

    func testRolloutBucketMatchesServerAlgorithmAndIsStable() {
        XCTAssertEqual(APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_alpha").value, 7138)
        XCTAssertEqual(APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_beta").value, 5826)
        XCTAssertEqual(APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_beta").value, APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_beta").value)
        XCTAssertNotEqual(APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_alpha"), APRolloutBucket(seed: "autumn-rollout", installationID: "ap_inst_alpha"))

        let alpha = APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_alpha")
        let beta = APRolloutBucket(seed: "spring-rollout", installationID: "ap_inst_beta")
        XCTAssertFalse(alpha.isInPercentage(60))
        XCTAssertTrue(beta.isInPercentage(60))
        XCTAssertTrue(alpha.isInPercentage(75))
        XCTAssertFalse(alpha.isInPercentage(70))
        XCTAssertFalse(APRolloutBucket(value: 0).isInPercentage(0))
        XCTAssertFalse(APRolloutBucket(value: 0).isInPercentage(-5))
        XCTAssertTrue(APRolloutBucket(value: 9999).isInPercentage(100))
        XCTAssertTrue(APRolloutBucket(value: 5999).isInPercentage(60))
        XCTAssertFalse(APRolloutBucket(value: 6000).isInPercentage(60))
        XCTAssertFalse(APRolloutBucket(value: 100).isInPercentage(Double.nan))
        XCTAssertTrue(APRolloutBucket(value: 50) < APRolloutBucket(value: 60))
    }

    func testRolloutEvaluatorHonorsAllowlistPlatformScheduleAndState() {
        let evaluator = APRolloutEvaluator()
        let rollout = APRollout(
            id: "r1",
            name: "Search rollout",
            percentage: 60,
            seed: "spring-rollout",
            allowlistInstallations: [],
            platforms: ["ios"],
            minimumAppVersion: "1.0.0",
            maximumAppVersion: "3.0.0",
            scheduledChanges: [APRolloutChange(at: now.addingTimeInterval(3600), percentage: 100)]
        )
        let betaContext = context(installationID: "ap_inst_beta")
        let betaAssignment = evaluator.assignment(for: rollout, context: betaContext)
        XCTAssertTrue(betaAssignment.assigned)
        XCTAssertEqual(betaAssignment.bucket, 5826)
        XCTAssertEqual(betaAssignment.percentage, 60)
        XCTAssertEqual(betaAssignment.reason, "bucket_in_percentage")

        let alphaAssignment = evaluator.assignment(for: rollout, context: context(installationID: "ap_inst_alpha"))
        XCTAssertFalse(alphaAssignment.assigned)
        XCTAssertEqual(alphaAssignment.bucket, 7138)
        XCTAssertEqual(alphaAssignment.reason, "bucket_outside_percentage")

        let allowlisted = APRollout(id: "r2", percentage: 0, seed: "s", allowlistInstallations: ["ap_inst_alpha"])
        let allowlistedAssignment = evaluator.assignment(for: allowlisted, context: context(installationID: "ap_inst_alpha"))
        XCTAssertTrue(allowlistedAssignment.assigned)
        XCTAssertEqual(allowlistedAssignment.reason, "allowlisted")

        let androidAssignment = evaluator.assignment(for: rollout, context: context(installationID: "ap_inst_beta", platform: "android"))
        XCTAssertFalse(androidAssignment.assigned)
        XCTAssertEqual(androidAssignment.reason, "platform_excluded")

        let groupRollout = APRollout(id: "r3", percentage: 100, seed: "s", groupIds: ["vip"])
        XCTAssertFalse(evaluator.isAssigned(groupRollout, context: context(installationID: "ap_inst_beta", groupIDs: ["g1"])))
        XCTAssertTrue(evaluator.isAssigned(groupRollout, context: context(installationID: "ap_inst_beta", groupIDs: ["vip"])))

        let capabilityRollout = APRollout(id: "r4", percentage: 100, seed: "s", capabilityIds: ["cloud.sync"])
        XCTAssertFalse(evaluator.isAssigned(capabilityRollout, context: context(capabilityIDs: [])))
        XCTAssertTrue(evaluator.isAssigned(capabilityRollout, context: context(capabilityIDs: ["cloud.sync"])))

        let versionRollout = APRollout(id: "r5", percentage: 100, seed: "s", minimumAppVersion: "2.0.0", maximumAppVersion: "2.5.0")
        XCTAssertFalse(evaluator.isAssigned(versionRollout, context: context(appVersion: "1.9.0")))
        XCTAssertTrue(evaluator.isAssigned(versionRollout, context: context(appVersion: "2.1.0")))
        XCTAssertFalse(evaluator.isAssigned(versionRollout, context: context(appVersion: "2.6.0")))

        let future = APRollout(id: "r6", percentage: 100, seed: "s", startAt: now.addingTimeInterval(600))
        let futureAssignment = evaluator.assignment(for: future, context: betaContext)
        XCTAssertFalse(futureAssignment.assigned)
        XCTAssertEqual(futureAssignment.reason, "not_yet_started")

        let suspended = APRollout(id: "r7", status: .suspended, percentage: 100, seed: "s")
        XCTAssertEqual(evaluator.state(of: suspended, at: now), .suspended)
        XCTAssertFalse(evaluator.isAssigned(suspended, context: betaContext))
        let cancelled = APRollout(id: "r8", status: .cancelled, percentage: 100, seed: "s")
        XCTAssertEqual(evaluator.state(of: cancelled, at: now), .cancelled)
        let ended = APRollout(id: "r9", percentage: 100, seed: "s", endAt: now.addingTimeInterval(-1))
        XCTAssertEqual(evaluator.state(of: ended, at: now), .completed)
        XCTAssertFalse(evaluator.isAssigned(ended, context: betaContext))

        // Scheduled percentage changes use the latest due change and stay deterministic.
        let later = now.addingTimeInterval(3600)
        XCTAssertEqual(evaluator.effectivePercentage(rollout, now: now), 60)
        XCTAssertEqual(evaluator.effectivePercentage(rollout, now: later), 100)
        XCTAssertFalse(evaluator.isAssigned(rollout, context: context(installationID: "ap_inst_alpha", platform: "ios")))
        XCTAssertTrue(evaluator.isAssigned(rollout, context: context(installationID: "ap_inst_alpha", platform: "ios", time: later)))

        let policyOff = APRolloutPolicy(allowsLocalEvaluation: false)
        XCTAssertFalse(evaluator.isAssigned(rollout, context: betaContext, policy: policyOff))
    }

    func testRolloutManagerEvaluatesConfiguredRollouts() async {
        let manager = APRolloutManager()
        let rollout = APRollout(id: "r1", name: "Search", percentage: 75, seed: "spring-rollout", platforms: ["ios"])
        await manager.configure(rollouts: [rollout])
        let alpha = await manager.assignment(rolloutID: "r1", context: context(installationID: "ap_inst_alpha"))
        XCTAssertEqual(alpha?.assigned, true)
        XCTAssertEqual(alpha?.bucket, 7138)
        let unknown = await manager.assignment(rolloutID: "missing", context: context())
        XCTAssertNil(unknown)
        let betaAtSixty = APRollout(id: "r2", percentage: 60, seed: "spring-rollout")
        await manager.configure(rollouts: [betaAtSixty])
        let assigned = await manager.isAssigned(rolloutID: "r2", context: context(installationID: "ap_inst_beta"))
        let notAssigned = await manager.isAssigned(rolloutID: "r2", context: context(installationID: "ap_inst_alpha"))
        XCTAssertTrue(assigned)
        XCTAssertFalse(notAssigned)
        let all = await manager.allAssignments(context: context(installationID: "ap_inst_beta"))
        XCTAssertEqual(all.count, 1)
        let stored = await manager.rollout("r2")
        XCTAssertEqual(stored?.id, "r2")
    }

    // MARK: - Releases

    func testReleaseManagerUsesAuthorizedChannelAndLocalCatalog() async {
        let manager = APReleaseManager()
        let initial = await manager.currentChannel
        XCTAssertNil(initial)
        let snapshot = makeTestSnapshot(
            release: APReleaseState(channelKey: "production", channelName: "Production", eligible: true),
            authorized: makeTestAuthorizedState(release: APReleaseState(channelKey: "beta", channelName: "Beta", eligible: true, reason: nil, minimumSupportedVersion: "1.0.0", minimumBuildNumber: "10", recommendedVersion: "2.0.0"))
        )
        await manager.apply(snapshot)
        let current = await manager.current
        XCTAssertEqual(current.channelKey, "beta")
        XCTAssertEqual(current.channel, .beta)
        let betaEligible = await manager.isEligible(for: .beta)
        let productionEligible = await manager.isEligible(for: .production)
        XCTAssertTrue(betaEligible)
        XCTAssertFalse(productionEligible)
        let requested = await manager.requestedChannel(for: .nightly)
        XCTAssertEqual(requested, "nightly")

        await manager.configure(configuration: APReleaseConfiguration(
            channels: [APReleaseChannel(key: "beta", name: "Beta", builtIn: "beta")],
            releases: [
                APReleaseMetadata(version: "1.0.0", buildNumber: "100", channelKeys: ["beta"]),
                APReleaseMetadata(version: "2.0.0", buildNumber: "200", channelKeys: ["beta", "production"])
            ]
        ))
        let metadata = await manager.currentReleaseMetadata
        XCTAssertEqual(metadata?.version, "2.0.0")

        let policy = APReleasePolicy(allowedChannels: [.production], allowsChannelRequest: true)
        XCTAssertFalse(policy.permitsChannelRequest(.beta))
        XCTAssertTrue(policy.permitsChannelRequest(.production))
        let restrictedPolicy = APReleasePolicy(allowsChannelRequest: false)
        XCTAssertFalse(restrictedPolicy.permitsChannelRequest(.production))

        // Ineligible channels are never reported as current even if a catalog lists them.
        await manager.apply(makeTestSnapshot(release: APReleaseState(channelKey: "beta", channelName: "Beta", eligible: false, reason: "missing_required_capability")))
        let ineligible = await manager.currentChannel
        XCTAssertNil(ineligible)
        let requestedIneligible = await manager.requestedChannel(for: .beta)
        XCTAssertNil(requestedIneligible)
        let requestedAllowed = await manager.requestedChannel(for: .production)
        XCTAssertEqual(requestedAllowed, "production")
    }

    // MARK: - Events

    func testEventManagerFanOutBoundsBufferAndCancellation() async {
        let manager = APEventManager(capacity: 4)
        let subscriptionA = manager.subscribe()
        let subscriptionB = manager.subscribe()
        XCTAssertEqual(manager.subscriberCount, 2)
        XCTAssertEqual(manager.bufferCapacity, 4)

        for index in 0..<10 {
            manager.emit(.error("message \(index)"))
        }

        var iteratorA = subscriptionA.makeAsyncIterator()
        var receivedA: [APEvent] = []
        for _ in 0..<4 {
            if let event = await iteratorA.next() {
                receivedA.append(event)
            }
        }
        XCTAssertEqual(receivedA, [.error("message 6"), .error("message 7"), .error("message 8"), .error("message 9")])

        var iteratorB = subscriptionB.makeAsyncIterator()
        let firstB = await iteratorB.next()
        XCTAssertEqual(firstB, .error("message 6"))

        subscriptionA.cancel()
        XCTAssertEqual(manager.subscriberCount, 1)
        subscriptionA.cancel() // Idempotent.
        XCTAssertEqual(manager.subscriberCount, 1)

        manager.emit(.accessStateChanged(.authorized))
        let nextB = await iteratorB.next()
        XCTAssertEqual(nextB, .error("message 7"))
        let afterB = await iteratorB.next()
        XCTAssertEqual(afterB, .error("message 8"))
        let afterB2 = await iteratorB.next()
        XCTAssertEqual(afterB2, .error("message 9"))
        let finalB = await iteratorB.next()
        XCTAssertEqual(finalB, .accessStateChanged(.authorized))

        subscriptionB.cancel()
        XCTAssertEqual(manager.subscriberCount, 0)

        // A third observer created through makeAsyncIterator is unregistered when finished.
        let iteratorC = manager.makeAsyncIterator()
        XCTAssertEqual(manager.subscriberCount, 1)
        manager.finishAll()
        XCTAssertEqual(manager.subscriberCount, 0)
        _ = iteratorC

        // Events never expose secrets in descriptions.
        let sensitive = APEvent.error("token=supersecret")
        XCTAssertTrue(sensitive.summary.contains("[redacted]"))
        XCTAssertFalse(sensitive.summary.contains("supersecret"))
        XCTAssertEqual(sensitive.type, .error)
        XCTAssertEqual(APEvent.accessStateChanged(.authorized).type, .accessStateChanged)
        XCTAssertEqual(APEvent.featureFlagsUpdated.type, .featureFlagsUpdated)
        XCTAssertEqual(APEvent.remoteConfigurationUpdated.type, .remoteConfigurationUpdated)
        XCTAssertEqual(APEvent.authorizationRevoked.type, .authorizationRevoked)
        XCTAssertEqual(APEvent.snapshotUpdated(APSnapshotRevision("rev-1")).type, .snapshotUpdated)
    }
}
