import { describe, expect, it } from "vitest";
import { createTestApplication, createTestHarness, createCustomCode, fixedNow, generateCodes, publicContext, TEST_ADMIN_PASSWORD, TEST_ADMIN_USERNAME } from "../helpers/harness";
import { AlreadyExistsError, ApiError, PreconditionFailedError } from "../../lib/server/errors";
import { login, requireAdmin, logout, ADMIN_COOKIE_NAME } from "../../lib/server/auth";
import { buildVerificationKeys, verifyAuthorizationToken } from "../../lib/server/signing";
import { hashPassword, verifyJws } from "../../lib/server/crypto";

function expectApiError(error: unknown, status: number, code: string): void {
  expect(error).toBeInstanceOf(ApiError);
  const apiError = error as ApiError;
  expect(apiError.status).toBe(status);
  expect(apiError.code).toBe(code);
}

describe("applications and policy isolation", () => {
  it("creates default policies for each environment and isolates application data", async () => {
    const { service } = createTestHarness();
    const appA = await service.applications.create(
      { name: "App A", bundleIdentifier: "com.example.a", environments: ["development", "production"] },
      "tester"
    );
    const appB = await service.applications.create(
      { name: "App B", bundleIdentifier: "com.example.b", environments: ["production"] },
      "tester"
    );

    expect(appA.environments).toEqual(["development", "production"]);
    const policyA = await service.getPolicyView(appA.id, "production");
    const policyB = await service.getPolicyView(appB.id, "production");
    expect(policyA.mode).toBe("access_code_required");
    expect(policyA.revision).toBe(1);
    expect(policyB.revision).toBe(1);

    // Codes are scoped to one application and environment.
    const { plaintext } = await generateCodes(service, appA.id);
    const contextB = publicContext(appB.id);
    await expect(
      service.redeemCode({ context: contextB, code: plaintext, idempotencyKey: "idem-cross-app-1" })
    ).rejects.toMatchObject({ code: "invalid_code" });

    // A code created in production does not exist in development.
    const devContext = publicContext(appA.id, { environment: "development" });
    await expect(
      service.redeemCode({ context: devContext, code: plaintext, idempotencyKey: "idem-cross-env-1" })
    ).rejects.toMatchObject({ code: "invalid_code" });

    // Updating app A policy does not affect app B.
    await service.updatePolicy(appA.id, "production", { mode: "maintenance", maintenanceMessage: "Down for A" }, "tester");
    const updatedB = await service.getPolicyView(appB.id, "production");
    expect(updatedB.mode).toBe("access_code_required");
    expect(updatedB.revision).toBe(1);
  });

  it("handles environment addition, archival and provisioning toggles", async () => {
    const { service } = createTestHarness();
    const app = await service.applications.create(
      { name: "Env App", bundleIdentifier: "com.example.envapp", environments: ["production"] },
      "tester"
    );
    const updated = await service.applications.update(app.id, { environments: ["production", "beta"] });
    expect(updated.environments).toContain("beta");
    const betaPolicy = await service.getPolicyView(app.id, "beta");
    expect(betaPolicy.mode).toBe("access_code_required");

    await service.applications.update(app.id, { archived: true });
    await expect(service.getPolicy({ applicationId: app.id, environment: "production" })).rejects.toMatchObject({
      status: 403,
      code: "application_archived",
    });

    await service.applications.update(app.id, { archived: false, provisioningEnabled: false });
    const { plaintext } = await generateCodes(service, app.id);
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-disabled-app" })
    ).rejects.toMatchObject({ status: 403, code: "provisioning_disabled" });
  });

  it("rejects malformed application and identifier inputs", async () => {
    const { service } = createTestHarness();
    await expect(service.applications.create({ name: "", bundleIdentifier: "com.example.x" }, "tester")).rejects.toThrow(/name/i);
    await expect(service.applications.create({ name: "Bad", bundleIdentifier: "not a bundle" }, "tester")).rejects.toThrow(/bundleIdentifier/i);
    await expect(service.applications.create({ name: "Bad", bundleIdentifier: "com.example.x", environments: [] }, "tester")).rejects.toThrow(/environments/i);
    await expect(service.applications.get("../escape")).rejects.toMatchObject({ code: "invalid_identifier" });
    await expect(service.getPolicyView("missing-app", "production")).rejects.toMatchObject({ status: 404 });
  });
});

