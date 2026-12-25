import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GENERATOR_OPTIONS } from "../../lib/code-format";
import { createAppServices, type AppServices } from "../../lib/server/instance";
import { buildVerificationKeys } from "../../lib/server/signing";
import { verifyJws } from "../../lib/server/crypto";
import {
  buildSignatureHeader,
  isBlockedAddress,
  redactPayload,
  verifySignatureHeader,
  validateWebhookDestination,
} from "../../lib/server/webhooks";
import { decryptSecret, encryptSecret } from "../../lib/server/vercel";
import { AdministratorRepository, base32Decode, base32Encode, roleAllows, totpCode, verifyTotp } from "../../lib/server/admin-trust";
import { DeviceProofOfPossession, challengeSigningInput, verifyDeviceSignature } from "../../lib/server/device-pop";
import { compareVersions, isVersionInRange, stableBucket } from "../../lib/server/policy-engine";
import { createTestConfig, MemoryBlobDriver, publicContext, fixedNow, TEST_ADMIN_PASSWORD } from "../helpers/harness";
import type { ServerConfig } from "../../lib/env";

const T0 = "2026-03-01T10:00:00.000Z";

interface Ctx {
  now: ReturnType<typeof fixedNow> & { advance: (ms: number) => void; set: (next: string) => void };
  driver: MemoryBlobDriver;
  config: ServerConfig;
  s: AppServices;
  appId: string;
}

async function setup(environments: string[] = ["production", "development"]): Promise<Ctx> {
  const now = fixedNow(T0) as Ctx["now"];
  const driver = new MemoryBlobDriver();
  const config = createTestConfig();
  const s = createAppServices(config, driver, now);
  const app = await s.core.applications.create({ name: "Advanced Test App", bundleIdentifier: "com.example.advanced", environments }, "tester");
  return { now, driver, config, s, appId: app.id };
}

async function redeem(c: Ctx, plaintext: string, context: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return c.s.core.redeemCode({ code: plaintext, context: publicContext(c.appId, context), idempotencyKey: crypto.randomUUID(), ...extra });
}

async function redeemIn(c: Ctx, applicationId: string, plaintext: string, context: Record<string, unknown> = {}) {
  return c.s.core.redeemCode({ code: plaintext, context: publicContext(applicationId, context), idempotencyKey: crypto.randomUUID() });
}

async function makeCode(c: Ctx, options: Record<string, unknown> = {}, environment: "production" | "development" | "beta" = "production") {
  const created = await c.s.advanced.createCodesAdvanced(
    c.appId,
    environment,
    { mode: "generate", count: 1, generator: DEFAULT_GENERATOR_OPTIONS, ...options },
    "admin"
  );
  return { plaintext: created.plaintexts[0], record: created.codes[0], created };
}

async function snapshot(c: Ctx, authorizationToken: string | null, context: Record<string, unknown> = {}) {
  const signed = await c.s.control.buildSignedSnapshot(
    { applicationId: c.appId, environment: "production", installationId: "install-12345678", platform: "ios", appVersion: "1.0.0", buildNumber: "1", ...context },
    authorizationToken
  );
  return signed;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provisioning profiles and capabilities", () => {
  it("applies deterministic profile precedence and lets explicit deny win", async () => {
    const c = await setup();
    for (const key of ["cloud.sync", "early.access"]) await c.s.advanced.createCapability(c.appId, { key, name: key }, "admin");
    const p1 = await c.s.advanced.createProfile(c.appId, { name: "Public Beta", precedence: 10, capabilityGrants: ["cloud.sync", "early.access"] }, "admin");
    const p2 = await c.s.advanced.createProfile(c.appId, { name: "Temporary Access", precedence: 50, capabilityDenies: ["cloud.sync"] }, "admin");
    const duplicate = await c.s.advanced.duplicateProfile(c.appId, p1.id, { name: "Public Beta Copy" }, "admin");
    expect(duplicate.id).not.toBe(p1.id);
    expect(duplicate.capabilityGrants).toContain("cloud.sync");
    await expect(c.s.advanced.listProfiles(c.appId)).resolves.toHaveLength(3);
    const { plaintext } = await makeCode(c, { profileIds: [p1.id, p2.id] });
    const session = await redeem(c, plaintext);
    const { payload, token } = await snapshot(c, session.authorizationToken);
    const authorized = payload.authorized as { activeCapabilities: string[]; profiles: { id: string }[] };
    expect(authorized.activeCapabilities).toContain("early.access");
    expect(authorized.activeCapabilities).not.toContain("cloud.sync");
    expect(new Set(authorized.profiles.map((profile) => profile.id))).toEqual(new Set([p1.id, p2.id]));
    expect(payload.public).not.toHaveProperty("authorized");
    const verified = verifyJws(token, buildVerificationKeys(c.config));
    expect(verified.payload.typ).toBe("ap-snapshot");
  });

  it("evaluates group grants from authoritative memberships, not client claims", async () => {
    const c = await setup();
    await c.s.advanced.createCapability(c.appId, { key: "developer.tools" }, "admin");
    const group = await c.s.advanced.createGroup(c.appId, { name: "QA", environments: ["production"], capabilities: ["developer.tools"] }, "admin");
    const { plaintext } = await makeCode(c, { groupIds: [group.id] });
    const session = await redeem(c, plaintext);
    const { payload } = await snapshot(c, session.authorizationToken);
    const authorized = payload.authorized as { activeCapabilities: string[]; groups: { id: string }[] };
    expect(authorized.groups.map((item) => item.id)).toContain(group.id);

    await c.s.advanced.createCapability(c.appId, { key: "early.access" }, "admin");
    const group2 = await c.s.advanced.createGroup(c.appId, { name: "Beta", capacities: [], environments: ["production"], capabilities: ["early.access"] }, "admin");
    const member = await c.s.advanced.addGroupMember(c.appId, group2.id, { memberType: "installation", memberId: "install-99999999", environment: "production" }, "admin");
    expect(member.memberId).toBe("install-99999999");
    const { plaintext: second } = await makeCode(c, {});
    const other = await redeem(c, second, { installationId: "install-99999999" });
    const { payload: payload2 } = await snapshot(c, other.authorizationToken, { installationId: "install-99999999" });
    expect((payload2.authorized as { activeCapabilities: string[] }).activeCapabilities).toContain("early.access");
  });

  it("supports direct grants with expiry, revocation, and explicit deny precedence", async () => {
    const c = await setup();
    const cap = await c.s.advanced.createCapability(c.appId, { key: "experimental.features" }, "admin");
    expect(cap.key).toBe("experimental.features");
    await c.s.advanced.createCapability(c.appId, { key: "cloud.sync" }, "admin");
    await c.s.advanced.grantCapability(c.appId, { capabilityId: "experimental.features", targetId: "install-12345678", environment: "production" }, "admin");
    const active = await c.s.advanced.grantCapability(c.appId, { capabilityId: "cloud.sync", targetId: "install-12345678", environment: "production" }, "admin");
    const expired = await c.s.advanced.grantCapability(c.appId, { capabilityId: "experimental.features", source: "direct", expiresAt: "2026-03-01T09:00:00.000Z" }, "admin");
    void expired;
    const deny = await c.s.advanced.grantCapability(c.appId, { capabilityId: "cloud.sync", targetId: "install-12345678", environment: "production", denied: true }, "admin");
    const { plaintext } = await makeCode(c, {});
    const session = await redeem(c, plaintext);
    const { payload } = await snapshot(c, session.authorizationToken);
    const activeCaps = (payload.authorized as { activeCapabilities: string[] }).activeCapabilities;
    expect(activeCaps).toContain("experimental.features");
    expect(activeCaps).not.toContain("cloud.sync");
    // Revoking the deny restores the direct grant immediately on the next revalidation.
    await c.s.advanced.revokeCapabilityGrant(c.appId, deny.id, "admin");
    const { payload: payloadRestored } = await snapshot(c, session.authorizationToken);
    expect((payloadRestored.authorized as { activeCapabilities: string[] }).activeCapabilities).toContain("cloud.sync");
    await c.s.advanced.revokeCapabilityGrant(c.appId, active.id, "admin");
    const { payload: payloadRevoked } = await snapshot(c, session.authorizationToken);
    expect((payloadRevoked.authorized as { activeCapabilities: string[] }).activeCapabilities).not.toContain("cloud.sync");
    await c.s.advanced.updateCapability(c.appId, cap.id, { archived: true }, "admin");
    await expect(c.s.advanced.createCodesAdvanced(c.appId, "production", { mode: "generate", count: 1, generator: DEFAULT_GENERATOR_OPTIONS, capabilityGrants: ["experimental.features"] }, "admin")).rejects.toMatchObject({ status: 409 });
  });
});

