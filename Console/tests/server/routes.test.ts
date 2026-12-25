import { beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_ADMIN_PASSWORD, TEST_ADMIN_USERNAME, createTestConfig } from "../helpers/harness";
import { createService } from "../../lib/server/instance";

const blobState = vi.hoisted(() => ({
  objects: new Map<string, { data: string; etag: string }>(),
  counter: 0,
}));

vi.mock("@vercel/blob", () => {
  class BlobPreconditionFailedError extends Error {}
  const put = async (pathname: string, body: unknown, options: { ifMatch?: string; allowOverwrite?: boolean } = {}) => {
    const existing = blobState.objects.get(pathname);
    if (options.ifMatch) {
      if (!existing || existing.etag !== options.ifMatch) {
        throw Object.assign(new Error("Precondition failed"), { statusCode: 412 });
      }
    } else if (!options.allowOverwrite && existing) {
      throw Object.assign(new Error("Blob already exists"), { statusCode: 409 });
    }
    blobState.counter += 1;
    const etag = `blob-etag-${blobState.counter}`;
    const data = typeof body === "string" ? body : Buffer.from(body as Uint8Array).toString("utf8");
    blobState.objects.set(pathname, { data, etag });
    return { pathname, etag, url: `https://blob.example/${pathname}` };
  };
  const get = async (pathname: string) => {
    const existing = blobState.objects.get(pathname);
    if (!existing) return null;
    return {
      statusCode: 200,
      stream: new Response(existing.data).body,
      blob: { pathname, etag: existing.etag, size: existing.data.length, uploadedAt: new Date() },
    };
  };
  const list = async (options: { prefix?: string; cursor?: string; limit?: number }) => {
    const prefix = options.prefix ?? "";
    const names = Array.from(blobState.objects.keys())
      .filter((name) => name.startsWith(prefix))
      .sort();
    const offset = options.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0;
    const limit = options.limit ?? 1000;
    const page = names.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const hasMore = nextOffset < names.length;
    return {
      blobs: page.map((pathname) => ({
        pathname,
        etag: blobState.objects.get(pathname)?.etag ?? "",
        size: blobState.objects.get(pathname)?.data.length ?? 0,
        uploadedAt: new Date(),
      })),
      cursor: hasMore ? String(nextOffset) : undefined,
      hasMore,
    };
  };
  const del = async (pathname: string) => {
    blobState.objects.delete(pathname);
  };
  return { put, get, list, del, BlobPreconditionFailedError };
});

import { GET as healthGET } from "../../app/api/v1/health/route";
import { GET as policyGET } from "../../app/api/v1/policy/route";
import { POST as redeemPOST } from "../../app/api/v1/codes/redeem/route";
import { POST as registerPOST } from "../../app/api/v1/devices/register/route";
import { POST as verifyPOST } from "../../app/api/v1/sessions/verify/route";
import { POST as refreshPOST } from "../../app/api/v1/sessions/refresh/route";
import { POST as revokeSessionPOST } from "../../app/api/v1/sessions/revoke/route";
import { POST as loginPOST } from "../../app/api/auth/login/route";
import { GET as sessionGET } from "../../app/api/auth/session/route";
import { POST as logoutPOST } from "../../app/api/auth/logout/route";
import { GET as applicationsGET, POST as applicationsPOST } from "../../app/api/v1/admin/applications/route";
import { GET as applicationGET, PATCH as applicationPATCH } from "../../app/api/v1/admin/applications/[id]/route";
import { GET as codesGET, POST as codesPOST } from "../../app/api/v1/admin/applications/[id]/codes/route";
import { GET as codeGET, PATCH as codePATCH } from "../../app/api/v1/admin/applications/[id]/codes/[codeID]/route";
import { POST as codeRevokePOST } from "../../app/api/v1/admin/applications/[id]/codes/[codeID]/revoke/route";
import { GET as policyAdminGET, PATCH as policyAdminPATCH } from "../../app/api/v1/admin/applications/[id]/policy/route";
import { GET as devicesGET } from "../../app/api/v1/admin/applications/[id]/devices/route";
import { POST as deviceRevokePOST } from "../../app/api/v1/admin/applications/[id]/devices/[deviceID]/revoke/route";
import { GET as sessionsGET } from "../../app/api/v1/admin/applications/[id]/sessions/route";
import { POST as sessionRevokePOST } from "../../app/api/v1/admin/applications/[id]/sessions/[sessionID]/revoke/route";
import { GET as activityGET } from "../../app/api/v1/admin/activity/route";
import { GET as storageHealthGET } from "../../app/api/v1/admin/storage/health/route";
import { GET as overviewGET } from "../../app/api/v1/admin/overview/route";
import { GET as settingsGET } from "../../app/api/v1/admin/settings/route";