describe("access codes", () => {
  it("generates codes with the requested format, stores only digests, and never exposes plaintext again", async () => {
    const { service, driver } = createTestHarness();
    const app = await createTestApplication(service);
    const result = await service.createCodes(
      app.id,
      "production",
      {
        mode: "generate",
        count: 3,
        label: "Wave 1",
        generator: {
          prefix: "BETA",
          suffix: "X",
          randomLength: 8,
          uppercase: true,
          lowercase: false,
          numbers: true,
          symbols: false,
          customAlphabet: "",
          separator: "-",
          groupSize: 4,
          caseSensitive: false,
          excludeAmbiguous: false,
        },
      },
      "tester"
    );
    expect(result.plaintexts).toHaveLength(3);
    for (const plaintext of result.plaintexts) {
      expect(plaintext).toMatch(/^BETA[0-9A-Z]{4}-[0-9A-Z]{4}X$/);
    }
    expect(new Set(result.plaintexts).size).toBe(3);
    expect(result.codes[0].label).toBe("Wave 1");

    // Admin views never contain the digest or plaintext.
    const listed = await service.listCodes(app.id, "production", {});
    expect(listed.items).toHaveLength(3);
    const serializedViews = JSON.stringify(listed);
    expect(serializedViews).not.toContain("digest");
    for (const plaintext of result.plaintexts) {
      expect(serializedViews).not.toContain(plaintext);
    }

    // Stored records use keyed lookup hashes as file names and never contain the plaintext.
    const storedDump = Array.from(driver.objects.values())
      .map((object) => object.data.toString("utf8"))
      .join("\n");
    for (const plaintext of result.plaintexts) {
      expect(storedDump).not.toContain(plaintext);
    }
    expect(storedDump).toContain("\"digest\"");
  });

  it("creates custom codes case-insensitively by default and rejects duplicates and weak codes", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const created = await service.createCodes(
      app.id,
      "production",
      { mode: "custom", code: "WELCOME-2026-BETA" },
      "tester"
    );
    expect(created.plaintexts).toEqual(["WELCOME-2026-BETA"]);

    // Repeating the same value in the same scope collides.
    await expect(
      service.createCodes(app.id, "production", { mode: "custom", code: "WELCOME-2026-BETA" }, "tester")
    ).rejects.toMatchObject({ status: 409, code: "duplicate_code" });

    await expect(
      service.createCodes(app.id, "production", { mode: "custom", code: "short" }, "tester")
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service.createCodes(app.id, "production", { mode: "custom", code: "lowercase-code-value" }, "tester")
    ).rejects.toMatchObject({ status: 400 });

    // Case-sensitive codes may use lowercase and remain distinct from uppercase.
    await service.createCodes(app.id, "production", { mode: "custom", code: "Case-Sensitive-Code", caseSensitive: true }, "tester");
    const listed = await service.listCodes(app.id, "production", {});
    expect(listed.items).toHaveLength(2);
  });

  it("validates generator options and enforces entropy minimums", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    await expect(
      service.createCodes(
        app.id,
        "production",
        {
          mode: "generate",
          generator: {
            prefix: "APP",
            suffix: "",
            randomLength: 4,
            uppercase: true,
            lowercase: false,
            numbers: false,
            symbols: false,
            customAlphabet: "",
            separator: "-",
            groupSize: 0,
            caseSensitive: false,
            excludeAmbiguous: false,
          },
        },
        "tester"
      )
    ).rejects.toThrow(/entropy|randomness/i);

    await expect(
      service.createCodes(
        app.id,
        "production",
        {
          mode: "generate",
          count: 201,
          generator: {
            prefix: "APP",
            suffix: "",
            randomLength: 12,
            uppercase: true,
            lowercase: false,
            numbers: true,
            symbols: false,
            customAlphabet: "",
            separator: "-",
            groupSize: 4,
            caseSensitive: false,
            excludeAmbiguous: false,
          },
        },
        "tester"
      )
    ).rejects.toThrow(/count/i);
  });

  it("disables, re-enables and revokes codes with effective status filters", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext, codeId } = await generateCodes(service, app.id);

    await service.updateCode(app.id, "production", codeId, { disabled: true }, "tester");
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-disabled-code" })
    ).rejects.toMatchObject({ code: "code_disabled" });

    await service.updateCode(app.id, "production", codeId, { disabled: false }, "tester");
    const redeemed = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-reenabled-code" });
    expect(redeemed.status).toBe("authorized");

    const revoked = await service.revokeCode(app.id, "production", codeId, { invalidateSessions: false }, "tester");
    expect(revoked.code.status).toBe("revoked");
    expect(revoked.revokedSessions).toBe(0);
    await expect(
      service.updateCode(app.id, "production", codeId, { label: "nope" }, "tester")
    ).rejects.toMatchObject({ code: "code_revoked" });
    await expect(
      service.redeemCode({ context: publicContext(app.id, { installationId: "install-revoke-x1" }), code: plaintext, idempotencyKey: "idem-revoked-code" })
    ).rejects.toMatchObject({ code: "code_revoked" });

    const activeList = await service.listCodes(app.id, "production", { status: "active" });
    expect(activeList.items).toHaveLength(0);
    const revokedList = await service.listCodes(app.id, "production", { status: "revoked" });
    expect(revokedList.items).toHaveLength(1);
    const searchList = await service.listCodes(app.id, "production", { search: "APP" });
    expect(searchList.items).toHaveLength(1);
  });

  it("enforces scheduled and expired code windows", async () => {
    const clock = fixedNow("2026-01-01T00:00:00.000Z") as (() => Date) & { set: (next: string) => void };
    const { service } = createTestHarness(clock);
    const app = await createTestApplication(service);
    await createCustomCode(service, app.id, "FUTURE-CODE-2026", {
      activationAt: "2026-02-01T00:00:00.000Z",
      expiresAt: "2026-03-01T00:00:00.000Z",
    });
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: "FUTURE-CODE-2026", idempotencyKey: "idem-future-code" })
    ).rejects.toMatchObject({ code: "code_not_yet_active" });

    clock.set("2026-02-15T00:00:00.000Z");
    const ok = await service.redeemCode({ context: publicContext(app.id), code: "FUTURE-CODE-2026", idempotencyKey: "idem-active-code" });
    expect(ok.status).toBe("authorized");

    await createCustomCode(service, app.id, "EXPIRING-CODE-2026", { expiresAt: "2026-02-20T00:00:00.000Z" });
    clock.set("2026-02-21T00:00:00.000Z");
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: "EXPIRING-CODE-2026", idempotencyKey: "idem-expired-code" })
    ).rejects.toMatchObject({ code: "code_expired" });
    const listed = await service.listCodes(app.id, "production", { status: "expired" });
    expect(listed.items.length).toBe(1);
    await expect(
      service.updateCode(app.id, "production", listed.items[0].id, { disabled: false }, "tester")
    ).rejects.toMatchObject({ code: "code_expired" });
  });
});