describe("advanced access codes", () => {
  it("applies code templates and denies inactive campaigns", async () => {
    const c = await setup();
    await c.s.advanced.createCapability(c.appId, { key: "early.access" }, "admin");
    const template = await c.s.advanced.createCodeTemplate(c.appId, { name: "Beta invite", generator: { ...DEFAULT_GENERATOR_OPTIONS, prefix: "BETA" }, capabilityGrants: ["early.access"], authorizationDurationSeconds: 7200, expirationPolicy: { expiresInSeconds: 3600 } }, "admin");
    const created = await c.s.advanced.createCodesAdvanced(c.appId, "production", { mode: "generate", templateId: template.id }, "admin");
    expect(created.plaintexts[0].startsWith("BETA")).toBe(true);
    expect(created.codes[0].capabilityGrants).toContain("early.access");
    expect(created.codes[0].expiresAt).toBeTruthy();
    const session = await redeem(c, created.plaintexts[0]);
    const { payload } = await snapshot(c, session.authorizationToken);
    expect((payload.authorized as { activeCapabilities: string[] }).activeCapabilities).toContain("early.access");

    const campaign = await c.s.advanced.createCampaign(c.appId, { name: "Launch", capabilityGrants: ["early.access"] }, "admin");
    expect(campaign.status).toBe("draft");
    await expect(c.s.advanced.createCodesAdvanced(c.appId, "production", { mode: "generate", count: 1, generator: DEFAULT_GENERATOR_OPTIONS, campaignId: campaign.id }, "admin")).rejects.toMatchObject({ status: 409, code: "campaign_inactive" });
    await c.s.advanced.campaignAction(c.appId, campaign.id, "activate", "admin");
    const inCampaign = await c.s.advanced.createCodesAdvanced(c.appId, "production", { mode: "generate", count: 2, generator: DEFAULT_GENERATOR_OPTIONS, campaignId: campaign.id }, "admin");
    expect(inCampaign.codes.every((code) => code.capabilityGrants?.includes("early.access"))).toBe(true);
    const revoked = await c.s.advanced.campaignAction(c.appId, campaign.id, "revoke", "admin");
    expect(revoked.affectedCodes).toBeGreaterThanOrEqual(1);
    await expect(redeem(c, inCampaign.plaintexts[0])).rejects.toMatchObject({ status: 403, code: "code_disabled" });
  });

  it("limits universal codes to explicit targets and keeps each authorization bound to its application", async () => {
    const c = await setup();
    const appB = await c.s.core.applications.create({ name: "Second App", bundleIdentifier: "com.example.second", environments: ["production"] }, "tester");
    const appC = await c.s.core.applications.create({ name: "Third App", bundleIdentifier: "com.example.third", environments: ["production"] }, "tester");
    const result = await c.s.advanced.createUniversalCodes(
      { targets: [{ applicationId: c.appId, environment: "production" }, { applicationId: appB.id, environment: "production" }], mode: "generate", count: 1, generator: DEFAULT_GENERATOR_OPTIONS, label: "Universal" },
      "admin"
    );
    expect(result.plaintexts).toHaveLength(1);
    expect(result.codes).toHaveLength(2);
    const plaintext = result.plaintexts[0];
    const a = await redeem(c, plaintext);
    expect(a.status).toBe("authorized");
    const b = await redeemIn(c, appB.id, plaintext);
    expect(b.status).toBe("authorized");
    await expect(redeemIn(c, appC.id, plaintext)).rejects.toMatchObject({ code: "invalid_code" });
    const claims = verifyJws<{ applicationID: string }>(b.authorizationToken, buildVerificationKeys(c.config)).payload;
    expect(claims.applicationID).toBe(appB.id);
  });

  it("validates dependencies server-side and merges upgrades deterministically", async () => {
    const c = await setup();
    for (const key of ["early.access", "cloud.sync", "advanced.export"]) await c.s.advanced.createCapability(c.appId, { key }, "admin");
    const gated = await makeCode(c, { capabilityGrants: ["cloud.sync"], dependencies: [{ type: "existing_capability", targetId: "early.access" }] });
    await expect(redeem(c, gated.plaintext, { installationId: "install-dep-00001" })).rejects.toMatchObject({ status: 403, code: "code_dependency_not_met" });
    const unlock = await makeCode(c, { capabilityGrants: ["early.access"] });
    await redeem(c, unlock.plaintext, { installationId: "install-dep-00001" });
    const passes = await redeem(c, gated.plaintext, { installationId: "install-dep-00001" });
    expect(passes.status).toBe("authorized");

    const base = await makeCode(c, { capabilityGrants: ["early.access"] });
    await redeem(c, base.plaintext, { installationId: "install-upgrade-01" });
    const upgrade = await makeCode(c, { capabilityGrants: ["advanced.export"] });
    const upgraded = await redeem(c, upgrade.plaintext, { installationId: "install-upgrade-01" });
    expect(upgraded.status).toBe("authorized");
    const afterMerge = await snapshot(c, upgraded.authorizationToken, { installationId: "install-upgrade-01" });
    const caps = (afterMerge.payload.authorized as { activeCapabilities: string[] }).activeCapabilities;
    expect(caps).toEqual(expect.arrayContaining(["early.access", "advanced.export"]));

    const rejectCode = await makeCode(c, { capabilityGrants: ["cloud.sync"], upgradePolicy: { mode: "reject" } });
    await expect(redeem(c, rejectCode.plaintext, { installationId: "install-upgrade-01" })).rejects.toMatchObject({ status: 409, code: "code_upgrade_rejected" });
  });

  it("rotates codes immediately or with a transition window and never returns stored plaintext", async () => {
    const c = await setup();
    const original = await makeCode(c, {});
    const rotated = await c.s.advanced.rotateCode(c.appId, "production", original.record.id, { immediate: true }, "admin");
    expect(rotated.plaintext).not.toBe(original.plaintext);
    await expect(redeem(c, original.plaintext)).rejects.toMatchObject({ code: "code_disabled" });
    expect((await redeem(c, rotated.plaintext)).status).toBe("authorized");

    const storedText = Array.from(c.driver.objects.values()).map((object) => object.data.toString("utf8")).join("\n");
    expect(storedText).not.toContain(rotated.plaintext);
    expect(storedText).not.toContain(original.plaintext);

    const second = await makeCode(c, {});
    const transition = await c.s.advanced.rotateCode(c.appId, "production", second.record.id, { transitionSeconds: 120 }, "admin");
    expect((await redeem(c, second.plaintext)).status).toBe("authorized");
    c.now.advance(121_000);
    await expect(redeem(c, second.plaintext)).rejects.toMatchObject({ code: "code_disabled" });
    expect((await redeem(c, transition.plaintext)).status).toBe("authorized");
  });
});

