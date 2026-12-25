import type { AdminSessionView } from "../../types/contracts";
import type { ServerConfig } from "../env";
import { STORAGE_NAMESPACE } from "../env";
import { constantTimeEqual, randomToken, sha256Hex, verifyPassword } from "./crypto";
import { ApiError, ValidationError } from "./errors";
import type { AdminSessionRecord } from "./models";
import { csrfEqual, generateAdminSessionId, generateCsrfToken, requireRecord } from "./repositories";
import type { ProvisioningService } from "./service";

export const ADMIN_COOKIE_NAME = "ap_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;
const LOGIN_RATE_LIMIT = 10;
const LOGIN_RATE_WINDOW_SECONDS = 10 * 60;

export interface AdminContext {
  username: string;
  sessionId: string;
  csrfToken: string;
  expiresAt: string;
}

export function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || "local";
  return request.headers.get("x-real-ip") ?? "local";
}

function sessionCookie(value: string, maxAge: number, config: ServerConfig): string {
  const secure = process.env.NODE_ENV === "production" || config.serverURL.startsWith("https://");
  return `${ADMIN_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function buildSessionCookie(sessionId: string, config: ServerConfig): string {
  return sessionCookie(sessionId, ADMIN_SESSION_TTL_SECONDS, config);
}

export function buildClearSessionCookie(config: ServerConfig): string {
  return sessionCookie("", 0, config);
}

function publicConfigView(config: ServerConfig): AdminSessionView["config"] {
  return {
    serverUrl: config.serverURL,
    signingKeyId: config.signingKeyId,
    signingPublicKey: config.signingPublicKey,
    additionalPublicKeys: config.additionalPublicKeys,
    storageConfigured: Boolean(config.blobToken),
    storageNamespace: STORAGE_NAMESPACE,
  };
}

export function emptySessionView(config: ServerConfig | null): AdminSessionView {
  return {
    authenticated: false,
    username: null,
    csrfToken: null,
    expiresAt: null,
    config: config
      ? {
          serverUrl: config.serverURL,
          signingKeyId: null,
          signingPublicKey: null,
          additionalPublicKeys: [],
          storageConfigured: Boolean(config.blobToken),
          storageNamespace: STORAGE_NAMESPACE,
        }
      : {
          serverUrl: "",
          signingKeyId: null,
          signingPublicKey: null,
          additionalPublicKeys: [],
          storageConfigured: false,
          storageNamespace: STORAGE_NAMESPACE,
        },
  };
}

/** Reads the admin cookie and validates the server-side session and optional CSRF token. */
export async function requireAdmin(
  request: Request,
  service: ProvisioningService,
  options: { csrf?: boolean } = {}
): Promise<AdminContext> {
  const cookies = parseCookies(request.headers.get("cookie"));
  const sessionId = cookies[ADMIN_COOKIE_NAME];
  if (!sessionId) throw new ApiError(401, "unauthenticated", "Sign in is required.");
  const record = await service.adminSessions.get(sessionId);
  if (!record) throw new ApiError(401, "unauthenticated", "The administrator session is not valid.");
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    await service.adminSessions.delete(sessionId).catch(() => undefined);
    throw new ApiError(401, "session_expired", "The administrator session has expired. Sign in again.");
  }
  if (options.csrf !== false && !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
    const headerToken = request.headers.get("x-ap-csrf") ?? "";
    if (!headerToken || !csrfEqual(headerToken, record.csrfToken)) {
      throw new ApiError(403, "csrf_failed", "The request could not be verified. Refresh the page and try again.");
    }
  }
  return { username: record.username, sessionId, csrfToken: record.csrfToken, expiresAt: record.expiresAt };
}

/** Returns the admin context when a valid session exists, otherwise null. Does not enforce CSRF. */
export async function optionalAdmin(request: Request, service: ProvisioningService): Promise<AdminContext | null> {
  try {
    return await requireAdmin(request, service, { csrf: false });
  } catch {
    return null;
  }
}

export async function authenticatedSessionView(request: Request, service: ProvisioningService, config: ServerConfig): Promise<AdminSessionView> {
  const admin = await optionalAdmin(request, service);
  if (!admin) return emptySessionView(config);
  return {
    authenticated: true,
    username: admin.username,
    csrfToken: admin.csrfToken,
    expiresAt: admin.expiresAt,
    config: publicConfigView(config),
  };
}

/** Verifies credentials, applies persistent rate limiting, and opens a server-side admin session. */
export async function login(
  request: Request,
  service: ProvisioningService,
  config: ServerConfig,
  body: unknown
): Promise<{ admin: AdminContext; setCookie: string }> {
  const data = requireRecord(body, "Login");
  const username = typeof data.username === "string" ? data.username.trim() : "";
  const password = typeof data.password === "string" ? data.password : "";
  if (!username || !password || username.length > 200 || password.length > 1000) {
    throw new ValidationError("Username and password are required.");
  }
  const ip = clientAddress(request);
  const limitKey = `login:${ip}`;
  const existing = await service.rateLimits.peek(limitKey);
  if (existing && existing.count >= LOGIN_RATE_LIMIT) {
    const retry = Math.max(1, Math.ceil((existing.resetAt - Date.now()) / 1000));
    throw new ApiError(429, "rate_limited", `Too many sign-in attempts. Try again in ${retry} seconds.`);
  }

  const usernameOk = constantTimeEqual(sha256Hex(username), sha256Hex(config.adminUsername));
  const passwordOk = verifyPassword(password, config.adminPasswordHash);
  if (!(usernameOk && passwordOk)) {
    const attempt = await service.rateLimits.consume(limitKey, LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW_SECONDS);
    await service.audit.safeRecord({
      actor: `admin:${username.slice(0, 64) || "unknown"}`,
      action: "admin.login_failed",
      applicationId: null,
      environment: null,
      targetType: "admin",
      targetId: null,
      details: { ipHash: sha256Hex(ip).slice(0, 12) },
    });
    if (!attempt.allowed) {
      throw new ApiError(429, "rate_limited", `Too many sign-in attempts. Try again in ${attempt.retryAfterSeconds} seconds.`);
    }
    throw new ApiError(401, "invalid_credentials", "Invalid username or password.");
  }

  await service.rateLimits.reset(limitKey).catch(() => undefined);
  const now = new Date();
  const sessionId = generateAdminSessionId();
  const record: AdminSessionRecord = {
    schemaVersion: 1,
    id: sessionId,
    username: config.adminUsername,
    csrfToken: generateCsrfToken(),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ADMIN_SESSION_TTL_SECONDS * 1000).toISOString(),
  };
  await service.adminSessions.create(record);
  await service.audit.safeRecord({
    actor: `admin:${record.username}`,
    action: "admin.login",
    applicationId: null,
    environment: null,
    targetType: "admin",
    targetId: null,
    details: {},
  });
  return {
    admin: { username: record.username, sessionId, csrfToken: record.csrfToken, expiresAt: record.expiresAt },
    setCookie: buildSessionCookie(sessionId, config),
  };
}

export async function logout(request: Request, service: ProvisioningService, admin: AdminContext): Promise<void> {
  await service.adminSessions.delete(admin.sessionId);
  await service.audit.safeRecord({
    actor: `admin:${admin.username}`,
    action: "admin.logout",
    applicationId: null,
    environment: null,
    targetType: "admin",
    targetId: null,
    details: {},
  });
}

export { randomToken };