describe("redemption concurrency, idempotency and limits", () => {
  it("returns the same session for a repeated idempotency key and counts one redemption", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext, codeId } = await generateCodes(service, app.id, { maxRedemptions: 5 });
    const first = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-repeat-key" });
    const second = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-repeat-key" });
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.authorizationId).toBe(first.authorizationId);
    const code = await service.getCode(app.id, "production", codeId);
    expect(code.redemptionCount).toBe(1);

    // A different installation using the same idempotency key is rejected.
    await expect(
      service.redeemCode({ context: publicContext(app.id, { installationId: "install-other-999" }), code: plaintext, idempotencyKey: "idem-repeat-key" })
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
  });

  it("enforces maxRedemptions atomically under concurrent redemptions", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext, codeId } = await generateCodes(service, app.id, { maxRedemptions: 2 });
    const attempts = ["install-race-0001", "install-race-0002", "install-race-0003", "install-race-0004", "install-race-0005"].map(
      (installationId, index) =>
        service
          .redeemCode({ context: publicContext(app.id, { installationId }), code: plaintext, idempotencyKey: `idem-race-key-${index}` })
          .then(() => "ok" as const)
          .catch((error: unknown) => (error instanceof ApiError ? error.code : "unknown"))
    );
    const outcomes = await Promise.all(attempts);
    expect(outcomes.filter((outcome) => outcome === "ok")).toHaveLength(2);
    expect(outcomes.filter((outcome) => outcome === "code_limit_reached")).toHaveLength(3);
    const code = await service.getCode(app.id, "production", codeId);
    expect(code.redemptionCount).toBe(2);
    expect(code.effectiveStatus).toBe("active");

    // Lowering the limit below the redemption count is rejected.
    await expect(
      service.updateCode(app.id, "production", codeId, { maxRedemptions: 1 }, "tester")
    ).rejects.toThrow(/redemption count/i);
  });

  it("rejects invalid codes and rate limits abusive redemption attempts", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: "NOT-A-REAL-CODE", idempotencyKey: "idem-invalid-code" })
    ).rejects.toMatchObject({ status: 401, code: "invalid_code" });

    let limited = false;
    for (let index = 0; index < 35; index += 1) {
      try {
        await service.redeemCode({ context: publicContext(app.id, { installationId: `install-limit-${String(index).padStart(4, "0")}` }), code: "NOT-A-REAL-CODE", idempotencyKey: `idem-rate-key-${index}` });
      } catch (error) {
        if (error instanceof ApiError && error.code === "rate_limited") {
          limited = true;
          break;
        }
      }
    }
    expect(limited).toBe(true);
  });

  it("validates public request shape", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    await expect(
      service.redeemCode({ context: publicContext(app.id, { environment: "staging" }), code: "ABC", idempotencyKey: "idem-short" })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.redeemCode({ context: publicContext(app.id, { installationId: "../bad id" }), code: "ABC", idempotencyKey: "idem-short" })
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("sessions, devices and policy enforcement", () => {
  it("verifies, refreshes and revokes sessions and rejects tampered tokens", async () => {
    const { service, config } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext } = await generateCodes(service, app.id);
    const redemption = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-session-flow" });

    // Token is a valid ES256 JWS signed by the configured key.
    const verified = verifyAuthorizationToken(redemption.authorizationToken, config);
    expect(verified.sessionID).toBe(redemption.sessionId);
    expect(verified.applicationID).toBe(app.id);

    const valid = await service.verifySession({ token: redemption.authorizationToken, context: publicContext(app.id) });
    expect(valid.status).toBe("valid");
    expect(typeof valid.authorizationToken).toBe("string");

    const refreshed = await service.refreshSession({ token: redemption.authorizationToken, context: publicContext(app.id) });
    expect(refreshed.status).toBe("valid");
    expect(new Date(refreshed.expiresAt as string).getTime()).toBeGreaterThanOrEqual(new Date(redemption.expiresAt).getTime());

    const tampered = `${redemption.authorizationToken.slice(0, -3)}abc`;
    await expect(service.verifySession({ token: tampered })).rejects.toMatchObject({ status: 401, code: "invalid_token" });

    // Context that does not match the token claims is rejected.
    const otherApp = await createTestApplication(service);
    await expect(
      service.verifySession({ token: redemption.authorizationToken, context: publicContext(otherApp.id) })
    ).rejects.toMatchObject({ status: 401, code: "invalid_token" });

    const selfRevoked = await service.revokeSession({ token: redemption.authorizationToken });
    expect(selfRevoked.revoked).toBe(true);
    const afterRevoke = await service.verifySession({ token: redemption.authorizationToken });
    expect(afterRevoke.status).toBe("revoked");

    const adminRevoked = await service.revokeSessionByAdmin(app.id, "production", redemption.sessionId, "tester");
    expect(adminRevoked.revoked).toBe(true);
    expect(adminRevoked.revocationReason).not.toBeNull();

    const sessions = await service.listSessions(app.id, "production", {});
    expect(sessions.items).toHaveLength(1);
    expect(sessions.items[0].effectiveStatus).toBe("revoked");
  });

  it("expires sessions and allows refresh only while policy permits", async () => {
    const clock = fixedNow("2026-01-01T00:00:00.000Z") as (() => Date) & { advance: (ms: number) => void };
    const { service } = createTestHarness(clock);
    const app = await createTestApplication(service);
    const { plaintext } = await generateCodes(service, app.id, { authorizationDurationSeconds: 3600 });
    const redemption = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-expiry-flow" });

    clock.advance(2 * 3600 * 1000);
    const expired = await service.verifySession({ token: redemption.authorizationToken });
    expect(expired.status).toBe("expired");
    const refreshed = await service.refreshSession({ token: redemption.authorizationToken });
    expect(refreshed.status).toBe("valid");

    // With keepAuthorizedUsersAuthorized off, an expired session cannot be renewed.
    const { plaintext: code2 } = await generateCodes(service, app.id, { authorizationDurationSeconds: 3600 });
    const redemption2 = await service.redeemCode({ context: publicContext(app.id, { installationId: "install-expiry-0002" }), code: code2, idempotencyKey: "idem-expiry-flow-2" });
    await service.updatePolicy(app.id, "production", { keepAuthorizedUsersAuthorized: false }, "tester");
    clock.advance(2 * 3600 * 1000);
    const refreshed2 = await service.refreshSession({ token: redemption2.authorizationToken });
    expect(refreshed2.status).toBe("expired");
  });

  it("applies policy generation changes and revalidation requirements to existing sessions", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext } = await generateCodes(service, app.id);
    const redemption = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-policy-flow" });

    // A normal policy update increments revision without invalidating the session.
    const normalUpdate = await service.updatePolicy(app.id, "production", { mode: "access_code_required", customMessage: "Hello" }, "tester");
    expect(normalUpdate.policy.revision).toBe(2);
    expect(normalUpdate.policy.authorizationGeneration).toBe(1);
    expect(normalUpdate.revokedSessions).toBe(0);
    const stillValid = await service.verifySession({ token: redemption.authorizationToken });
    expect(stillValid.status).toBe("valid");

    // Requiring revalidation rejects sessions issued under the previous revision.
    await service.updatePolicy(app.id, "production", { requireSessionRevalidation: true }, "tester");
    const revalidation = await service.verifySession({ token: redemption.authorizationToken });
    expect(revalidation.status).toBe("revalidation_required");

    // Invalidating all sessions increments the generation and revokes active sessions.
    const invalidating = await service.updatePolicy(app.id, "production", { invalidateAllSessions: true }, "tester");
    expect(invalidating.policy.authorizationGeneration).toBe(2);
    expect(invalidating.revokedSessions).toBe(1);
    const afterGeneration = await service.verifySession({ token: redemption.authorizationToken });
    expect(afterGeneration.status).toBe("revoked");
    const refreshed = await service.refreshSession({ token: redemption.authorizationToken });
    expect(refreshed.status).toBe("revoked");

    // Catalog of policy modes that block access.
    await service.updatePolicy(app.id, "production", { mode: "maintenance", maintenanceMessage: "Upgrading" }, "tester");
    const maintenance = await service.verifySession({ token: redemption.authorizationToken });
    expect(maintenance.status).toBe("revoked"); // session was already revoked

    const { plaintext: code2 } = await generateCodes(service, app.id);
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: code2, idempotencyKey: "idem-maint-flow" })
    ).rejects.toMatchObject({ status: 423, code: "maintenance" });
    const policyToken = await service.getPolicy({ applicationId: app.id, environment: "production" });
    const keys = buildVerificationKeys(service.config);
    const verifiedPolicy = verifyJws<{ policy: { mode: string; revision: number } }>(policyToken.policyToken, keys);
    expect(verifiedPolicy.payload.policy.mode).toBe("maintenance");

    await service.updatePolicy(app.id, "production", { mode: "emergency_lockdown" }, "tester");
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: code2, idempotencyKey: "idem-lockdown-flow" })
    ).rejects.toMatchObject({ status: 423, code: "locked_down" });

    await service.updatePolicy(app.id, "production", { mode: "private" }, "tester");
    await expect(
      service.redeemCode({ context: publicContext(app.id), code: code2, idempotencyKey: "idem-private-flow" })
    ).rejects.toMatchObject({ status: 403, code: "redemptions_disabled" });

    await service.updatePolicy(app.id, "production", { mode: "public" }, "tester");
    const { plaintext: code3 } = await generateCodes(service, app.id);
    const publicRedeem = await service.redeemCode({ context: publicContext(app.id, { installationId: "install-public-01" }), code: code3, idempotencyKey: "idem-public-flow" });
    expect(publicRedeem.status).toBe("authorized");
  });

  it("enforces version, account, device binding and device revocation", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext } = await generateCodes(service, app.id);

    await service.updatePolicy(app.id, "production", { minimumAppVersion: "2.0.0", minimumBuildNumber: "20" }, "tester");
    await expect(
      service.redeemCode({ context: publicContext(app.id, { appVersion: "1.9.9", buildNumber: "19" }), code: plaintext, idempotencyKey: "idem-version-flow" })
    ).rejects.toMatchObject({ status: 400, code: "version_restricted" });
    await service.updatePolicy(app.id, "production", { minimumAppVersion: null, minimumBuildNumber: null, mode: "account_restricted", allowedAccountIds: ["acct-1"] }, "tester");
    await expect(
      service.redeemCode({ context: publicContext(app.id, { accountId: "acct-2" }), code: plaintext, idempotencyKey: "idem-account-flow" })
    ).rejects.toMatchObject({ status: 403, code: "account_restricted" });

    await service.updatePolicy(app.id, "production", { mode: "access_code_required", allowedAccountIds: [] }, "tester");
    const redeemed = await service.redeemCode({ context: publicContext(app.id, { accountId: "acct-1" }), code: plaintext, idempotencyKey: "idem-device-flow" });
    expect(redeemed.status).toBe("authorized");

    // Register device for this installation.
    const registered = await service.registerDevice({
      context: publicContext(app.id, { accountId: "acct-1" }),
      platform: "iOS",
      osVersion: "19.0",
    });
    expect(registered.authorized).toBe(true);
    expect(registered.revoked).toBe(false);

    const revoked = await service.revokeDevice(app.id, "production", "install-12345678", "tester");
    expect(revoked.device.revoked).toBe(true);
    expect(revoked.revokedSessions).toBe(1);
    const afterDeviceRevoke = await service.verifySession({ token: redeemed.authorizationToken });
    expect(afterDeviceRevoke.status).toBe("revoked");
    const devices = await service.listDevices(app.id, "production", { status: "revoked" });
    expect(devices.items).toHaveLength(1);

    const { plaintext: code2 } = await generateCodes(service, app.id);
    await expect(
      service.redeemCode({ context: publicContext(app.id, { accountId: "acct-1" }), code: code2, idempotencyKey: "idem-device-flow-2" })
    ).rejects.toMatchObject({ status: 403 });
  });

  it("revokes sessions on code revocation only when requested or by default", async () => {
    const { service } = createTestHarness();
    const app = await createTestApplication(service);
    const first = await generateCodes(service, app.id);
    const second = await generateCodes(service, app.id);

    const r1 = await service.redeemCode({ context: publicContext(app.id), code: first.plaintext, idempotencyKey: "idem-code-revoke-1" });
    const r2 = await service.redeemCode({ context: publicContext(app.id, { installationId: "install-code-revoke-2" }), code: second.plaintext, idempotencyKey: "idem-code-revoke-2" });

    // Without invalidateSessions, the existing session remains valid because the code record says sessions are not invalidated.
    const noInvalidate = await service.revokeCode(app.id, "production", first.codeId, { invalidateSessions: false }, "tester");
    expect(noInvalidate.revokedSessions).toBe(0);
    expect((await service.verifySession({ token: r1.authorizationToken })).status).toBe("valid");

    // With invalidateSessions, active sessions for the code are revoked and verification reports code_revoked.
    const withInvalidate = await service.revokeCode(app.id, "production", second.codeId, { invalidateSessions: true }, "tester");
    expect(withInvalidate.revokedSessions).toBe(1);
    const after = await service.verifySession({ token: r2.authorizationToken });
    expect(after.status).toBe("revoked");
  });

  it("keeps records across service re-instantiation using the same Blob driver", async () => {
    const { service, newService } = createTestHarness();
    const app = await createTestApplication(service);
    const { plaintext, codeId } = await generateCodes(service, app.id);
    const redemption = await service.redeemCode({ context: publicContext(app.id), code: plaintext, idempotencyKey: "idem-persist-flow" });

    const restarted = newService();
    const apps = await restarted.applications.list();
    expect(apps.map((item) => item.id)).toEqual([app.id]);
    const verified = await restarted.verifySession({ token: redemption.authorizationToken });
    expect(verified.status).toBe("valid");
    const code = await restarted.getCode(app.id, "production", codeId);
    expect(code.redemptionCount).toBe(1);
    const audit = await restarted.listActivity({ applicationId: app.id, environment: "production" });
    expect(audit.items.length).toBeGreaterThan(0);
    const health = await restarted.health();
    expect(health.status).toBe("ok");
    const overview = await restarted.overview(app.id, "production");
    expect(overview.activeSessions).toBe(1);
    expect(overview.authorizedDevices).toBe(1);
    expect(overview.storage.reachable).toBe(true);
  });

  it("uses conditional writes with ETags and paginates storage listings", async () => {
    const { service, driver } = createTestHarness();
    const storage = service.storage;
    const created = await storage.createJson("custom/record.json", { value: 1 });
    await expect(storage.createJson("custom/record.json", { value: 2 })).rejects.toBeInstanceOf(AlreadyExistsError);
    const updated = await storage.writeJson("custom/record.json", { value: 2 }, { ifMatch: created.etag });
    expect(updated.etag).not.toBe(created.etag);
    await expect(storage.writeJson("custom/record.json", { value: 3 }, { ifMatch: created.etag })).rejects.toBeInstanceOf(PreconditionFailedError);

    for (let index = 0; index < 7; index += 1) {
      await storage.createJson(`custom/page-${index}.json`, { index });
    }
    driver.listPageSize = 2;
    const listed = await storage.listJson<{ index: number }>("custom/");
    expect(listed).toHaveLength(8);
  });
});