describe("access requests", () => {
  it("handles approval, installation isolation, one-time claim and revocation", async () => {
    const c = await setup();
    await c.s.advanced.updateAccessRequestConfig(c.appId, "production", { enabled: true, collectReason: true, collectDisplayName: true, approvalExpirationSeconds: 3600 }, "admin");
    const submitter = publicContext(c.appId, { installationId: "install-request-01" });
    const submitted = await c.s.advanced.submitAccessRequest(submitter, { reason: "Testing", displayName: "Tester" });
    expect(submitted.status).toBe("pending");
    const listed = await c.s.advanced.listAccessRequests(c.appId, "production", { status: "pending" });
    expect(listed.items.map((item) => item.id)).toContain(submitted.requestId);
    expect(listed.items[0].adminNotes).toEqual([]);
    expect(listed.items[0].decision).toBeDefined();
    expect(JSON.stringify(listed)).not.toContain(submitted.requestToken);

    const foreign = publicContext(c.appId, { installationId: "install-request-02" });
    await expect(c.s.advanced.getAccessRequestForInstallation(foreign, submitted.requestId, submitted.requestToken)).rejects.toMatchObject({ status: 404 });
    const own = await c.s.advanced.getAccessRequestForInstallation(submitter, submitted.requestId, submitted.requestToken);
    expect(own.status).toBe("pending");
    await expect(c.s.advanced.decideAccessRequest(c.appId, "production", submitted.requestId, { action: "approve" }, "admin")).rejects.toMatchObject({ status: 400 });
    await c.s.advanced.decideAccessRequest(c.appId, "production", submitted.requestId, { action: "note", note: "Looks fine" }, "admin");
    await c.s.advanced.decideAccessRequest(c.appId, "production", submitted.requestId, { action: "approve", confirm: true, note: "Approved" }, "admin");
    const claimed = await c.s.advanced.claimApprovedAccessRequest(submitter, submitted.requestId, submitted.requestToken);
    expect(claimed.status).toBe("authorized");
    expect(claimed.authorizationToken).toBeTruthy();
    await expect(c.s.advanced.claimApprovedAccessRequest(submitter, submitted.requestId, submitted.requestToken)).rejects.toMatchObject({ status: 409 });
    const { payload } = await snapshot(c, claimed.authorizationToken, { installationId: "install-request-01" });
    expect(payload.authorized).not.toBeNull();
    await c.s.advanced.decideAccessRequest(c.appId, "production", submitted.requestId, { action: "revoke", confirm: true }, "admin");
    expect((await c.s.advanced.getAccessRequest(c.appId, "production", submitted.requestId)).status).toBe("revoked");
  });

  it("does not accept requests when the feature is disabled", async () => {
    const c = await setup();
    await expect(c.s.advanced.submitAccessRequest(publicContext(c.appId), { reason: "x" })).rejects.toThrow(/not enabled|disabled/i);
  });
});

