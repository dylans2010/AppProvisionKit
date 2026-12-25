import XCTest
@testable import AppProvisionKit

// MARK: - Shared snapshot builders for the expanded subsystem tests

func makeTestSnapshot(
    applicationID: String = "ap_app_test",
    environment: APEnvironment = .production,
    issuedAt: Date = APFixtures.baseDate,
    expiresAt: Date = APFixtures.baseDate.addingTimeInterval(300),
    revision: String = "rev-1",
    maintenance: APMaintenanceState = .inactive,
    announcements: [APAnnouncement] = [],
    release: APReleaseState = APReleaseState(channelKey: "production", channelName: "Production", eligible: true),
    update: APUpdateRequirement = APUpdateRequirement(level: .upToDate, message: "The application is up to date."),
    features: [String: APFeatureFlagSnapshot] = [:],
    configuration: APConfigurationSnapshot = APConfigurationSnapshot(),
    authorizationError: String? = nil,
    authorized: APSnapshotAuthorizedState? = nil
) -> APApplicationSnapshot {
    let publicState = APSnapshotPublicState(
        application: APSnapshotApplication(id: applicationID, name: "Test App", bundleIdentifier: "com.example.test"),
        environment: environment.rawValue,
        serverTime: issuedAt,
        policy: APSnapshotPolicy(mode: "access_code_required", revision: 1, authorizationGeneration: 1, provisioningEnabled: true),
        policyToken: "policy-token",
        capabilitiesKnown: ["cloud.sync", "developer.tools", "experimental.features"],
        maintenance: maintenance,
        announcements: announcements,
        release: release,
        update: update,
        features: features,
        configuration: configuration,
        authorizationError: authorizationError
    )
    return APApplicationSnapshot(
        applicationID: applicationID,
        environment: environment,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        snapshotRevision: revision,
        publicState: publicState,
        authorized: authorized
    )
}

func makeTestAuthorizedState(
    activeCapabilities: [String] = [],
    capabilities: [String: APCapabilityStatus] = [:],
    profiles: [APSnapshotProfileRef] = [],
    groups: [APSnapshotGroupRef] = [],
    features: [String: APFeatureFlagSnapshot]? = nil,
    configuration: APConfigurationSnapshot? = nil,
    announcements: [APAnnouncement]? = nil,
    release: APReleaseState? = nil,
    maintenance: APMaintenanceState? = nil,
    update: APUpdateRequirement? = nil
) -> APSnapshotAuthorizedState {
    APSnapshotAuthorizedState(
        authorization: APSnapshotAuthorization(authorizationID: "ap_aut_test", sessionID: "ap_ses_test", installationID: "ap_inst_test", expiresAt: APFixtures.baseDate.addingTimeInterval(600), deviceBound: true),
        capabilities: capabilities,
        activeCapabilities: activeCapabilities,
        profiles: profiles,
        groups: groups,
        features: features ?? [:],
        configuration: configuration ?? APConfigurationSnapshot(revision: 1, values: [:]),
        release: release ?? APReleaseState(channelKey: "production", channelName: "Production", eligible: true),
        update: update ?? APUpdateRequirement(level: .upToDate, message: "The application is up to date."),
        maintenance: maintenance ?? .inactive,
        announcements: announcements ?? []
    )
}

final class AdvancedProvisioningTests: XCTestCase {
    private let now = APFixtures.baseDate

    // MARK: - Profiles

    private func profile(
        id: String,
        name: String = "Profile",
        precedence: Int = 0,
        environments: [APEnvironment] = [.production],
        grants: [String] = [],
        denies: [String] = [],
        groups: [String] = [],
        accessDuration: Int? = nil,
        sessionDuration: Int? = nil,
        deviceBinding: Bool = false,
        allowOffline: Bool = true,
        minAppVersion: String? = nil,
        maxAppVersion: String? = nil,
        activationAt: Date? = nil,
        expiresAt: Date? = nil,
        enabled: Bool = true,
        archived: Bool = false
    ) -> APProvisioningProfile {
        APProvisioningProfile(
            id: id,
            name: name,
            environments: environments,
            precedence: precedence,
            accessDurationSeconds: accessDuration,
            sessionDurationSeconds: sessionDuration,
            capabilityGrants: grants,
            capabilityDenies: denies,
            groupIds: groups,
            deviceBindingRequired: deviceBinding,
            allowOfflineAuthorization: allowOffline,
            minimumAppVersion: minAppVersion,
            maximumAppVersion: maxAppVersion,
            activationAt: activationAt,
            expiresAt: expiresAt,
            enabled: enabled,
            archived: archived
        )
    }