describe("admin authentication and secrets", () => {
  it("logs in with correct credentials, sets a hardened cookie and enforces CSRF", async () => {
    const { service, config } = createTestHarness();
    const request = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    const result = await login(request, service, config, { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD });
    expect(result.setCookie).toContain(`${ADMIN_COOKIE_NAME}=`);
    expect(result.setCookie).toContain("HttpOnly");
    expect(result.setCookie).toContain("SameSite=Lax");
    expect(result.setCookie).toContain("Path=/");
    const cookie = result.setCookie.split(";")[0];

    const getRequest = new Request("http://localhost:3000/api/v1/admin/applications", { headers: { cookie } });
    const admin = await requireAdmin(getRequest, service);
    expect(admin.username).toBe(TEST_ADMIN_USERNAME);

    const postWithoutCsrf = new Request("http://localhost:3000/api/v1/admin/applications", { method: "POST", headers: { cookie } });
    await expect(requireAdmin(postWithoutCsrf, service)).rejects.toMatchObject({ status: 403, code: "csrf_failed" });

    const postWithCsrf = new Request("http://localhost:3000/api/v1/admin/applications", {
      method: "POST",
      headers: { cookie, "x-ap-csrf": admin.csrfToken },
    });
    await expect(requireAdmin(postWithCsrf, service)).resolves.toMatchObject({ username: TEST_ADMIN_USERNAME });

    const badCookie = new Request("http://localhost:3000/api/v1/admin/applications", { headers: { cookie: `${ADMIN_COOKIE_NAME}=forged-session-id` } });
    await expect(requireAdmin(badCookie, service)).rejects.toMatchObject({ status: 401, code: "unauthenticated" });

    await logout(postWithCsrf, service, admin);
    await expect(requireAdmin(getRequest, service)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects wrong credentials and persists rate limiting across attempts", async () => {
    const { service, config } = createTestHarness();
    let lastError: unknown;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const request = new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.5" },
      });
      try {
        await login(request, service, config, { username: TEST_ADMIN_USERNAME, password: "wrong-password" });
      } catch (error) {
        lastError = error;
        if (error instanceof ApiError && error.status === 429) break;
      }
    }
    expectApiError(lastError, 429, "rate_limited");
  });

  it("accepts only scrypt password hash format and supports hashPassword verification", async () => {
    const { service, config } = createTestHarness();
    const request = new Request("http://localhost:3000/api/auth/login", { method: "POST", headers: { "x-forwarded-for": "198.51.100.20" } });
    await expect(login(request, service, { ...config, adminPasswordHash: "plaintext-password" }, { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD })).rejects.toMatchObject({
      status: 401,
      code: "invalid_credentials",
    });
    const another = hashPassword("another-password", { N: 1024, r: 8, p: 1, keyLength: 64 });
    expect(another.startsWith("scrypt$")).toBe(true);
  });

  it("does not store plaintext secrets in the Blob namespace", async () => {
    const { service, config, driver } = createTestHarness();
    const app = await createTestApplication(service);
    await createCustomCode(service, app.id, "SECRET-CODE-VALUE-2026");
    await service.createCodes(app.id, "production", { mode: "custom", code: "SECOND-SECRET-CODE-2026" }, "tester");

    const dump = Array.from(driver.objects.values())
      .map((object) => object.data.toString("utf8"))
      .join("\n");
    expect(dump).not.toContain("SECRET-CODE-VALUE-2026");
    expect(dump).not.toContain("SECOND-SECRET-CODE-2026");
    expect(dump).not.toContain(TEST_ADMIN_PASSWORD);
    expect(dump).not.toContain(config.sessionSecret);
    expect(dump).not.toContain(config.codeHashSecret);
    expect(dump).not.toContain(config.signingPrivateKey);
    expect(dump).not.toContain(config.blobToken);
  });
});