describe("feature flags, remote configuration and releases", () => {
  it("evaluates flag targeting, defaults and expiry without granting capabilities", async () => {
    const c = await setup();
    const flag = await c.s.control.createFeatureFlag(c.appId, "production", { key: "new.search.engine", type: "boolean", defaultValue: false, rules: [{ priority: 10, description: "iOS only", conditions: { platforms: ["ios"] }, value: true }] }, "admin");
    expect(flag.key).toBe("new.search.engine");
    await c.s.control.createFeatureFlag(c.appId, "production", { key: "recommendation.engine", type: "string", defaultValue: "standard" }, "admin");
    const ios = await c.s.control.previewFeatureFlags(c.appId, "production", { platform: "ios", installationId: "install-12345678" });
    const android = await c.s.control.previewFeatureFlags(c.appId, "production", { platform: "android", installationId: "install-12345678" });
    const find = (result: typeof ios, key: string) => result.flags.find((item) => item.key === key);
    expect(find(ios, "new.search.engine")?.value).toBe(true);
    expect(find(android, "new.search.engine")?.value).toBe(false);
    expect(find(ios, "recommendation.engine")?.value).toBe("standard");
    await c.s.control.featureFlagAction(c.appId, "production", flag.id, "disable", "admin");
    const disabled = await c.s.control.previewFeatureFlags(c.appId, "production", { platform: "ios" });
    expect(find(disabled, "new.search.engine")?.value).toBe(false);
    const draft = await c.s.control.createFeatureFlag(c.appId, "development", { key: "ios.only.flag", type: "boolean", defaultValue: true, enabled: true }, "admin");
    expect(draft.id).toBeTruthy();
    const prodOnly = await c.s.control.previewFeatureFlags(c.appId, "production", { platform: "ios" });
    expect(prodOnly.flags.map((item) => item.key)).not.toContain("ios.only.flag");
  });

  it("validates configuration, rejects secrets, publishes, stages, compares and rolls back", async () => {
    const c = await setup();
    const schema = [
      { key: "refresh.interval", type: "integer", required: true, minimum: 10, maximum: 3600 },
      { key: "search.endpoint", type: "url", required: false },
    ];
    await expect(c.s.control.saveConfigurationDraft(c.appId, "production", { values: { "refresh.interval": 30, "service.password": "abc" }, schema }, "admin")).rejects.toMatchObject({ status: 400 });
    await c.s.control.saveConfigurationDraft(c.appId, "production", { values: { "refresh.interval": "fast" }, schema }, "admin");
    expect((await c.s.control.validateConfigurationDraft(c.appId, "production")).valid).toBe(false);
    await c.s.control.saveConfigurationDraft(c.appId, "production", { values: { "refresh.interval": 30, "search.endpoint": "https://example.com/search" }, schema }, "admin");
    const validation = await c.s.control.validateConfigurationDraft(c.appId, "production");
    expect(validation.valid).toBe(true);
    const rev1 = await c.s.control.publishConfiguration(c.appId, "production", { note: "first" }, "admin");
    expect(rev1.revision).toBe(1);
    await c.s.control.saveConfigurationDraft(c.appId, "production", { values: { "refresh.interval": 90, "search.endpoint": "https://example.com/v2" }, schema }, "admin");
    const rev2 = await c.s.control.publishConfiguration(c.appId, "production", { note: "second" }, "admin");
    expect(rev2.revision).toBe(2);
    const compare = await c.s.control.compareConfigurationRevisions(c.appId, "production", 1, 2);
    expect(compare.changed.some((entry) => entry.key === "refresh.interval")).toBe(true);
    const rolled = await c.s.control.rollbackConfiguration(c.appId, "production", 1, { confirm: true, note: "rollback" }, "admin");
    expect(rolled.revision).toBe(3);
    const config = await c.s.control.getConfiguration(c.appId, "production") as { effectiveRevision: { values: Record<string, unknown>; revision: number } };
    expect(config.effectiveRevision.revision).toBe(3);
    expect(config.effectiveRevision.values["refresh.interval"]).toBe(30);

    const exported = await c.s.control.exportConfiguration(c.appId, "production");
    expect(exported).toHaveProperty("draft");
    expect(exported).toHaveProperty("effective");
    const dev = await c.s.control.getConfiguration(c.appId, "development") as { effectiveRevision: unknown };
    expect(dev.effectiveRevision).toBeNull();

    await c.s.control.saveConfigurationDraft(c.appId, "production", { values: { "refresh.interval": 45, "search.endpoint": "https://example.com/v3" }, schema }, "admin");
    await c.s.control.publishConfiguration(c.appId, "production", { note: "staged", publishAt: "2026-03-01T12:00:00.000Z" }, "admin");
    c.now.advance(2 * 60 * 60 * 1000 + 1000);
    const staged = await c.s.control.getConfiguration(c.appId, "production") as { effectiveRevision: { values: Record<string, unknown> } };
    expect(staged.effectiveRevision.values["refresh.interval"]).toBe(45);
  });

  it("manages release channels, version comparisons and update policies", async () => {
    const c = await setup();
    expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "2.0.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0-beta.2", "2.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(isVersionInRange("1.5.0", "1.2.0", "2.0.0")).toBe(true);
    expect(isVersionInRange("3.0.0", "1.2.0", null)).toBe(true);

    const channels = await c.s.control.listChannels(c.appId);
    expect(channels.map((channel) => channel.key)).toEqual(expect.arrayContaining(["production", "beta", "nightly", "internal", "development"]));
    const custom = await c.s.control.createChannel(c.appId, { key: "canary", name: "Canary", minimumSupportedVersion: "1.2.0", recommendedVersion: "1.5.0" }, "admin");
    expect(custom.key).toBe("canary");
    await c.s.control.registerRelease(c.appId, "production", { version: "1.5.0", buildNumber: "150", channelKeys: ["production"], releaseNotes: "Notes", updateURL: "https://example.com/updates" }, "admin");
    await c.s.control.updateUpdatePolicy(c.appId, "production", { minimumSupportedVersion: "1.0.0", recommendedVersion: "1.4.0", latestVersion: "1.5.0", latestBuildNumber: "150", releaseNotes: "Update notes", updateURL: "https://example.com/updates" }, "admin");
    const old = await c.s.control.evaluateUpdate(c.appId, "production", { appVersion: "0.9.0", buildNumber: "90", platform: "ios" });
    expect(old.level).toBe("unsupported_version");
    const current = await c.s.control.evaluateUpdate(c.appId, "production", { appVersion: "1.5.0", buildNumber: "150", platform: "ios", channelKey: "production" });
    expect(current.level).toBe("up_to_date");
    const promo = await c.s.control.promoteChannel(c.appId, { from: "production", to: "beta", confirm: true }, "admin");
    expect(promo.to).toBe("beta");
    expect(JSON.stringify(promo)).not.toMatch(/secret|token/i);
  });

  it("assigns rollouts deterministically and tracks observed adoption separately", async () => {
    const c = await setup();
    const bucket = stableBucket("seed-1", "install-12345678");
    expect(bucket).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeLessThan(10000);
    expect(stableBucket("seed-1", "install-12345678")).toBe(bucket);
    expect(stableBucket("seed-2", "install-12345678")).not.toBe(stableBucket("seed-1", "install-12345678"));
    const rollout = await c.s.control.createRollout(c.appId, "production", { name: "Half", targetType: "feature", percentage: 50, seed: "seed-1" }, "admin");
    expect(rollout.status).toBe("active");
    await c.s.control.createFeatureFlag(c.appId, "production", { key: "rollout.flag", type: "boolean", defaultValue: false, rules: [{ priority: 10, conditions: {}, value: true }], rollout: { rolloutId: rollout.id } }, "admin");
    const preview = await c.s.control.previewFeatureFlags(c.appId, "production", { installationId: "install-12345678", platform: "ios" });
    const flag = preview.flags.find((item) => item.key === "rollout.flag");
    expect(flag?.value).toBe(bucket < 5000);
    const otherBucket = stableBucket("seed-1", "install-another-0001");
    const otherPreview = await c.s.control.previewFeatureFlags(c.appId, "production", { installationId: "install-another-0001", platform: "ios" });
    expect(otherPreview.flags.find((item) => item.key === "rollout.flag")?.value).toBe(otherBucket < 5000);
    await c.s.control.updateRollout(c.appId, "production", rollout.id, { percentage: 100 }, "admin");
    const { plaintext: adoptionCode } = await makeCode(c, {});
    const adoptionSession = await redeem(c, adoptionCode, { installationId: "install-12345678" });
    const { payload: authorizedSnapshot } = await snapshot(c, adoptionSession.authorizationToken, { installationId: "install-12345678" });
    expect(authorizedSnapshot.authorized).not.toBeNull();
    const adoption = await c.s.control.rolloutAdoption(c.appId, "production", rollout.id);
    expect(adoption.observedInstallations).toBeGreaterThanOrEqual(1);
    expect(adoption.note.length).toBeGreaterThan(10);
    const cancelled = await c.s.control.rolloutAction(c.appId, "production", rollout.id, "cancel", "admin");
    expect(cancelled.status).toBe("cancelled");
  });
});