    func testProfilePrecedenceUsesHighestPrecedenceAndTieBreaksById() {
        let profiles = [
            profile(id: "b", precedence: 10, grants: ["cloud.sync"], accessDuration: 100),
            profile(id: "a", precedence: 10, grants: ["early.access"], accessDuration: 200),
            profile(id: "c", precedence: 30, grants: ["developer.tools"], deviceBinding: true),
            profile(id: "d", precedence: 20, grants: ["advanced.export"], allowOffline: false)
        ]
        let resolution = APProvisioningProfileEvaluator().evaluate(
            profiles: profiles,
            assignedProfileIDs: ["b", "a", "c", "d"],
            environment: .production,
            appVersion: "1.0.0",
            buildNumber: "10",
            now: now
        )
        XCTAssertEqual(resolution.applicable.map { $0.id }, ["c", "d", "a", "b"])
        XCTAssertEqual(resolution.grantedCapabilities, ["advanced.export", "cloud.sync", "developer.tools", "early.access"])
        XCTAssertTrue(resolution.deviceBindingRequired)
        XCTAssertFalse(resolution.allowOfflineAuthorization)
        XCTAssertEqual(resolution.accessDurationSeconds, 100)
        XCTAssertTrue(resolution.hasCapability("cloud.sync"))
    }

    func testProfileExplicitDenyWinsOverGrantsFromOtherProfiles() {
        let profiles = [
            profile(id: "grant", precedence: 50, grants: ["cloud.sync", "developer.tools"]),
            profile(id: "deny", precedence: 10, grants: ["early.access"], denies: ["cloud.sync"])
        ]
        let resolution = APProvisioningProfileEvaluator().evaluate(
            profiles: profiles,
            assignedProfileIDs: ["grant", "deny"],
            environment: .production,
            now: now
        )
        XCTAssertEqual(resolution.applicable.map { $0.id }, ["grant", "deny"])
        XCTAssertEqual(resolution.deniedCapabilities, ["cloud.sync"])
        XCTAssertEqual(resolution.grantedCapabilities, ["developer.tools", "early.access"])
        XCTAssertFalse(resolution.hasCapability("cloud.sync"))
        XCTAssertTrue(resolution.hasCapability("developer.tools"))
    }

