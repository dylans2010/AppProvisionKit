import crypto from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_ADMIN_PASSWORD, TEST_ADMIN_USERNAME, createTestConfig } from "../helpers/harness";
import { totpCode } from "../../lib/server/admin-trust";
import { buildVerificationKeys } from "../../lib/server/signing";
import { verifyJws } from "../../lib/server/crypto";

const blobState = vi.hoisted(() => ({
  objects: new Map<string, { data: string; etag: string }>(),
  counter: 0,
}));

vi.mock("@vercel/blob", () => {
  class BlobPreconditionFailedError extends Error {}
  const put = async (pathname: string, body: unknown, options: { ifMatch?: string; allowOverwrite?: boolean } = {}) => {
    const existing = blobState.objects.get(pathname);
    if (options.ifMatch) {
      if (!existing || existing.etag !== options.ifMatch) throw Object.assign(new Error("Precondition failed"), { statusCode: 412 });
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
    return { statusCode: 200, stream: new Response(existing.data).body, blob: { pathname, etag: existing.etag, size: existing.data.length, uploadedAt: new Date() } };
  };
  const list = async (options: { prefix?: string; cursor?: string; limit?: number }) => {
    const prefix = options.prefix ?? "";
    const names = Array.from(blobState.objects.keys()).filter((name) => name.startsWith(prefix)).sort();
    const offset = options.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0;
    const limit = options.limit ?? 1000;
    const page = names.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const hasMore = nextOffset < names.length;
    return {
      blobs: page.map((pathname) => ({ pathname, etag: blobState.objects.get(pathname)?.etag ?? "", size: blobState.objects.get(pathname)?.data.length ?? 0, uploadedAt: new Date() })),
      cursor: hasMore ? String(nextOffset) : undefined,
      hasMore,
    };
  };
  const del = async (pathname: string) => {
    blobState.objects.delete(pathname);
  };
  return { put, get, list, del, BlobPreconditionFailedError };
});

import { GET as appAdminGET, POST as appAdminPOST, PUT as appAdminPUT } from "../../app/api/v1/admin/apps/[id]/[...path]/route";
import { GET as sysAdminGET, POST as sysAdminPOST, PUT as sysAdminPUT, DELETE as sysAdminDELETE } from "../../app/api/v1/admin/system/[...path]/route";
import { POST as loginPOST } from "../../app/api/auth/login/route";
import { POST as applicationsPOST } from "../../app/api/v1/admin/applications/route";
import { POST as registerPOST } from "../../app/api/v1/devices/register/route";
import { GET as snapshotGET } from "../../app/api/v1/snapshot/route";
import { GET as featuresGET } from "../../app/api/v1/features/route";
import { GET as configurationGET } from "../../app/api/v1/configuration/route";
import { GET as updatesGET } from "../../app/api/v1/updates/route";
import { GET as announcementsGET } from "../../app/api/v1/announcements/route";
import { POST as accessRequestsPOST } from "../../app/api/v1/access-requests/route";
import { GET as accessRequestGET, DELETE as accessRequestDELETE } from "../../app/api/v1/access-requests/[id]/route";
import { POST as claimPOST } from "../../app/api/v1/access-requests/[id]/claim/route";
import { POST as challengePOST } from "../../app/api/v1/devices/challenge/route";
import { POST as verifyPOST } from "../../app/api/v1/devices/verify/route";
import { GET as oauthCallbackGET } from "../../app/api/v1/admin/vercel/callback/route";

interface Creds {
  cookie: string;
  csrf: string;
}

let config: ReturnType<typeof createTestConfig>;
let appId = "";
let owner: Creds;

function jsonRequest(url: string, method: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost:3000${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function headersFor(creds: Creds, method = "GET"): Record<string, string> {
  const headers: Record<string, string> = { cookie: creds.cookie };
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers["x-ap-csrf"] = creds.csrf;
  return headers;
}

async function signIn(username: string, password: string, totp?: string, ip = "198.51.100.20"): Promise<{ status: number; creds?: Creds; body: Record<string, unknown> }> {
  const response = await loginPOST(jsonRequest("/api/auth/login", "POST", { username, password, totp }, { "x-forwarded-for": ip }));
  const body = (await response.json()) as Record<string, unknown>;
  if (response.status !== 200) return { status: response.status, body };
  const setCookie = response.headers.get("set-cookie") ?? "";
  return { status: 200, body, creds: { cookie: setCookie.split(";")[0], csrf: String(body.csrfToken) } };
}

const appCtx = (path: string[]) => ({ params: Promise.resolve({ id: appId, path }) });
const sysCtx = (path: string[]) => ({ params: Promise.resolve({ path }) });

beforeAll(async () => {
  config = createTestConfig();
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
  const login = await signIn(TEST_ADMIN_USERNAME, TEST_ADMIN_PASSWORD, undefined, "198.51.100.10");
  expect(login.status).toBe(200);
  owner = login.creds!;
  const created = await applicationsPOST(jsonRequest("/api/v1/admin/applications", "POST", { name: "Route App", bundleIdentifier: "com.example.routes", environments: ["production", "development"] }, headersFor(owner, "POST")));
  expect(created.status).toBe(201);
  appId = ((await created.json()) as { application: { id: string } }).application.id;
});

describe("administrative API routes", () => {
  it("requires authentication, CSRF and enforces role permissions per endpoint", async () => {
    const unauthenticated = await appAdminGET(jsonRequest(`/api/v1/admin/apps/${appId}/profiles`, "GET"), appCtx(["profiles"]));
    expect(unauthenticated.status).toBe(401);
    const noCsrf = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/profiles`, "POST", { name: "No CSRF" }, { cookie: owner.cookie }), appCtx(["profiles"]));
    expect(noCsrf.status).toBe(403);
    expect(((await noCsrf.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");

    const createViewer = await sysAdminPOST(
      jsonRequest("/api/v1/admin/system/administrators", "POST", { username: "viewer.one", password: "viewer-password-12345", role: "viewer" }, headersFor(owner, "POST")),
      sysCtx(["administrators"])
    );
    expect(createViewer.status).toBe(201);
    const viewerLogin = await signIn("viewer.one", "viewer-password-12345", undefined, "198.51.100.11");
    expect(viewerLogin.status).toBe(200);
    const viewer = viewerLogin.creds!;
    const viewerRead = await appAdminGET(jsonRequest(`/api/v1/admin/apps/${appId}/profiles`, "GET", undefined, headersFor(viewer)), appCtx(["profiles"]));
    expect(viewerRead.status).toBe(200);
    const viewerWrite = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/profiles`, "POST", { name: "Denied" }, headersFor(viewer, "POST")), appCtx(["profiles"]));
    expect(viewerWrite.status).toBe(403);
    expect(((await viewerWrite.json()) as { error: { code: string } }).error.code).toBe("permission_denied");
    const viewerAdmin = await sysAdminPOST(jsonRequest("/api/v1/admin/system/setup/verify-storage", "POST", {}, headersFor(viewer, "POST")), sysCtx(["setup", "verify-storage"]));
    expect(viewerAdmin.status).toBe(403);
    const viewerSelf = await sysAdminPOST(jsonRequest("/api/v1/admin/system/administrators/me/password", "POST", { currentPassword: "wrong-password", newPassword: "another-viewer-password-1" }, headersFor(viewer, "POST")), sysCtx(["administrators", "me", "password"]));
    expect(viewerSelf.status).toBe(403);
  });

  it("handles TOTP enrollment and login challenge", async () => {
    const login = await signIn("viewer.one", "viewer-password-12345", undefined, "198.51.100.12");
    const viewer = login.creds!;
    const begin = await sysAdminPOST(jsonRequest("/api/v1/admin/system/administrators/me/mfa/begin", "POST", { password: "viewer-password-12345" }, headersFor(viewer, "POST")), sysCtx(["administrators", "me", "mfa", "begin"]));
    expect(begin.status).toBe(200);
    const { secret } = (await begin.json()) as { secret: string; otpauthUri: string };
    const code = totpCode(secret, Math.floor(Date.now() / 1000));
    const confirm = await sysAdminPOST(jsonRequest("/api/v1/admin/system/administrators/me/mfa/confirm", "POST", { code }, headersFor(viewer, "POST")), sysCtx(["administrators", "me", "mfa", "confirm"]));
    expect(confirm.status).toBe(200);
    expect(((await confirm.json()) as { administrator: { mfaEnabled: boolean } }).administrator.mfaEnabled).toBe(true);

    const withoutCode = await signIn("viewer.one", "viewer-password-12345", undefined, "198.51.100.13");
    expect(withoutCode.status).toBe(401);
    expect(withoutCode.body.error).toMatchObject({ code: "mfa_required" });
    const wrongCode = await signIn("viewer.one", "viewer-password-12345", "000000", "198.51.100.14");
    expect(wrongCode.status).toBe(401);
    const withCode = await signIn("viewer.one", "viewer-password-12345", totpCode(secret, Math.floor(Date.now() / 1000)), "198.51.100.15");
    expect(withCode.status).toBe(200);
    expect(withCode.body).toMatchObject({ authenticated: true, role: "viewer", mfaRequired: false });
  });

  it("manages profiles, capabilities and feature flags through app routes", async () => {
    const cap = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/capabilities`, "POST", { key: "cloud.sync", name: "Cloud Sync" }, headersFor(owner, "POST")), appCtx(["capabilities"]));
    expect(cap.status).toBe(201);
    const profile = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/profiles`, "POST", { name: "Public Beta", precedence: 20, capabilityGrants: ["cloud.sync"] }, headersFor(owner, "POST")), appCtx(["profiles"]));
    expect(profile.status).toBe(201);
    const flag = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/feature-flags?environment=production`, "POST", { key: "new.search.engine", type: "boolean", defaultValue: true }, headersFor(owner, "POST")), appCtx(["feature-flags"]));
    expect(flag.status).toBe(201);
    const list = await appAdminGET(jsonRequest(`/api/v1/admin/apps/${appId}/feature-flags?environment=production`, "GET", undefined, headersFor(owner)), appCtx(["feature-flags"]));
    expect(((await list.json()) as { flags: { key: string }[] }).flags.map((item) => item.key)).toContain("new.search.engine");
    const missingEnv = await appAdminGET(jsonRequest(`/api/v1/admin/apps/${appId}/feature-flags`, "GET", undefined, headersFor(owner)), appCtx(["feature-flags"]));
    expect(missingEnv.status).toBe(400);
    const unknown = await appAdminGET(jsonRequest(`/api/v1/admin/apps/${appId}/unknown`, "GET", undefined, headersFor(owner)), appCtx(["unknown"]));
    expect(unknown.status).toBe(404);
    const secretDraft = await appAdminPUT(jsonRequest(`/api/v1/admin/apps/${appId}/configuration/draft?environment=production`, "PUT", { values: { "service.password": "raw" }, schema: [] }, headersFor(owner, "PUT")), appCtx(["configuration", "draft"]));
    expect(secretDraft.status).toBe(400);
    const draft = await appAdminPUT(jsonRequest(`/api/v1/admin/apps/${appId}/configuration/draft?environment=production`, "PUT", { values: { "refresh.interval": 60 }, schema: [{ key: "refresh.interval", type: "integer", required: true }] }, headersFor(owner, "PUT")), appCtx(["configuration", "draft"]));
    expect(draft.status).toBe(200);
    const publish = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/configuration/publish?environment=production`, "POST", { note: "first" }, headersFor(owner, "POST")), appCtx(["configuration", "publish"]));
    expect(publish.status).toBe(201);
  });

  it("exposes public snapshot and section endpoints with signatures", async () => {
    const query = `applicationId=${appId}&environment=production&installationId=install-public-0001&platform=ios&appVersion=1.0.0&buildNumber=1`;
    const snapshotResponse = await snapshotGET(new Request(`http://localhost:3000/api/v1/snapshot?${query}`));
    expect(snapshotResponse.status).toBe(200);
    const body = (await snapshotResponse.json()) as { snapshotToken: string; snapshot: { typ: string; public: Record<string, unknown>; authorized: unknown } };
    expect(body.snapshot.typ).toBe("ap-snapshot");
    expect(body.snapshot.authorized).toBeNull();
    const verified = verifyJws(body.snapshotToken, buildVerificationKeys(config));
    expect(verified.payload.typ).toBe("ap-snapshot");
    expect(verified.payload.applicationID).toBe(appId);

    const features = await featuresGET(new Request(`http://localhost:3000/api/v1/features?${query}`));
    expect(features.status).toBe(200);
    const featuresBody = (await features.json()) as { features: Record<string, { value: unknown }>; snapshotToken: string };
    expect(featuresBody.features["new.search.engine"]?.value).toBe(true);
    expect(featuresBody.snapshotToken).toBeTruthy();
    const configuration = await configurationGET(new Request(`http://localhost:3000/api/v1/configuration?${query}`));
    const configBody = (await configuration.json()) as { configuration: { revision: number; values: Record<string, unknown> } };
    expect(configBody.configuration.revision).toBe(1);
    expect(configBody.configuration.values["refresh.interval"]).toBe(60);
    const updates = await updatesGET(new Request(`http://localhost:3000/api/v1/updates?${query}`));
    expect(updates.status).toBe(200);
    const announcements = await announcementsGET(new Request(`http://localhost:3000/api/v1/announcements?${query}`));
    expect(announcements.status).toBe(200);
    expect(((await announcements.json()) as { announcements: unknown[] }).announcements).toEqual([]);
    const missingApp = await snapshotGET(new Request(`http://localhost:3000/api/v1/snapshot?applicationId=ap_missing&environment=production&installationId=install-public-0001`));
    expect(missingApp.status).toBe(404);
  });

  it("completes the public access request flow and protects tokens", async () => {
    const configure = await appAdminPUT(jsonRequest(`/api/v1/admin/apps/${appId}/access-requests/config?environment=production`, "PUT", { enabled: true, collectReason: true }, headersFor(owner, "PUT")), appCtx(["access-requests", "config"]));
    expect(configure.status).toBe(200);
    const context = { applicationId: appId, environment: "production", bundleIdentifier: "com.example.routes", appVersion: "1.0.0", buildNumber: "1", sdkVersion: "2.0.0", installationId: "install-request-route1" };
    const submitted = await accessRequestsPOST(jsonRequest("/api/v1/access-requests", "POST", { context, reason: "Please approve" }));
    expect(submitted.status).toBe(201);
    const { requestId, requestToken } = (await submitted.json()) as { requestId: string; requestToken: string; status: string };
    expect(requestToken.length).toBeGreaterThan(20);

    const noToken = await accessRequestGET(jsonRequest(`/api/v1/access-requests/${requestId}`, "GET"), { params: Promise.resolve({ id: requestId }) });
    expect(noToken.status).toBe(400);
    const contextQuery = new URLSearchParams(Object.entries(context).map(([key, value]) => [key, String(value)])).toString();
    const statusResponse = await accessRequestGET(jsonRequest(`/api/v1/access-requests/${requestId}?${contextQuery}`, "GET", undefined, { "x-ap-request-token": requestToken }), { params: Promise.resolve({ id: requestId }) });
    expect(statusResponse.status).toBe(200);
    expect(((await statusResponse.json()) as { status: string }).status).toBe("pending");
    const earlyClaim = await claimPOST(jsonRequest(`/api/v1/access-requests/${requestId}/claim`, "POST", { context }, { "x-ap-request-token": requestToken }), { params: Promise.resolve({ id: requestId }) });
    expect([400, 409]).toContain(earlyClaim.status);

    const approve = await appAdminPOST(jsonRequest(`/api/v1/admin/apps/${appId}/access-requests/${requestId}/decide?environment=production`, "POST", { action: "approve", confirm: true }, headersFor(owner, "POST")), appCtx(["access-requests", requestId, "decide"]));
    expect(approve.status).toBe(200);
    const claim = await claimPOST(jsonRequest(`/api/v1/access-requests/${requestId}/claim`, "POST", { context }, { "x-ap-request-token": requestToken }), { params: Promise.resolve({ id: requestId }) });
    expect(claim.status).toBe(200);
    const claimed = (await claim.json()) as { authorizationToken: string; status: string };
    expect(claimed.status).toBe("authorized");

    const snapshotResponse = await snapshotGET(new Request(`http://localhost:3000/api/v1/snapshot?applicationId=${appId}&environment=production&installationId=install-request-route1`, { headers: { authorization: `Bearer ${claimed.authorizationToken}` } }));
    const snapshot = (await snapshotResponse.json()) as { snapshot: { authorized: { authorization: { installationID: string } } | null } };
    expect(snapshot.snapshot.authorized?.authorization.installationID).toBe("install-request-route1");

    const cancelQuery = new URLSearchParams(Object.entries(context).map(([key, value]) => [key, String(value)])).toString();
    const cancelApproved = await accessRequestDELETE(jsonRequest(`/api/v1/access-requests/${requestId}?${cancelQuery}`, "DELETE", undefined, { "x-ap-request-token": requestToken }), { params: Promise.resolve({ id: requestId }) });
    expect([400, 409]).toContain(cancelApproved.status);
  });

  it("verifies device challenges through public device routes", async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicKeyBase64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
    const context = { applicationId: appId, environment: "production", bundleIdentifier: "com.example.routes", appVersion: "1.0.0", buildNumber: "1", sdkVersion: "2.0.0", installationId: "install-device-route1" };
    const registered = await registerPOST(jsonRequest("/api/v1/devices/register", "POST", { context, platform: "ios", osVersion: "18.0", publicKey: publicKeyBase64 }));
    expect(registered.status).toBe(200);
    const challengeResponse = await challengePOST(jsonRequest("/api/v1/devices/challenge", "POST", { context, purpose: "session_binding" }));
    expect(challengeResponse.status).toBe(201);
    const challenge = (await challengeResponse.json()) as { challengeId: string; signingInputTemplate: string };
    const signature = crypto.sign("sha256", Buffer.from(challenge.signingInputTemplate, "utf8"), privateKey).toString("base64");
    const verified = await verifyPOST(jsonRequest("/api/v1/devices/verify", "POST", { context, challengeId: challenge.challengeId, signature }));
    expect(verified.status).toBe(200);
    const verifiedBody = (await verified.json()) as { verified: boolean; proofToken: string; trustState: string };
    expect(verifiedBody.verified).toBe(true);
    expect(verifiedBody.trustState).toBe("pos_verified");
    expect(verifiedBody.proofToken.split(".")).toHaveLength(3);
    const replay = await verifyPOST(jsonRequest("/api/v1/devices/verify", "POST", { context, challengeId: challenge.challengeId, signature }));
    expect(replay.status).toBe(409);
  });

  it("serves system setup, security, webhooks and storage endpoints", async () => {
    const onboarding = await sysAdminGET(jsonRequest("/api/v1/admin/system/setup/onboarding", "GET", undefined, headersFor(owner)), sysCtx(["setup", "onboarding"]));
    expect(onboarding.status).toBe(200);
    const onboardingBody = (await onboarding.json()) as { steps: { id: string; done: boolean }[]; apManagerSnippet: string };
    expect(onboardingBody.steps.find((step) => step.id === "first-application")?.done).toBe(true);
    expect(onboardingBody.apManagerSnippet).toContain(appId);
    expect(onboardingBody.apManagerSnippet).toContain("allowsInsecureHTTP: true");
    const snippet = await sysAdminGET(jsonRequest(`/api/v1/admin/system/setup/snippet?applicationId=${appId}&environment=production`, "GET", undefined, headersFor(owner)), sysCtx(["setup", "snippet"]));
    expect(snippet.status).toBe(200);

    const summary = await sysAdminGET(jsonRequest("/api/v1/admin/system/storage/summary", "GET", undefined, headersFor(owner)), sysCtx(["storage", "summary"]));
    expect(summary.status).toBe(200);
    const migrations = await sysAdminPOST(jsonRequest("/api/v1/admin/system/setup/migrations", "POST", {}, headersFor(owner, "POST")), sysCtx(["setup", "migrations"]));
    expect(migrations.status).toBe(200);
    const migrationsBody = (await migrations.json()) as { alreadyApplied: boolean; invalid: string[] };
    expect(migrationsBody.invalid).toEqual([]);

    const policyGet = await sysAdminGET(jsonRequest("/api/v1/admin/system/security/policy", "GET", undefined, headersFor(owner)), sysCtx(["security", "policy"]));
    expect(policyGet.status).toBe(200);
    const policyPut = await sysAdminPUT(jsonRequest("/api/v1/admin/system/security/policy", "PUT", { requireAdminMFA: false, sensitiveOperationConfirmation: true }, headersFor(owner, "PUT")), sysCtx(["security", "policy"]));
    expect(policyPut.status).toBe(200);
    expect(((await policyPut.json()) as { policy: { sensitiveOperationConfirmation: boolean } }).policy.sensitiveOperationConfirmation).toBe(true);
    const keys = await sysAdminGET(jsonRequest("/api/v1/admin/system/security/keys", "GET", undefined, headersFor(owner)), sysCtx(["security", "keys"]));
    expect(keys.status).toBe(200);
    const keysBody = (await keys.json()) as { activeKeyId: string; keys: { fingerprint: string }[] };
    expect(keysBody.activeKeyId).toBe(config.signingKeyId);
    expect(JSON.stringify(keysBody)).not.toContain(config.signingPrivateKey);
    const integrity = await sysAdminGET(jsonRequest("/api/v1/admin/system/security/integrity", "GET", undefined, headersFor(owner)), sysCtx(["security", "integrity"]));
    expect(integrity.status).toBe(200);

    const unsafeWebhook = await sysAdminPOST(jsonRequest("/api/v1/admin/system/webhooks", "POST", { name: "Local", url: "https://localhost/hook", events: ["code.created"] }, headersFor(owner, "POST")), sysCtx(["webhooks"]));
    expect(unsafeWebhook.status).toBe(400);
    const badEvent = await sysAdminPOST(jsonRequest("/api/v1/admin/system/webhooks", "POST", { name: "Bad", url: "https://example.com/hook", events: ["not.an.event"] }, headersFor(owner, "POST")), sysCtx(["webhooks"]));
    expect(badEvent.status).toBe(400);
    const events = await sysAdminGET(jsonRequest("/api/v1/admin/system/webhooks/events?limit=5", "GET", undefined, headersFor(owner)), sysCtx(["webhooks", "events"]));
    expect(events.status).toBe(200);
    const processed = await sysAdminPOST(jsonRequest("/api/v1/admin/system/webhooks/process", "POST", {}, headersFor(owner, "POST")), sysCtx(["webhooks", "process"]));
    expect(processed.status).toBe(200);

    const vercel = await sysAdminGET(jsonRequest("/api/v1/admin/system/vercel", "GET", undefined, headersFor(owner)), sysCtx(["vercel"]));
    expect(vercel.status).toBe(200);
    expect(((await vercel.json()) as { connection: { connected: boolean; oauthAvailable: boolean } }).connection.connected).toBe(false);
    const oauthStart = await sysAdminPOST(jsonRequest("/api/v1/admin/system/vercel/oauth/start", "POST", {}, headersFor(owner, "POST")), sysCtx(["vercel", "oauth", "start"]));
    expect(oauthStart.status).toBe(409);
    const callback = await oauthCallbackGET(new Request("http://localhost:3000/api/v1/admin/vercel/callback?code=x&state=y"));
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toContain("/login");

    const sessions = await sysAdminGET(jsonRequest("/api/v1/admin/system/admin-sessions", "GET", undefined, headersFor(owner)), sysCtx(["admin-sessions"]));
    expect(sessions.status).toBe(200);
    const sessionList = (await sessions.json()) as { sessions: { key: string; username: string; current: boolean }[] };
    expect(sessionList.sessions.some((item) => item.username === TEST_ADMIN_USERNAME && item.current)).toBe(true);
    expect(JSON.stringify(sessionList)).not.toContain(owner.cookie.split("=")[1]);
    const other = sessionList.sessions.find((item) => !item.current);
    if (other) {
      const revoked = await sysAdminPOST(jsonRequest("/api/v1/admin/system/admin-sessions", "POST", { key: other.key }, headersFor(owner, "POST")), sysCtx(["admin-sessions"]));
      expect(revoked.status).toBe(200);
    }
    const scheduler = await sysAdminPOST(jsonRequest("/api/v1/admin/system/scheduler/run", "POST", { applicationId: appId, environment: "production" }, headersFor(owner, "POST")), sysCtx(["scheduler", "run"]));
    expect(scheduler.status).toBe(200);
    const removeViewer = await sysAdminDELETE(jsonRequest("/api/v1/admin/system/administrators/viewer.one", "DELETE", undefined, headersFor(owner, "DELETE")), sysCtx(["administrators", "viewer.one"]));
    const removeBody = await removeViewer.json();
    expect(removeViewer.status, JSON.stringify(removeBody)).toBe(200);
  });
});