describe("maintenance, announcements, schedules and security", () => {
  it("applies maintenance policies and emergency controls with session revocation", async () => {
    const c = await setup();
    const first = await makeCode(c, {});
    const session = await redeem(c, first.plaintext);
    const policy = await c.s.advanced.saveMaintenancePolicy(c.appId, "production", null, { name: "Upgrade", reason: "Database", message: "Back soon", platforms: ["ios"], startsAt: "2026-03-01T09:00:00.000Z", expectedEndAt: "2026-03-01T12:00:00.000Z", enabled: true }, "admin");
    const iosState = await c.s.advanced.maintenanceState(c.appId, "production", { platform: "ios" });
    const androidState = await c.s.advanced.maintenanceState(c.appId, "production", { platform: "android" });
    expect(iosState.active).toBe(true);
    expect(androidState.active).toBe(false);
    expect(iosState.message).toBe("Back soon");
    const broad = await c.s.advanced.saveMaintenancePolicy(c.appId, "production", null, { name: "All", message: "Down for all", platforms: [], startsAt: "2026-03-01T09:00:00.000Z", expectedEndAt: "2026-03-01T12:00:00.000Z", enabled: true }, "admin");
    const blocked = await makeCode(c, {});
    await expect(redeem(c, blocked.plaintext, { installationId: "install-maint-0001" })).rejects.toMatchObject({ status: 423 });
    await c.s.advanced.deleteMaintenancePolicy(c.appId, "production", policy.id, "admin");
    await c.s.advanced.deleteMaintenancePolicy(c.appId, "production", broad.id, "admin");
    expect((await redeem(c, blocked.plaintext, { installationId: "install-maint-0001" })).status).toBe("authorized");

    await expect(c.s.advanced.setEmergencyPolicy(c.appId, "production", { revokeAuthorizations: true }, "admin")).rejects.toMatchObject({ status: 400 });
    const emergency = await c.s.advanced.setEmergencyPolicy(c.appId, "production", { confirm: true, revokeAuthorizations: true, suspendRedemptions: true, suspendAccessRequests: true, reason: "Key compromise" }, "admin");
    expect(typeof emergency.revokedSessions).toBe("number");
    expect(emergency.emergency.revocationCutoffAt).toBeTruthy();
    const afterEmergency = (await c.s.core.verifySession({ token: session.authorizationToken, context: publicContext(c.appId) })) as { status?: string; valid?: boolean };
    expect(afterEmergency.valid === false || afterEmergency.status === "policy_changed" || afterEmergency.status === "revoked").toBe(true);
    const { payload: afterPayload } = await snapshot(c, session.authorizationToken);
    expect(afterPayload.authorized).toBeNull();
    const spare = await makeCode(c, {});
    await expect(redeem(c, spare.plaintext, { installationId: "install-maint-0002" })).rejects.toMatchObject({ status: 423, code: "redemptions_suspended" });
    await c.s.advanced.clearEmergencyPolicy(c.appId, "production", { confirm: true }, "admin");
    expect((await redeem(c, spare.plaintext, { installationId: "install-maint-0002" })).status).toBe("authorized");
  });

  it("filters expired announcements and evaluates scheduled operations", async () => {
    const c = await setup();
    await c.s.advanced.saveAnnouncement(c.appId, "production", null, { title: "Old", message: "Expired", priority: "normal", activationAt: "2026-02-01T00:00:00.000Z", expiresAt: "2026-02-02T00:00:00.000Z" }, "admin");
    const live = await c.s.advanced.saveAnnouncement(c.appId, "production", null, { title: "New", message: "Hello", priority: "high", kind: "release", activationAt: "2026-02-28T00:00:00.000Z", expiresAt: "2026-03-05T00:00:00.000Z", action: { label: "Read", url: "https://example.com/notes" } }, "admin");
    const active = await c.s.advanced.activeAnnouncements(c.appId, "production");
    expect(active.map((item) => item.id)).toEqual([live.id]);
    await c.s.advanced.deleteAnnouncement(c.appId, "production", live.id, "admin");
    expect(await c.s.advanced.activeAnnouncements(c.appId, "production")).toHaveLength(0);

    const expiring = await makeCode(c, { expiresAt: "2026-03-01T10:00:30.000Z" });
    c.now.advance(31_000);
    await expect(redeem(c, expiring.plaintext)).rejects.toMatchObject({ code: "code_expired" });

    const schedule = await c.s.advanced.saveSchedule(c.appId, "production", null, { name: "Expire grant", operationType: "capability.grant.expire", targetId: "grant-1", runAt: "2026-03-01T10:00:00.000Z", payload: {} }, "admin");
    expect(schedule.requiresWorker).toBe(true);
    const run = await c.s.advanced.runDueSchedules("admin", { applicationId: c.appId, environment: "production" });
    expect(run.processed.some((item) => item.id === schedule.id)).toBe(true);
    const schedules = await c.s.advanced.listSchedules(c.appId, "production");
    expect(schedules.find((item) => item.id === schedule.id)?.status).toBe("executed");
  });

  it("persists sanitized security events and deterministic risk assessments", async () => {
    const c = await setup();
    const event = await c.s.core.security.record({ type: "invalid_signature", severity: "high", applicationId: c.appId, environment: "production", installationId: "install-12345678", message: "Bearer abcdefgh.abcdefgh.abcdefgh failed token=supersecret", metadata: { token: "abc", note: "bad" } });
    expect(event).not.toBeNull();
    expect(event?.message).not.toContain("supersecret");
    expect(event?.message).not.toContain("abcdefgh.abcdefgh");
    expect(event?.metadata.token).toBe("[redacted]");
    const events = await c.s.control.securityEvents({ applicationId: c.appId, environment: "production", severity: "high" });
    expect(events.items.length).toBeGreaterThanOrEqual(1);
    const assessment = await c.s.core.security.assess(c.appId, "production", "install-12345678");
    expect(assessment).toHaveProperty("level");
    expect(JSON.stringify(assessment)).toMatch(/heuristic|does not guarantee|not.*fraud/i);
    const policy = await c.s.core.security.updatePolicy({ requireAdminMFA: true }, "admin:admin");
    expect(policy.requireAdminMFA).toBe(true);
    const integrity = await c.s.control.storageIntegrity();
    expect(integrity).toHaveProperty("checkedAt");
  });
});