interface AdminCredentials {
  cookie: string;
  csrf: string;
}

beforeAll(() => {
  const config = createTestConfig();
  process.env.BLOB_READ_WRITE_TOKEN = config.blobToken;
  process.env.AP_ADMIN_USERNAME = config.adminUsername;
  process.env.AP_ADMIN_PASSWORD_HASH = config.adminPasswordHash;
  process.env.AP_SESSION_SECRET = config.sessionSecret;
  process.env.AP_CODE_HASH_SECRET = config.codeHashSecret;
  process.env.AP_SIGNING_PRIVATE_KEY = config.signingPrivateKey;
  process.env.AP_SIGNING_PUBLIC_KEY = config.signingPublicKey;
  process.env.AP_SIGNING_KEY_ID = config.signingKeyId;
  process.env.AP_SERVER_URL = config.serverURL;
  process.env.AP_ADDITIONAL_PUBLIC_KEYS = JSON.stringify(config.additionalPublicKeys);
});

function jsonRequest(url: string, method: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost:3000${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function signIn(ip = "198.51.100.1", password = TEST_ADMIN_PASSWORD): Promise<AdminCredentials> {
  const response = await loginPOST(
    jsonRequest("/api/auth/login", "POST", { username: TEST_ADMIN_USERNAME, password }, { "x-forwarded-for": ip })
  );
  expect(response.status).toBe(200);
  const setCookie = response.headers.get("set-cookie") ?? "";
  expect(setCookie).toContain("HttpOnly");
  const payload = (await response.json()) as { csrfToken: string; authenticated: boolean; username: string };
  expect(payload.authenticated).toBe(true);
  expect(payload.username).toBe(TEST_ADMIN_USERNAME);
  return { cookie: setCookie.split(";")[0], csrf: payload.csrfToken };
}

function adminHeaders(creds: AdminCredentials, method = "GET"): Record<string, string> {
  const headers: Record<string, string> = { cookie: creds.cookie };
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers["x-ap-csrf"] = creds.csrf;
  return headers;
}

describe("HTTP route handlers", () => {
  it("serves health, rejects unauthenticated admin calls and returns a JSON error envelope", async () => {
    const health = await healthGET();
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as { status: string; storage: string; version: string };
    expect(healthBody.status).toBe("ok");
    expect(healthBody.storage).toBe("ok");

    const unauthorized = await applicationsGET(new Request("http://localhost:3000/api/v1/admin/applications"));
    expect(unauthorized.status).toBe(401);
    const unauthorizedBody = (await unauthorized.json()) as { error: { code: string; message: string; requestId: string } };
    expect(unauthorizedBody.error.code).toBe("unauthenticated");
    expect(unauthorizedBody.error.message).toBeTruthy();
    expect(unauthorizedBody.error.requestId).toBeTruthy();

    const session = await sessionGET(new Request("http://localhost:3000/api/auth/session"));
    const sessionBody = (await session.json()) as { authenticated: boolean };
    expect(sessionBody.authenticated).toBe(false);

    const malformed = await loginPOST(
      new Request("http://localhost:3000/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.2" }, body: "{not json" })
    );
    expect(malformed.status).toBe(400);
  });

  it("handles admin login, session view, CSRF enforcement and logout over HTTP", async () => {
    const wrong = await loginPOST(
      jsonRequest("/api/auth/login", "POST", { username: TEST_ADMIN_USERNAME, password: "wrong" }, { "x-forwarded-for": "198.51.100.3" })
    );
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe("invalid_credentials");

    const creds = await signIn("198.51.100.4");
    const session = await sessionGET(new Request("http://localhost:3000/api/auth/session", { headers: { cookie: creds.cookie } }));
    const sessionBody = (await session.json()) as { authenticated: boolean; username: string; csrfToken: string; config: { storageConfigured: boolean; signingKeyId: string } };
    expect(sessionBody.authenticated).toBe(true);
    expect(sessionBody.username).toBe(TEST_ADMIN_USERNAME);
    expect(sessionBody.csrfToken).toBe(creds.csrf);
    expect(sessionBody.config.storageConfigured).toBe(true);

    const noCsrf = await applicationsPOST(
      jsonRequest("/api/v1/admin/applications", "POST", { name: "No CSRF", bundleIdentifier: "com.example.nocsrf" }, { cookie: creds.cookie })
    );
    expect(noCsrf.status).toBe(403);
    expect(((await noCsrf.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");

    const loggedOut = await logoutPOST(
      jsonRequest("/api/auth/logout", "POST", {}, { cookie: creds.cookie, "x-ap-csrf": creds.csrf })
    );
    expect(loggedOut.status).toBe(200);
    expect(loggedOut.headers.get("set-cookie")).toContain("Max-Age=0");
    const afterLogout = await applicationsGET(new Request("http://localhost:3000/api/v1/admin/applications", { headers: { cookie: creds.cookie } }));
    expect(afterLogout.status).toBe(401);
  });

  it("exercises the full admin and public API flow over HTTP", async () => {
    const creds = await signIn("198.51.100.5");

    // Admin: create and inspect application.
    const createdResponse = await applicationsPOST(
      jsonRequest("/api/v1/admin/applications", "POST", { name: "Route App", bundleIdentifier: "com.example.routeapp", environments: ["production", "beta"] }, adminHeaders(creds, "POST"))
    );
    expect(createdResponse.status).toBe(201);
    const { application } = (await createdResponse.json()) as { application: { id: string; name: string; environments: string[] } };
    expect(application.name).toBe("Route App");
    expect(application.environments).toEqual(["production", "beta"]);

    const detailResponse = await applicationGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as { policies: { environment: string; revision: number }[] };
    expect(detail.policies.map((policy) => policy.environment).sort()).toEqual(["beta", "production"]);
    expect(detail.policies[0].revision).toBe(1);

    // An invalid environment query is a validation error.
    const badQuery = await policyAdminGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/policy?environment=staging`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(badQuery.status).toBe(400);
    expect(((await badQuery.json()) as { error: { code: string } }).error.code).toBe("invalid_request");

    // Admin: generate codes.
    const generateResponse = await codesPOST(
      jsonRequest(
        `/api/v1/admin/applications/${application.id}/codes?environment=production`,
        "POST",
        {
          mode: "generate",
          count: 2,
          label: "HTTP wave",
          generator: {
            prefix: "HTTP",
            suffix: "",
            randomLength: 10,
            uppercase: true,
            lowercase: false,
            numbers: true,
            symbols: false,
            customAlphabet: "",
            separator: "-",
            groupSize: 5,
            caseSensitive: false,
            excludeAmbiguous: true,
          },
        },
        adminHeaders(creds, "POST")
      ),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(generateResponse.status).toBe(201);
    const generatedText = await generateResponse.clone().text();
    expect(generatedText).not.toContain('"digest"');
    const generated = JSON.parse(generatedText) as { codes: { id: string; hint: string }[]; plaintexts: string[]; notices: string[] };
    expect(generated.plaintexts).toHaveLength(2);
    expect(generated.notices.length).toBeGreaterThan(0);
    for (const plaintext of generated.plaintexts) expect(plaintext).toMatch(/^HTTP[0-9A-Z]{5}-[0-9A-Z]{5}$/);

    const listCodes = await codesGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/codes?environment=production&search=HTTP`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id }) }
    );
    const codePage = (await listCodes.json()) as { items: { id: string; hint: string }[] };
    expect(codePage.items).toHaveLength(2);

    const singleCode = await codeGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/codes/${generated.codes[0].id}?environment=production`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id, codeID: generated.codes[0].id }) }
    );
    expect(singleCode.status).toBe(200);

    const bestCodeId = generated.codes[0].id;
    const patchedCode = await codePATCH(
      jsonRequest(`/api/v1/admin/applications/${application.id}/codes/${bestCodeId}?environment=production`, "PATCH", { label: "Renamed wave", notes: "note" }, adminHeaders(creds, "PATCH")),
      { params: Promise.resolve({ id: application.id, codeID: bestCodeId }) }
    );
    expect(patchedCode.status).toBe(200);
    expect(((await patchedCode.json()) as { code: { label: string } }).code.label).toBe("Renamed wave");

    // Public: policy, device registration, redeem, verify, refresh.
    const policyResponse = await policyGET(
      new Request(`http://localhost:3000/api/v1/policy?applicationId=${application.id}&environment=production`)
    );
    expect(policyResponse.status).toBe(200);
    const { policyToken } = (await policyResponse.json()) as { policyToken: string };
    expect(policyToken.split(".")).toHaveLength(3);

    const context = {
      applicationId: application.id,
      environment: "production",
      bundleIdentifier: "com.example.routeapp",
      appVersion: "1.0.0",
      buildNumber: "1",
      sdkVersion: "1.0.0",
      installationId: "install-http-flow-01",
    };
    const registerResponse = await registerPOST(jsonRequest("/api/v1/devices/register", "POST", { context, platform: "iOS", osVersion: "19.2" }));
    expect(registerResponse.status).toBe(200);
    const registered = (await registerResponse.json()) as { authorized: boolean; revoked: boolean; deviceId: string };
    expect(registered.revoked).toBe(false);
    expect(registered.deviceId).toBeTruthy();

    const invalidRedeem = await redeemPOST(
      jsonRequest("/api/v1/codes/redeem", "POST", { context, code: "NOT-VALID-CODE", idempotencyKey: "http-invalid-key-1" }, { "x-forwarded-for": "203.0.113.50" })
    );
    expect(invalidRedeem.status).toBe(401);
    const invalidBody = (await invalidRedeem.json()) as { error: { code: string; requestId: string } };
    expect(invalidBody.error.code).toBe("invalid_code");
    expect(invalidBody.error.requestId).toBeTruthy();

    const redeemResponse = await redeemPOST(
      jsonRequest("/api/v1/codes/redeem", "POST", { context, code: generated.plaintexts[0], idempotencyKey: "http-redeem-key-0001" }, { "x-forwarded-for": "203.0.113.51" })
    );
    expect(redeemResponse.status).toBe(200);
    const redemption = (await redeemResponse.json()) as { authorizationToken: string; sessionId: string; status: string };
    expect(redemption.status).toBe("authorized");
    expect(redemption.authorizationToken.split(".")).toHaveLength(3);

    const repeatedRedeem = await redeemPOST(
      jsonRequest("/api/v1/codes/redeem", "POST", { context, code: generated.plaintexts[0], idempotencyKey: "http-redeem-key-0001" }, { "x-forwarded-for": "203.0.113.51" })
    );
    expect(((await repeatedRedeem.json()) as { sessionId: string }).sessionId).toBe(redemption.sessionId);

    const verifyResponse = await verifyPOST(jsonRequest("/api/v1/sessions/verify", "POST", { token: redemption.authorizationToken, context }));
    expect(verifyResponse.status).toBe(200);
    expect(((await verifyResponse.json()) as { status: string }).status).toBe("valid");

    const refreshResponse = await refreshPOST(jsonRequest("/api/v1/sessions/refresh", "POST", { token: redemption.authorizationToken, context }));
    expect(((await refreshResponse.json()) as { status: string }).status).toBe("valid");

    // Admin listings for devices, sessions, overview, health, activity and settings.
    const devices = await devicesGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/devices?environment=production`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(((await devices.json()) as { items: unknown[] }).items).toHaveLength(1);

    const sessions = await sessionsGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/sessions?environment=production&status=active`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(((await sessions.json()) as { items: unknown[] }).items).toHaveLength(1);

    const overview = await overviewGET(
      new Request(`http://localhost:3000/api/v1/admin/overview?applicationId=${application.id}&environment=production`, { headers: adminHeaders(creds) })
    );
    expect(overview.status).toBe(200);
    const overviewBody = (await overview.json()) as { activeSessions: number; activeCodes: number; storage: { reachable: boolean } };
    expect(overviewBody.activeSessions).toBe(1);
    expect(overviewBody.activeCodes).toBe(2);
    expect(overviewBody.storage.reachable).toBe(true);

    const storageHealth = await storageHealthGET(new Request("http://localhost:3000/api/v1/admin/storage/health", { headers: adminHeaders(creds) }));
    expect(storageHealth.status).toBe(200);
    expect(((await storageHealth.json()) as { reachable: boolean }).reachable).toBe(true);

    const activity = await activityGET(
      new Request(`http://localhost:3000/api/v1/admin/activity?applicationId=${application.id}&environment=production&limit=50`, { headers: adminHeaders(creds) })
    );
    expect(activity.status).toBe(200);
    const activityBody = (await activity.json()) as { items: { action: string }[] };
    expect(activityBody.items.length).toBeGreaterThanOrEqual(3);
    expect(activityBody.items.some((item) => item.action === "code.redeemed")).toBe(true);

    const settings = await settingsGET(new Request("http://localhost:3000/api/v1/admin/settings", { headers: adminHeaders(creds) }));
    expect(settings.status).toBe(200);
    const settingsText = await settings.text();
    const config = createTestConfig();
    expect(settingsText).not.toContain(config.blobToken);
    expect(settingsText).not.toContain(config.signingPrivateKey);
    expect(settingsText).not.toContain(config.sessionSecret);
    expect(settingsText).not.toContain(config.codeHashSecret);
    expect(settingsText).not.toContain(config.adminPasswordHash);
    expect(settingsText).not.toContain(TEST_ADMIN_PASSWORD);
    const settingsBody = JSON.parse(settingsText) as { config: { signingPublicKey: string }; limitations: string[] };
    expect(settingsBody.config.signingPublicKey).toBe(config.signingPublicKey);
    expect(settingsBody.limitations.length).toBeGreaterThan(0);

    // Admin policy update increments revision and can invalidate sessions.
    const policyPatch = await policyAdminPATCH(
      jsonRequest(`/api/v1/admin/applications/${application.id}/policy?environment=production`, "PATCH", { customMessage: "Welcome", invalidateAllSessions: true }, adminHeaders(creds, "PATCH")),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(policyPatch.status).toBe(200);
    const policyResult = (await policyPatch.json()) as { policy: { revision: number; authorizationGeneration: number; customMessage: string }; revokedSessions: number };
    expect(policyResult.policy.revision).toBe(2);
    expect(policyResult.policy.authorizationGeneration).toBe(2);
    expect(policyResult.policy.customMessage).toBe("Welcome");
    expect(policyResult.revokedSessions).toBe(1);

    const afterPolicyVerify = await verifyPOST(jsonRequest("/api/v1/sessions/verify", "POST", { token: redemption.authorizationToken, context }));
    expect(((await afterPolicyVerify.json()) as { status: string }).status).toBe("revoked");

    const policyGet = await policyAdminGET(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/policy?environment=production`, { headers: adminHeaders(creds) }),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(policyGet.status).toBe(200);

    // Admin: revoke second code and verify revocation.
    const revokeCode = await codeRevokePOST(
      jsonRequest(`/api/v1/admin/applications/${application.id}/codes/${generated.codes[1].id}/revoke?environment=production`, "POST", { invalidateSessions: true }, adminHeaders(creds, "POST")),
      { params: Promise.resolve({ id: application.id, codeID: generated.codes[1].id }) }
    );
    expect(revokeCode.status).toBe(200);
    const revokedResult = (await revokeCode.json()) as { code: { status: string }; revokedSessions: number };
    expect(revokedResult.code.status).toBe("revoked");
    expect(revokedResult.revokedSessions).toBe(0);

    const badRevokeBody = await codeRevokePOST(
      new Request(`http://localhost:3000/api/v1/admin/applications/${application.id}/codes/${generated.codes[1].id}/revoke?environment=production`, {
        method: "POST",
        headers: { "content-type": "application/json", ...adminHeaders(creds, "POST") },
        body: "[1,2]",
      }),
      { params: Promise.resolve({ id: application.id, codeID: generated.codes[1].id }) }
    );
    expect(badRevokeBody.status).toBe(400);

    // Client self-revoke and admin revocation endpoints.
    const selfRevoke = await revokeSessionPOST(jsonRequest("/api/v1/sessions/revoke", "POST", { token: redemption.authorizationToken }));
    expect(selfRevoke.status).toBe(200);
    expect(((await selfRevoke.json()) as { revoked: boolean }).revoked).toBe(true);

    const adminSessionRevoke = await sessionRevokePOST(
      jsonRequest(`/api/v1/admin/applications/${application.id}/sessions/${encodeURIComponent(redemption.sessionId)}/revoke?environment=production`, "POST", {}, adminHeaders(creds, "POST")),
      { params: Promise.resolve({ id: application.id, sessionID: encodeURIComponent(redemption.sessionId) }) }
    );
    expect(adminSessionRevoke.status).toBe(200);

    // Admin: revoke device.
    const deviceRevoke = await deviceRevokePOST(
      jsonRequest(`/api/v1/admin/applications/${application.id}/devices/${encodeURIComponent("install-http-flow-01")}/revoke?environment=production`, "POST", {}, adminHeaders(creds, "POST")),
      { params: Promise.resolve({ id: application.id, deviceID: encodeURIComponent("install-http-flow-01") }) }
    );
    expect(deviceRevoke.status).toBe(200);
    expect(((await deviceRevoke.json()) as { device: { revoked: boolean } }).device.revoked).toBe(true);

    // Admin: patch application archive state.
    const archive = await applicationPATCH(
      jsonRequest(`/api/v1/admin/applications/${application.id}`, "PATCH", { archived: true }, adminHeaders(creds, "PATCH")),
      { params: Promise.resolve({ id: application.id }) }
    );
    expect(archive.status).toBe(200);
    const afterArchive = await policyGET(new Request(`http://localhost:3000/api/v1/policy?applicationId=${application.id}&environment=production`));
    expect(afterArchive.status).toBe(403);
    expect(((await afterArchive.json()) as { error: { code: string } }).error.code).toBe("application_archived");
  });

  it("returns 503 configuration errors instead of using fake storage when env is incomplete", async () => {
    const previous = process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    try {
      const health = await healthGET();
      expect(health.status).toBe(503);
      expect(((await health.json()) as { status: string }).status).toBe("degraded");

      const login = await loginPOST(jsonRequest("/api/auth/login", "POST", { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD }));
      expect(login.status).toBe(503);
      const loginBody = (await login.json()) as { error: { code: string; message: string } };
      expect(loginBody.error.code).toBe("configuration_error");
      expect(loginBody.error.message).toContain("BLOB_READ_WRITE_TOKEN");

      const policy = await policyGET(new Request("http://localhost:3000/api/v1/policy?applicationId=anything&environment=production"));
      expect(policy.status).toBe(503);

      const session = await sessionGET(new Request("http://localhost:3000/api/auth/session"));
      expect(session.status).toBe(200);
      expect(((await session.json()) as { authenticated: boolean }).authenticated).toBe(false);
    } finally {
      process.env.BLOB_READ_WRITE_TOKEN = previous;
    }
  });

  it("reports storage health as unreachable when the Blob SDK fails", async () => {
    const config = createTestConfig();
    const failingService = createService(config, {
      async put() {
        throw new Error("simulated network failure");
      },
      async get() {
        return null;
      },
      async list() {
        return { blobs: [], hasMore: false };
      },
      async delete() {},
    });
    const health = await failingService.health();
    expect(health.status).toBe("degraded");
    expect(health.storage).toBe("unavailable");
    const view = await failingService.storageHealth();
    expect(view.configured).toBe(true);
    expect(view.reachable).toBe(false);
    expect(view.error).toBeTruthy();
  });
});