    func testProfileStatesExcludeInactiveScheduledExpiredAndVersionIncompatible() {
        let evaluator = APProvisioningProfileEvaluator()
        let active = profile(id: "active", minAppVersion: "1.0.0", maxAppVersion: "2.0.0")
        let scheduled = profile(id: "scheduled", activationAt: now.addingTimeInterval(3600))
        let expired = profile(id: "expired", expiresAt: now.addingTimeInterval(-1))
        let disabled = profile(id: "disabled", enabled: false)
        let archived = profile(id: "archived", archived: true)
        let wrongEnvironment = profile(id: "env", environments: [.beta])
        let wrongVersion = profile(id: "version", minAppVersion: "3.0.0")

        XCTAssertEqual(evaluator.state(of: active, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .active)
        XCTAssertEqual(evaluator.state(of: scheduled, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .scheduled)
        XCTAssertEqual(evaluator.state(of: expired, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .expired)
        XCTAssertEqual(evaluator.state(of: disabled, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .disabled)
        XCTAssertEqual(evaluator.state(of: archived, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .archived)
        XCTAssertEqual(evaluator.state(of: wrongEnvironment, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .excluded)
        XCTAssertEqual(evaluator.state(of: wrongVersion, environment: .production, appVersion: "1.5.0", buildNumber: "10", now: now), .excluded)

        let resolution = evaluator.evaluate(
            profiles: [active, scheduled, expired, disabled, archived, wrongEnvironment, wrongVersion],
            assignedProfileIDs: ["active", "scheduled", "expired", "disabled", "archived", "env", "version", "unknown"],
            environment: .production,
            appVersion: "1.5.0",
            buildNumber: "10",
            now: now
        )
        XCTAssertEqual(resolution.applicable.map { $0.id }, ["active"])
        XCTAssertEqual(Set(resolution.excludedProfileIDs), ["scheduled", "expired", "disabled", "archived", "env", "version"])
    }

    func testProfileManagerEvaluatesOnlyAssignedProfilesFromSignedSnapshot() async throws {
        let manager = APProvisioningProfileManager()
        await manager.configure(profiles: [
            profile(id: "p1", precedence: 5, grants: ["cloud.sync"]),
            profile(id: "p2", precedence: 1, grants: ["developer.tools"])
        ])
        let snapshot = makeTestSnapshot(authorized: makeTestAuthorizedState(profiles: [
            APSnapshotProfileRef(id: "p1", name: "Internal", precedence: 5, revision: 2)
        ]))
        await manager.apply(snapshot)
        let active = await manager.activeProfiles
        XCTAssertEqual(active.map { $0.id }, ["p1"])
        let resolution = await manager.evaluateActive(environment: .production, now: now)
        XCTAssertEqual(resolution.grantedCapabilities, ["cloud.sync"])
        let state = await manager.state(of: "p1", environment: .production, now: now)
        XCTAssertEqual(state, .active)
        XCTAssertEqual(APProvisioningProfile.exampleProfileNames.count, 7)
        XCTAssertTrue(APProvisioningProfile.exampleProfileNames.contains("Public Beta"))
    }

    // MARK: - Groups

    func testGroupEvaluatorUsesOnlyActiveUnexpiredMemberships() async {
        let groups = [
            APAccessGroup(id: "g1", name: "Beta Testers", environments: [.production], capabilities: ["cloud.sync"]),
            APAccessGroup(id: "g2", name: "Expired Group", environments: [.production]),
            APAccessGroup(id: "g3", name: "Archived", environments: [.production], archived: true),
            APAccessGroup(id: "g4", name: "Beta Env Only", environments: [.beta])
        ]
        let memberships = [
            APAccessGroupMembership(groupId: "g1", memberId: "ap_inst_test", environment: .production, status: .active),
            APAccessGroupMembership(groupId: "g2", memberId: "ap_inst_test", environment: .production, status: .active, expiresAt: now.addingTimeInterval(-10)),
            APAccessGroupMembership(groupId: "g3", memberId: "ap_inst_test", environment: .production, status: .active),
            APAccessGroupMembership(groupId: "g4", memberId: "ap_inst_test", environment: .production, status: .active),
            APAccessGroupMembership(groupId: "g1", memberId: "ap_inst_other", environment: .production, status: .active)
        ]
        let evaluator = APAccessGroupEvaluator()
        let ids = evaluator.activeGroupIDs(groups: groups, memberships: memberships, environment: .production, now: now)
        XCTAssertEqual(ids, ["g1"])

        let restricted = APAccessGroup(
            id: "g5",
            name: "Restricted",
            environments: [.production],
            capabilities: ["cloud.sync", "early.access"],
            restrictions: APAccessGroupRestrictions(deniedCapabilities: ["early.access"])
        )
        let statuses = evaluator.evaluateCapabilities(groups: [restricted], activeGroupIDs: ["g5"])
        XCTAssertEqual(statuses["early.access"]?.status, .denied)
        XCTAssertEqual(statuses["cloud.sync"]?.status, .granted)

        let manager = APAccessGroupManager()
        let snapshot = makeTestSnapshot(authorized: makeTestAuthorizedState(groups: [APSnapshotGroupRef(id: "g1", name: "Beta Testers")]))
        await manager.apply(snapshot)
        let member = await manager.isMember(of: "g1")
        XCTAssertTrue(member)
    }

    func testGroupManagerReadsAuthoritativeSnapshotMembershipOnly() async {
        let manager = APAccessGroupManager()
        let snapshot = makeTestSnapshot(authorized: makeTestAuthorizedState(groups: [APSnapshotGroupRef(id: "g1", name: "Beta Testers")]))
        await manager.apply(snapshot)
        let isMember = await manager.isMember(of: "g1")
        let isOther = await manager.isMember(of: "g2")
        let ids = await manager.activeGroupIDs
        XCTAssertTrue(isMember)
        XCTAssertFalse(isOther)
        XCTAssertEqual(ids, ["g1"])
        await manager.configure(groups: [APAccessGroup(id: "g1", name: "Local", capabilities: ["cloud.sync"])], memberships: [])
        let local = await manager.evaluateActiveGroupIDs(installationID: "ap_inst_test", environment: .production, now: now)
        XCTAssertEqual(local, [])
    }

    // MARK: - Capabilities

    func testCapabilityEvaluatorExplicitDenyWinsAndExpiryIsReported() {
        let groups = [APAccessGroup(id: "grp", name: "Group", environments: [.production], capabilities: ["experimental.features"])]
        let profiles = [profile(id: "prof", grants: ["advanced.export"])]
        let grants = [
            APCapabilityGrant(id: "grant1", capabilityId: "cloud.sync", environment: "production", expiresAt: now.addingTimeInterval(600)),
            APCapabilityGrant(id: "expired1", capabilityId: "early.access", expiresAt: now.addingTimeInterval(-1)),
            APCapabilityGrant(id: "deny1", capabilityId: "cloud.sync", denied: true),
            APCapabilityGrant(id: "beta", capabilityId: "developer.tools", environment: "beta")
        ]
        let result = APCapabilityEvaluator().evaluate(
            grants: grants,
            profiles: profiles,
            groups: groups,
            groupIDs: ["grp"],
            profileIDs: ["prof"],
            environment: "production",
            now: now
        )
        XCTAssertEqual(result["cloud.sync"]?.status, .denied)
        XCTAssertEqual(result["cloud.sync"]?.reason, "explicit_deny")
        XCTAssertEqual(result["early.access"]?.status, .expired)
        XCTAssertEqual(result["experimental.features"]?.status, .granted)
        XCTAssertEqual(result["advanced.export"]?.status, .granted)
        XCTAssertEqual(result["developer.tools"]?.status, nil)
    }

    func testCapabilityPolicyAppliesExplicitDenyToNeverGrantedCapability() {
        let policy = APCapabilityPolicy(granted: ["cloud.sync"], denied: ["developer.tools"])
        let context = APFeatureFlagContext(applicationID: "ap_app_test", environment: .production, installationID: "ap_inst_test", now: now)
        let statuses = APCapabilityEvaluator().evaluate(policy: policy, context: context)
        XCTAssertEqual(statuses["cloud.sync"]?.status, .granted)
        XCTAssertEqual(statuses["developer.tools"]?.status, .denied)
    }

    func testCapabilityManagerRequiresVerifiedSnapshotAndHonorsDenies() async {
        let manager = APCapabilityManager()
        let before = await manager.has(.cloudSync)
        XCTAssertFalse(before)
        let snapshot = makeTestSnapshot(authorized: makeTestAuthorizedState(
            activeCapabilities: ["cloud.sync", "developer.tools"],
            capabilities: [
                "cloud.sync": APCapabilityStatus(capabilityId: "cloud.sync", status: .granted, sources: ["snapshot"], expiresAt: nil, reason: nil),
                "developer.tools": APCapabilityStatus(capabilityId: "developer.tools", status: .denied, sources: ["profile:p1"], expiresAt: nil, reason: "explicit_deny"),
                "early.access": APCapabilityStatus(capabilityId: "early.access", status: .expired, sources: ["direct:code"], expiresAt: now.addingTimeInterval(-1), reason: "expired")
            ]
        ))
        await manager.apply(snapshot)
        let cloud = await manager.has(.cloudSync)
        let developer = await manager.has(.developerTools)
        let early = await manager.has("early.access")
        XCTAssertTrue(cloud)
        XCTAssertFalse(developer)
        XCTAssertFalse(early)
        let active = await manager.activeCapabilities
        XCTAssertEqual(active, [.cloudSync])
        let deniedStatus = await manager.status(of: .developerTools)
        XCTAssertEqual(deniedStatus.status, .denied)
        let missingStatus = await manager.status(of: APCapabilityID("not.registered"))
        XCTAssertEqual(missingStatus.status, .notGranted)

        // A snapshot without an authorized section clears all grants.
        await manager.apply(makeTestSnapshot())
        let afterPublicOnly = await manager.has(.cloudSync)
        XCTAssertFalse(afterPublicOnly)
    }

    // MARK: - Advanced access codes

    func testCodeTemplateValidationAndNestedExpirationDecoding() throws {
        let invalid = APCodeTemplate(name: "", generator: APCodeGeneratorOptions(randomLength: 4), capabilityGrants: ["cloud.sync"], capabilityDenies: ["cloud.sync"])
        let errors = invalid.validationErrors()
        XCTAssertTrue(errors.contains { $0.contains("Template names") })
        XCTAssertTrue(errors.contains { $0.contains("randomLength") })
        XCTAssertTrue(errors.contains { $0.contains("explicit denies") })

        let valid = APCodeTemplate(name: "Public Beta", generator: APCodeGeneratorOptions(randomLength: 12))
        XCTAssertTrue(valid.validationErrors().isEmpty)

        let json = #"{"id":"t1","name":"Beta invites","generator":{"prefix":"BETA","suffix":"","randomLength":10,"uppercase":true,"lowercase":false,"numbers":true,"symbols":false,"customAlphabet":"","separator":"-","groupSize":5,"caseSensitive":false,"excludeAmbiguous":true},"expirationPolicy":{"expiresInSeconds":3600},"authorizationDurationSeconds":86400,"capabilityGrants":["cloud.sync"],"capabilityDenies":[],"profileIds":["p1"],"groupIds":["g1"],"deviceBindingRequired":null}"#
        let decoded = try JSONDecoder().decode(APCodeTemplate.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.name, "Beta invites")
        XCTAssertEqual(decoded.expiresInSeconds, 3600)
        XCTAssertEqual(decoded.authorizationDurationSeconds, 86_400)
        XCTAssertEqual(decoded.capabilityGrants, ["cloud.sync"])
        XCTAssertEqual(decoded.generator.randomLength, 10)
    }

    func testCodeUpgradePolicyMergeSemantics() throws {
        let existing = APCodeEntitlements(capabilityGrants: ["cloud.sync"], capabilityDenies: ["advanced.export"], profileIds: ["p1"], groupIds: ["g1"])
        let incoming = APCodeEntitlements(capabilityGrants: ["early.access", "cloud.sync"], capabilityDenies: [], profileIds: ["p2"], groupIds: ["g2"])

        let additive = try APCodeUpgradePolicy.additive.merge(existing: existing, incoming: incoming, isExistingAuthorization: true)
        XCTAssertEqual(additive.capabilityGrants, ["cloud.sync", "early.access"])
        XCTAssertEqual(additive.capabilityDenies, ["advanced.export"])
        XCTAssertEqual(additive.profileIds, ["p1", "p2"])
        XCTAssertEqual(additive.groupIds, ["g1", "g2"])
        XCTAssertFalse(additive.allows(.advancedExport))
        XCTAssertTrue(additive.allows(.cloudSync))

        XCTAssertThrowsError(try APCodeUpgradePolicy.reject.merge(existing: existing, incoming: incoming, isExistingAuthorization: true)) { error in
            XCTAssertEqual(error as? APCodeUpgradeError, .rejected)
        }
        let rejectedFirstUse = try APCodeUpgradePolicy.reject.merge(existing: APCodeEntitlements(), incoming: incoming, isExistingAuthorization: false)
        XCTAssertEqual(rejectedFirstUse.capabilityGrants, ["cloud.sync", "early.access"])

        let replace = APCodeUpgradePolicy(mode: .replace)
        let replaced = try replace.merge(existing: existing, incoming: APCodeEntitlements(capabilityGrants: ["early.access"], profileIds: ["p2"], groupIds: ["g2"]), isExistingAuthorization: true)
        XCTAssertEqual(replaced.capabilityGrants, ["early.access"])
        XCTAssertEqual(replaced.capabilityDenies, ["advanced.export"])
        XCTAssertEqual(replaced.profileIds, ["p2"])
        XCTAssertEqual(replaced.groupIds, ["g1", "g2"])

        let replaceProfiles = APCodeUpgradePolicy(mode: .replace, replaceProfileIds: ["p_admin"])
        let kept = try replaceProfiles.merge(existing: existing, incoming: APCodeEntitlements(capabilityGrants: ["early.access"], profileIds: ["p2"]), isExistingAuthorization: true)
        XCTAssertEqual(kept.profileIds, ["p_admin"])

        XCTAssertThrowsError(try replace.merge(existing: existing, incoming: APCodeEntitlements(capabilityGrants: ["advanced.export"]), isExistingAuthorization: true)) { error in
            guard case .invalidCombination = error as? APCodeUpgradeError else {
                return XCTFail("Expected invalid combination error")
            }
        }
    }

    func testCodeRotationPolicyTransitionBehavior() {
        let immediate = APCodeRotationPolicy(immediate: true, transitionPeriodSeconds: 0)
        XCTAssertTrue(immediate.validationErrors().isEmpty)
        XCTAssertTrue(immediate.isOldCodeDisabled(rotatedAt: now, now: now))

        let transition = APCodeRotationPolicy(immediate: false, transitionPeriodSeconds: 3600)
        XCTAssertTrue(transition.validationErrors().isEmpty)
        XCTAssertFalse(transition.isOldCodeDisabled(rotatedAt: now, now: now.addingTimeInterval(3599)))
        XCTAssertTrue(transition.isOldCodeDisabled(rotatedAt: now, now: now.addingTimeInterval(3600)))

        let invalid = APCodeRotationPolicy(immediate: false, transitionPeriodSeconds: 0)
        XCTAssertFalse(invalid.validationErrors().isEmpty)
    }

    func testCodeAssignmentScopeAndEntitlements() {
        let scope = APCodeScope(applicationIds: ["ap_app_a", "ap_app_b", "ap_app_a"], environments: [.production, .beta])
        XCTAssertEqual(scope.applicationIds, ["ap_app_a", "ap_app_b"])
        XCTAssertTrue(scope.allows(applicationID: "ap_app_a", environment: .production))
        XCTAssertFalse(scope.allows(applicationID: "ap_app_c", environment: .production))
        XCTAssertFalse(scope.allows(applicationID: "ap_app_a", environment: .development))

        let assignment = APCodeAssignment(
            scope: scope,
            profileIds: ["p1"],
            groupIds: ["g1"],
            capabilityGrants: ["cloud.sync", "cloud.sync"],
            capabilityDenies: ["early.access"],
            dependencies: [APCodeDependency(type: .existingAuthorization), APCodeDependency(type: .existingCapability, targetId: "cloud.sync")],
            upgradePolicy: .additive,
            rotationPolicy: APCodeRotationPolicy()
        )
        XCTAssertTrue(assignment.validationErrors().isEmpty)
        XCTAssertEqual(assignment.entitlements.capabilityGrants, ["cloud.sync"])
        XCTAssertFalse(assignment.entitlements.allows(.earlyAccess))
        XCTAssertTrue(assignment.entitlements.allows(.cloudSync))

        let emptyScope = APCodeAssignment(scope: APCodeScope(applicationIds: [], environments: [.production]))
        XCTAssertFalse(emptyScope.validationErrors().isEmpty)
    }

    func testProvisioningLinkParsingTreatsInputAsUntrusted() throws {
        let link = try APProvisioningLink.parse("https://provision.example.com/access?ref=abcDEF123456&campaign=beta&source=email")
        XCTAssertEqual(link.reference, "abcDEF123456")
        XCTAssertEqual(link.campaignID, "beta")
        XCTAssertEqual(link.metadata["source"], "email")
        XCTAssertEqual(link.host, "provision.example.com")
        XCTAssertFalse(link.redactedDescription.contains("abcDEF123456"))
        XCTAssertEqual(link.description, link.redactedDescription)

        XCTAssertThrowsError(try APProvisioningLink.parse("https://provision.example.com/access?code=APP-1234-5678")) { error in
            guard case .sensitiveParameterNotAllowed = error as? APProvisioningLinkError else {
                return XCTFail("Expected sensitive parameter rejection, got \(error)")
            }
        }
        XCTAssertThrowsError(try APProvisioningLink.parse("http://provision.example.com/access?ref=abcDEF123456")) { error in
            XCTAssertEqual(error as? APProvisioningLinkError, .unsupportedScheme("http"))
        }
        XCTAssertThrowsError(try APProvisioningLink.parse("https://user:pass@provision.example.com/access?ref=abcDEF123456")) { error in
            XCTAssertEqual(error as? APProvisioningLinkError, .credentialsNotAllowed)
        }
        XCTAssertThrowsError(try APProvisioningLink.parse("https://provision.example.com/access?ref=short")) { error in
            XCTAssertEqual(error as? APProvisioningLinkError, .invalidReference)
        }
        XCTAssertThrowsError(try APProvisioningLink.parse("https://provision.example.com/access")) { error in
            XCTAssertEqual(error as? APProvisioningLinkError, .missingReference)
        }
        XCTAssertThrowsError(try APProvisioningLink.parse("https://evil.example.com/access?ref=abcDEF123456", allowedHosts: ["provision.example.com"])) { error in
            XCTAssertEqual(error as? APProvisioningLinkError, .hostNotAllowed)
        }
        // Custom schemes are accepted only when the developer explicitly allows them.
        let custom = try APProvisioningLink.parse("myapp://open?ref=abcDEF123456", allowedSchemes: ["myapp"])
        XCTAssertEqual(custom.reference, "abcDEF123456")
        let payload = Data(#"{"ref":"abcDEF123456","campaign":"launch","metadata":{"locale":"en"}}"#.utf8)
        let decoded = try APProvisioningLink.parse(payload: payload)
        XCTAssertEqual(decoded.reference, "abcDEF123456")
        XCTAssertEqual(decoded.metadata["locale"], "en")
    }

    // MARK: - Access requests

    func testAccessRequestResultAndStatusSemantics() {
        let pending = APAccessRequestResult(requestID: "ap_req_1", status: .pending)
        XCTAssertFalse(pending.isAuthorized)
        XCTAssertFalse(pending.description.contains("token"))
        let claimed = APAccessRequestResult(requestID: "ap_req_1", status: .completed, authorizationToken: "token", authorizationID: "aut", sessionID: "ses")
        XCTAssertTrue(claimed.isAuthorized)
        XCTAssertFalse(APAccessRequestStatus.pending.isFinal)
        XCTAssertTrue(APAccessRequestStatus.denied.isFinal)
        XCTAssertTrue(APAccessRequestStatus.approved.isClaimable)
        XCTAssertFalse(APAccessRequestStatus.pending.isClaimable)
    }

    // MARK: - Maintenance

    func testMaintenanceLocalEvaluationHonorsRestrictedProfilesAndScope() async {
        let manager = APMaintenanceManager(clock: TestClock(now))
        let policy = APMaintenancePolicy(
            name: "Upgrade",
            reason: "database",
            message: "The service is being upgraded.",
            environment: .production,
            platforms: ["iOS"],
            channelKeys: ["production"],
            startsAt: now.addingTimeInterval(-60),
            expectedEndAt: now.addingTimeInterval(3600),
            restrictedAccess: true,
            allowedProfileIds: ["p_admin"],
            allowedInstallationIds: ["ap_inst_vip"]
        )
        await manager.configure(policies: [policy])
        let regular = APFeatureFlagContext(applicationID: "ap_app_test", environment: .production, installationID: "ap_inst_regular", platform: "ios", appVersion: "1.0.0", buildNumber: "10", channelKey: "production", now: now)
        let stateRegular = await manager.evaluateLocal(context: regular, profileIDs: ["p_user"])
        XCTAssertTrue(stateRegular.active)
        XCTAssertEqual(stateRegular.message, "The service is being upgraded.")
        XCTAssertTrue(stateRegular.restrictedAccess)
        let stateProfile = await manager.evaluateLocal(context: regular, profileIDs: ["p_admin"])
        XCTAssertFalse(stateProfile.active)
        let stateVip = await manager.evaluateLocal(context: APFeatureFlagContext(applicationID: "ap_app_test", environment: .production, installationID: "ap_inst_vip", platform: "ios", appVersion: "1.0.0", buildNumber: "10", channelKey: "production", now: now))
        XCTAssertFalse(stateVip.active)
        let wrongPlatform = await manager.evaluateLocal(context: APFeatureFlagContext(applicationID: "ap_app_test", environment: .production, installationID: "ap_inst_regular", platform: "android", appVersion: "1.0.0", buildNumber: "10", channelKey: "production", now: now))
        XCTAssertFalse(wrongPlatform.active)
        let afterWindow = await manager.evaluateLocal(context: APFeatureFlagContext(applicationID: "ap_app_test", environment: .production, installationID: "ap_inst_regular", platform: "ios", appVersion: "1.0.0", buildNumber: "10", channelKey: "production", now: now.addingTimeInterval(7200)))
        XCTAssertFalse(afterWindow.active)
    }

    func testMaintenanceAndEmergencyStateFromSnapshot() async {
        let manager = APMaintenanceManager()
        let emergency = APEmergencyPolicy(suspendRedemptions: true, suspendAccessRequests: true, revokeAuthorizations: true)
        let maintenance = APMaintenanceState(active: true, message: "Maintenance", reason: "Upgrade", supportURL: "https://status.example.com", expectedEndAt: now.addingTimeInterval(600), restrictedAccess: false, emergency: emergency)
        let snapshot = makeTestSnapshot(maintenance: maintenance)
        await manager.apply(snapshot)
        let state = await manager.state
        XCTAssertTrue(state.active)
        XCTAssertEqual(state.emergency?.suspendRedemptions, true)
        let controller = await manager.emergencyController
        XCTAssertTrue(controller.suspendsRedemptions)
        XCTAssertTrue(controller.suspendsAccessRequests)
        XCTAssertTrue(controller.shouldRevokeAuthorization(issuedAt: now.addingTimeInterval(-10), revocationCutoff: now))
        XCTAssertFalse(controller.shouldRevokeAuthorization(issuedAt: now.addingTimeInterval(10), revocationCutoff: now))
    }

    // MARK: - Announcements

    private func announcement(id: String, priority: APAnnouncementPriority, activationAt: Date? = nil, expiresAt: Date? = nil, dismissalPolicy: APAnnouncementDismissalPolicy = .dismissible, dismissDurationSeconds: Int? = nil) -> APAnnouncement {
        APAnnouncement(id: id, title: "Title \(id)", message: "Message \(id)", priority: priority, kind: .general, activationAt: activationAt, expiresAt: expiresAt, action: APAnnouncementAction(label: "Details", url: "https://example.com/details"), dismissalPolicy: dismissalPolicy, dismissDurationSeconds: dismissDurationSeconds)
    }

    func testAnnouncementExpirationSortingAndDismissalPersistence() async {
        let store = InMemorySecureStore()
        let clock = TestClock(now)
        let high = announcement(id: "a1", priority: .high, expiresAt: now.addingTimeInterval(3600), dismissDurationSeconds: 60)
        let normal = announcement(id: "a2", priority: .normal, dismissalPolicy: .sticky)
        let expired = announcement(id: "a3", priority: .critical, expiresAt: now.addingTimeInterval(-1))
        let scheduled = announcement(id: "a4", priority: .critical, activationAt: now.addingTimeInterval(3600))
        let snapshot = makeTestSnapshot(announcements: [normal, expired, scheduled, high])

        let manager = APAnnouncementManager(store: store, clock: clock)
        await manager.apply(snapshot)
        let active = await manager.active
        XCTAssertEqual(active.map { $0.id }, ["a1", "a2"])

        let stickyDismissed = await manager.dismiss("a2")
        XCTAssertFalse(stickyDismissed)
        let dismissed = await manager.dismiss("a1")
        XCTAssertTrue(dismissed)
        let afterDismiss = await manager.active
        XCTAssertEqual(afterDismiss.map { $0.id }, ["a2"])
        let stateOfDismissed = await manager.state(of: high)
        XCTAssertEqual(stateOfDismissed, .dismissed)
        let stateOfExpired = await manager.state(of: expired)
        XCTAssertEqual(stateOfExpired, .expired)
        let stateOfScheduled = await manager.state(of: scheduled)
        XCTAssertEqual(stateOfScheduled, .scheduled)

        // Dismissal state persists across managers sharing secure storage.
        let second = APAnnouncementManager(store: store, clock: clock)
        await second.apply(snapshot)
        let persisted = await second.active
        XCTAssertEqual(persisted.map { $0.id }, ["a2"])

        // After the dismissal duration, the announcement becomes active again.
        clock.advance(61)
        let restored = await manager.active
        XCTAssertEqual(restored.map { $0.id }, ["a1", "a2"])

        // Audience targeting helper.
        let audience = APAnnouncementAudience(platforms: ["iOS"], groupIDs: ["g1"], channelKeys: ["beta"])
        XCTAssertTrue(audience.matches(platform: "ios", groupIDs: ["g1", "g2"], channelKey: "beta"))
        XCTAssertFalse(audience.matches(platform: "android", groupIDs: ["g1"], channelKey: "beta"))
        XCTAssertFalse(audience.matches(platform: "ios", groupIDs: ["g9"], channelKey: "beta"))
        XCTAssertFalse(audience.matches(platform: "ios", groupIDs: ["g1"], channelKey: "production"))
        // Announcement actions are inert data: no automatic execution.
        XCTAssertEqual(high.action?.link?.host, "example.com")

        let stream = await manager.updates()
        var iterator = stream.makeAsyncIterator()
        let first = await iterator.next()
        XCTAssertEqual(first?.map { $0.id }, ["a1", "a2"])
    }

    // MARK: - Scheduling

    func testScheduleEvaluatorSeparatesTimeBasedAndWorkerOperations() {
        let evaluator = APScheduleEvaluator()
        let timeBased = APScheduledOperation.codeExpiration(codeID: "ap_code_1", at: now.addingTimeInterval(120)).schedule(id: "s1")
        XCTAssertFalse(timeBased.requiresWorker)
        XCTAssertEqual(evaluator.state(of: timeBased, now: now), .scheduled)
        XCTAssertEqual(evaluator.state(of: timeBased, now: now.addingTimeInterval(120)), .timeBasedEffective)
        XCTAssertTrue(evaluator.isCodeExpired(expiresAt: now.addingTimeInterval(-1), now: now))
        XCTAssertFalse(evaluator.isCodeExpired(expiresAt: now.addingTimeInterval(60), now: now))
        XCTAssertTrue(evaluator.isCodeActive(activationAt: now.addingTimeInterval(-1), now: now))
        XCTAssertFalse(evaluator.isCodeActive(activationAt: now.addingTimeInterval(60), now: now))

        let workerOperation = APScheduledOperation.configurationPublication(revision: 4, at: now)
        XCTAssertTrue(workerOperation.requiresWorker)
        let workerSchedule = workerOperation.schedule(id: "s2")
        XCTAssertEqual(evaluator.state(of: workerSchedule, now: now), .awaitingWorker)
        XCTAssertEqual(evaluator.state(of: workerSchedule, now: now.addingTimeInterval(-1)), .scheduled)
        let executed = APSchedule(id: "s3", operationType: .configurationPublish, runAt: now, requiresWorker: true, status: .executed)
        XCTAssertEqual(evaluator.state(of: executed, now: now), .executed)
        let cancelled = APSchedule(id: "s4", operationType: .rolloutChange, runAt: now, requiresWorker: true, status: .cancelled)
        XCTAssertEqual(evaluator.state(of: cancelled, now: now), .cancelled)

        let maintenance = APScheduledOperation.maintenanceWindow(policyID: "m1", startsAt: now, endsAt: now.addingTimeInterval(3600))
        XCTAssertEqual(maintenance.type, .maintenanceWindow)
        XCTAssertEqual(maintenance.targetID, "m1")
        XCTAssertFalse(maintenance.requiresWorker)
        XCTAssertEqual(maintenance.payload["endsAt"]?.stringValue, APDateCoding.string(from: now.addingTimeInterval(3600)))
        XCTAssertEqual(maintenance.runAt, now)

        let rollout = APScheduledOperation.rolloutChange(rolloutID: "r1", percentage: 25, at: now)
        XCTAssertEqual(rollout.payload["percentage"]?.intValue, 25)
    }

    func testScheduleManagerTracksDueAndAwaitingWorkerOperations() async {
        let clock = TestClock(now)
        let manager = APScheduleManager(clock: clock)
        await manager.add(.codeExpiration(codeID: "ap_code_1", at: now.addingTimeInterval(-10)), name: "Expire code", id: "s1")
        await manager.add(.configurationPublication(revision: 2, at: now.addingTimeInterval(-10)), name: "Publish config", id: "s2")
        await manager.add(.featureActivation(flagKey: "new.search.engine", at: now.addingTimeInterval(60)), name: "Enable search", id: "s3")

        let effective = await manager.timeBasedEffective()
        XCTAssertEqual(effective.map { $0.id }, ["s1"])
        let awaiting = await manager.awaitingWorker()
        XCTAssertEqual(awaiting.map { $0.id }, ["s2"])
        let states = await manager.states()
        let byID = Dictionary(uniqueKeysWithValues: states.map { ($0.schedule.id ?? "", $0.state) })
        XCTAssertEqual(byID["s1"], .timeBasedEffective)
        XCTAssertEqual(byID["s2"], .awaitingWorker)
        XCTAssertEqual(byID["s3"], .scheduled)

        clock.advance(61)
        let thirdState = await manager.state(of: "s3")
        XCTAssertEqual(thirdState, .timeBasedEffective)
        await manager.remove(id: "s3")
        let afterRemove = await manager.all()
        XCTAssertEqual(afterRemove.count, 2)
    }

    // MARK: - Security center

    func testSecurityAssessmentUsesDeterministicThresholds() async {
        let clock = TestClock(now)
        let center = APSecurityCenter(clock: clock)
        await center.configure(policy: APSecurityPolicy())
        for index in 0..<3 {
            await center.recordLocalEvent(type: .replayDetected, severity: .high, message: "Replay \(index) token=secret-value")
        }
        let events = await center.observedEvents(severityAtLeast: .high)
        XCTAssertEqual(events.count, 3)
        XCTAssertFalse(events[0].message.contains("secret-value"))
        let assessment = await center.assess()
        XCTAssertEqual(assessment.score, 35)
        XCTAssertEqual(assessment.riskLevel, .medium)
        XCTAssertTrue(assessment.factors.contains { $0.contains("Replay detections") })
        XCTAssertEqual(assessment.disclaimer, APSecurityCenter.assessmentDisclaimer)
        let diagnostics = await center.diagnostics()
        XCTAssertEqual(diagnostics.localEventCount, 3)
        XCTAssertEqual(diagnostics.highestSeverity, .high)
        XCTAssertEqual(diagnostics.lastAssessment?.score, 35)

        await center.clearLocalEvents()
        let cleared = await center.observedEvents()
        XCTAssertTrue(cleared.isEmpty)
        let afterClear = await center.assess()
        XCTAssertEqual(afterClear.score, 0)
        XCTAssertEqual(afterClear.riskLevel, .info)
    }

    func testSecurityAssessmentIncludesSnapshotRevocationSignals() async {
        let center = APSecurityCenter(clock: TestClock(now))
        let emergency = APEmergencyPolicy(suspendRedemptions: true, revokeAuthorizations: true)
        let snapshot = makeTestSnapshot(maintenance: APMaintenanceState(active: false, emergency: emergency), authorizationError: "revoked")
        await center.apply(snapshot)
        let assessment = await center.assess()
        XCTAssertEqual(assessment.score, 25)
        XCTAssertEqual(assessment.riskLevel, .low)
        XCTAssertEqual(assessment.factors.count, 2)
        let diagnostics = await center.diagnostics()
        XCTAssertEqual(diagnostics.snapshotAuthorizationError, "revoked")
        XCTAssertEqual(diagnostics.emergencyRevocationActive, true)
    }
}