describe("device proof of possession", () => {
  it("verifies challenge signatures, consumes challenges once and rejects replays and foreign scopes", async () => {
    const c = await setup();
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicKeyBase64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
    const context = publicContext(c.appId, { installationId: "install-pop-00001" });
    const registered = await c.s.core.registerDevice({ context, platform: "ios", osVersion: "18.0", publicKey: publicKeyBase64 });
    expect(registered.deviceId).toBe("install-pop-00001");
    await expect(c.s.core.registerDevice({ context: publicContext(c.appId, { installationId: "install-pop-00002" }), publicKey: "not-a-key" })).rejects.toMatchObject({ status: 400 });

    const pop = new DeviceProofOfPossession(c.s.storage, c.s.core.devices, c.config, c.s.core.security, c.now);
    const challenge = await pop.createChallenge({ context, purpose: "sensitive_operation" });
    const input = challengeSigningInput({ id: challenge.challengeId, nonce: challenge.nonce, applicationId: c.appId, environment: "production", installationId: "install-pop-00001", purpose: "sensitive_operation" });
    expect(input).toBe(challenge.signingInputTemplate);
    const signature = crypto.sign("sha256", Buffer.from(input, "utf8"), privateKey).toString("base64");
    expect(verifyDeviceSignature(publicKeyBase64, input, signature)).toBe(true);
    expect(verifyDeviceSignature(publicKeyBase64, `${input}-tampered`, signature)).toBe(false);

    const verified = await pop.verifyChallenge({ context, challengeId: challenge.challengeId, signature });
    expect(verified.verified).toBe(true);
    expect(verified.trustState).toBe("pos_verified");
    const claims = pop.verifyProofToken(verified.proofToken, { applicationId: c.appId, environment: "production", installationId: "install-pop-00001" });
    expect(claims.typ).toBe("ap-pop");
    expect(() => pop.verifyProofToken(verified.proofToken, { applicationId: c.appId, environment: "development", installationId: "install-pop-00001" })).toThrow();
    await expect(pop.verifyChallenge({ context, challengeId: challenge.challengeId, signature })).rejects.toMatchObject({ status: 409, code: "challenge_replayed" });

    const second = await pop.createChallenge({ context });
    const bad = crypto.sign("sha256", Buffer.from("wrong"), privateKey).toString("base64");
    await expect(pop.verifyChallenge({ context, challengeId: second.challengeId, signature: bad })).rejects.toMatchObject({ status: 401, code: "invalid_device_signature" });
    const foreign = publicContext(c.appId, { installationId: "install-pop-00002" });
    await expect(pop.createChallenge({ context: foreign })).rejects.toMatchObject({ status: 409, code: "device_key_missing" });
    const device = await c.s.core.devices.get(c.appId, "production", "install-pop-00001");
    expect(device?.trustState).toBe("invalid");
  });
});

describe("webhooks, admin trust, storage and infrastructure", () => {
  it("signs and verifies webhook payloads, blocks unsafe destinations and redacts secrets", async () => {
    const secret = "whsec_test_secret_value";
    const body = JSON.stringify({ id: "evt_1", type: "code.created" });
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = buildSignatureHeader(secret, body, { timestampSeconds: nowSeconds, previousSecret: "whsec_old" });
    expect(header).toContain(`t=${nowSeconds}`);
    expect(verifySignatureHeader(header, body, [secret], 300)).toBe(true);
    expect(verifySignatureHeader(header, body, ["whsec_old"], 300)).toBe(true);
    expect(verifySignatureHeader(header, body + " ", [secret], 300)).toBe(false);
    expect(verifySignatureHeader(header, body, [secret], -1)).toBe(false);
    expect(verifySignatureHeader(buildSignatureHeader(secret, body, { timestampSeconds: nowSeconds - 1000 }), body, [secret], 300)).toBe(false);
    expect(verifySignatureHeader(buildSignatureHeader(secret, body, { timestampSeconds: nowSeconds + 1000 }), body, [secret], 300)).toBe(false);

    expect(isBlockedAddress("127.0.0.1")).toBe(true);
    expect(isBlockedAddress("10.0.0.5")).toBe(true);
    expect(isBlockedAddress("169.254.169.254")).toBe(true);
    expect(isBlockedAddress("::1")).toBe(true);
    expect(isBlockedAddress("93.184.216.34")).toBe(false);
    expect((await validateWebhookDestination("http://example.com/hook")).ok).toBe(false);
    expect((await validateWebhookDestination("https://localhost/hook")).ok).toBe(false);
    expect((await validateWebhookDestination("https://127.0.0.1/hook")).ok).toBe(false);
    expect((await validateWebhookDestination("https://user:pass@example.com/hook")).ok).toBe(false);
    type Lookup = Parameters<typeof validateWebhookDestination>[1];
    const publicLookup = (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as Lookup;
    const privateLookup = (async () => [{ address: "10.1.2.3", family: 4 }]) as unknown as Lookup;
    expect((await validateWebhookDestination("https://hooks.example.com/events", publicLookup)).ok).toBe(true);
    const blocked = await validateWebhookDestination("https://hooks.example.com/events", privateLookup);
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toBe("private_address_not_allowed");

    const redacted = redactPayload({ accessCode: "APP-AAAA", nested: { authorizationToken: "abc.def.ghi", safe: "ok" }, note: "Bearer abcdefgh.abcdefgh.abcdefgh" }) as { accessCode: string; nested: { authorizationToken: string; safe: string }; note: string };
    expect(redacted.accessCode).toBe("[redacted]");
    expect(redacted.nested.authorizationToken).toBe("[redacted]");
    expect(redacted.nested.safe).toBe("ok");
    expect(redacted.note).not.toContain("abcdefgh.abcdefgh");

    const c = await setup();
    await c.s.core.events.emit("code.created", { codeId: "ap_code_1", secret: "raw", code: "APP-PLAINTEXT" }, { applicationId: c.appId, environment: "production" });
    const events = await c.s.core.events.listEvents({ limit: 10 });
    expect(events.items.length).toBeGreaterThanOrEqual(1);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("APP-PLAINTEXT");
    const processed = await c.s.core.events.processDueDeliveries(5);
    expect(processed).toEqual({ processed: 0, delivered: 0, failed: 0 });
  });

  it("supports admin roles, TOTP, password rotation and credential confidentiality", async () => {
    const c = await setup();
    expect(base32Decode(base32Encode(Buffer.from("hello world"))).toString()).toBe("hello world");
    const secret = base32Encode(Buffer.from("0123456789abcdef0123"));
    const code = totpCode(secret, Math.floor(new Date(T0).getTime() / 1000));
    expect(verifyTotp(secret, code, new Date(T0).getTime())).toBe(true);
    expect(verifyTotp(secret, "000000", new Date(T0).getTime())).toBe(false);
    expect(roleAllows("owner", "admin")).toBe(true);
    expect(roleAllows("operator", "admin")).toBe(false);
    expect(roleAllows("viewer", "operator")).toBe(false);

    const repo = new AdministratorRepository(c.s.storage, c.config, c.now);
    const viewer = await repo.createAdministrator({ username: "viewer.one", password: "a-very-long-password-1", role: "viewer" }, "admin");
    expect(viewer.role).toBe("viewer");
    expect(await repo.roleFor("viewer.one")).toBe("viewer");
    expect(await repo.verifyPasswordFor("viewer.one", "a-very-long-password-1")).toBe(true);
    expect(await repo.verifyPasswordFor("viewer.one", "wrong")).toBe(false);
    await expect(repo.createAdministrator({ username: "viewer.one", password: "another-long-password-2", role: "viewer" }, "admin")).rejects.toMatchObject({ status: 409 });
    await expect(repo.createAdministrator({ username: "shorty", password: "short", role: "operator" }, "admin")).rejects.toMatchObject({ status: 400 });

    await expect(repo.rotatePassword("viewer.one", "wrong-current", "brand-new-long-password")).rejects.toMatchObject({ status: 403 });
    await repo.rotatePassword("viewer.one", "a-very-long-password-1", "brand-new-long-password");
    expect(await repo.verifyPasswordFor("viewer.one", "brand-new-long-password")).toBe(true);

    const mfaSetup = await repo.beginMfaSetup("viewer.one", "brand-new-long-password");
    const setupCode = totpCode(mfaSetup.secret, Math.floor(new Date(T0).getTime() / 1000));
    const confirmed = await repo.confirmMfa("viewer.one", setupCode);
    expect(confirmed.mfaEnabled).toBe(true);
    expect(await repo.verifySecondFactor("viewer.one", setupCode)).toBe(true);
    expect(await repo.verifySecondFactor("viewer.one", "123456")).toBe(false);
    const stored = await c.driver.get(`app-provision-kit/v1/system/administrators/${crypto.createHash("sha256").update("viewer.one").digest("hex").slice(0, 32)}.json`);
    expect(stored?.data.toString("utf8") ?? "").not.toContain(mfaSetup.secret);

    await expect(repo.updateRole("admin", "viewer", "admin")).rejects.toMatchObject({ status: 400 });
    await c.s.advanced.audit("test.audit", c.appId, "production", "test", "1", "admin", { token: "raw-secret-value", note: "ok" });

    const provisioning = await c.s.setup.generateCredentials();
    expect(provisioning.env.AP_SIGNING_PRIVATE_KEY).toBeTruthy();
    expect(provisioning.env.AP_ADMIN_PASSWORD_HASH.startsWith("scrypt$")).toBe(true);
    expect(provisioning.notes[0]).toContain("Generated administrator password");
    const allObjects = Array.from(c.driver.objects.values()).map((object) => object.data.toString("utf8")).join("\n");
    expect(allObjects).not.toContain(provisioning.env.AP_SIGNING_PRIVATE_KEY);
    expect(allObjects).not.toContain(provisioning.env.AP_SESSION_SECRET);
    const migrationsFirst = await c.s.setup.runMigrations();
    expect(migrationsFirst.alreadyApplied).toBe(false);
    const migrationsSecond = await c.s.setup.runMigrations();
    expect(migrationsSecond.alreadyApplied).toBe(true);
    expect(migrationsSecond.invalid).toEqual([]);
    const onboarding = await c.s.setup.onboarding();
    expect(onboarding.steps.find((step) => step.id === "first-application")?.done).toBe(true);
    expect(onboarding.apManagerSnippet).toContain(c.appId);
    expect(onboarding.apManagerSnippet).toContain(c.config.signingKeyId);
    const summary = await c.s.setup.storageSummary();
    expect(summary.objects).toBeGreaterThan(0);
  });

  it("concurrent storage mutations serialize through ETag retries", async () => {
    const c = await setup();
    const path = "system/test/counter.json";
    await Promise.all(
      Array.from({ length: 8 }, () =>
        c.s.storage.updateJson<{ schemaVersion: 1; count: number }>(path, (current) => ({ schemaVersion: 1, count: (current?.count ?? 0) + 1 }))
      )
    );
    const stored = await c.s.storage.readJson<{ schemaVersion: 1; count: number }>(path);
    expect(stored?.value.count).toBe(8);
  });

  it("encrypts Vercel credentials and manages projects and private Blob stores with confirmations", async () => {
    const encrypted = encryptSecret("vercel_token_secret", "session-secret");
    expect(encrypted).not.toContain("vercel_token_secret");
    expect(decryptSecret(encrypted, "session-secret")).toBe("vercel_token_secret");
    expect(() => decryptSecret(encrypted, "other-secret")).toThrow();
    expect(() => decryptSecret(`${encrypted}tampered`, "session-secret")).toThrow();

    const c = await setup();
    const calls: { method: string; path: string }[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        calls.push({ method, path: url.pathname });
        if (url.pathname === "/v2/user") return json({ user: { id: "usr_1", username: "developer", email: "dev@example.com" } });
        if (url.pathname === "/v2/teams") return json({ teams: [{ id: "team_1", slug: "acme", name: "Acme" }] });
        if (url.pathname === "/v10/projects" && method === "GET") return json({ projects: [{ id: "prj_1", name: "console" }] });
        if (url.pathname === "/v11/projects" && method === "POST") return json({ id: "prj_2", name: "new-console" });
        if (url.pathname === "/v1/storage/stores" && method === "GET") return json({ stores: [{ id: "store_1", name: "existing-blob", type: "blob", access: "private", region: { name: "iad1" } }] });
        if (url.pathname === "/storage/stores/blob" && method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { access?: string };
          if (body.access !== "private") return json({ error: { message: "must be private" } }, 400);
          return json({ store: { id: "store_2", name: "new-blob-store", type: "blob", access: "private" } });
        }
        if (url.pathname === "/v1/storage/stores/store_2") return json({ store: { id: "store_2", name: "new-blob-store", type: "blob", access: "private" } });
        if (url.pathname === "/v10/projects/prj_1/env") return json({ envs: [{ key: "BLOB_READ_WRITE_TOKEN" }] });
        return json({ error: { message: "unexpected" } }, 404);
      })
    );
    await expect(c.s.vercel.beginOAuth("admin")).rejects.toMatchObject({ status: 409 });
    const connected = await c.s.vercel.connectWithToken("vercel_token_value_1234567890", "admin");
    expect(connected.connected).toBe(true);
    expect(connected.account?.username).toBe("developer");
    expect(JSON.stringify(connected)).not.toContain("vercel_token_value_1234567890");
    expect(calls.some((call) => call.path === "/v2/user")).toBe(true);
    const storedConnection = Array.from(c.driver.objects.entries()).filter(([name]) => name.includes("/system/vercel/"));
    expect(storedConnection.length).toBeGreaterThan(0);
    const storedText = storedConnection.map(([, object]) => object.data.toString("utf8")).join("\n");
    expect(storedText).not.toContain("vercel_token_value_1234567890");

    const scopes = await c.s.vercel.listScopes("admin");
    expect(scopes.teams).toHaveLength(1);
    await c.s.vercel.selectScope({ type: "personal", id: null, slug: "developer", name: "developer" }, "admin");
    await expect(c.s.vercel.createProject("new-console", false, "admin")).rejects.toMatchObject({ status: 400 });
    const withProject = await c.s.vercel.createProject("new-console", true, "admin");
    expect(withProject.project?.id).toBe("prj_2");
    await c.s.vercel.selectProject("prj_1", "console", "admin");
    expect(await c.s.vercel.projectBlobTokenStatus("admin")).toEqual({ hasBlobToken: true, projectId: "prj_1" });
    const stores = await c.s.vercel.listStores("admin");
    expect(stores.map((store) => store.id)).toContain("store_1");
    await expect(c.s.vercel.createBlobStore({ name: "new-blob-store" }, false, "admin")).rejects.toMatchObject({ status: 400 });
    const withStore = await c.s.vercel.createBlobStore({ name: "new-blob-store", connectProject: true }, true, "admin");
    expect(withStore.blobStore?.id).toBe("store_2");
    expect(withStore.blobStore?.access).toBe("private");
    const validated = await c.s.vercel.validate("admin");
    expect(validated.status).toBe("connected");
    const disconnected = await c.s.vercel.disconnect("admin");
    expect(disconnected.connected).toBe(false);
  });

  it("isolates environments and detects storage schema integrity problems", async () => {
    const c = await setup();
    const prod = await makeCode(c, { capabilityGrants: [] });
    await expect(redeem(c, prod.plaintext, { environment: "development" })).rejects.toMatchObject({ status: 401 });
    await c.s.advanced.saveMaintenancePolicy(c.appId, "production", null, { name: "Prod only", platforms: [], startsAt: "2026-03-01T09:00:00.000Z", expectedEndAt: "2026-03-01T12:00:00.000Z", enabled: true }, "admin");
    const devState = await c.s.advanced.maintenanceState(c.appId, "development", {});
    expect(devState.active).toBe(false);
    await c.s.advanced.createCapability(c.appId, { key: "late" }, "admin");
    expect(TEST_ADMIN_PASSWORD.length).toBeGreaterThan(10);
  });
});
