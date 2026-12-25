import type { AdminSessionView } from "../../types/contracts";
import type { ServerConfig } from "../env";
import { STORAGE_NAMESPACE } from "../env";
import { AdministratorRepository } from "./admin-trust";
import type { AdminRole } from "./advanced-models";
import { randomToken, sha256Hex, verifyPassword } from "./crypto";
import { ApiError, ValidationError } from "./errors";
import type { AdminSessionRecord } from "./models";
import { csrfEqual, generateAdminSessionId, generateCsrfToken, requireRecord } from "./repositories";
import type { ProvisioningService } from "./service";

export const ADMIN_COOKIE_NAME = "ap_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;
export const ADMIN_SESSION_IDLE_TTL_SECONDS = 2 * 60 * 60;
const LOGIN_RATE_LIMIT = 10;
const LOGIN_RATE_WINDOW_SECONDS = 10 * 60;

export interface AdminContext {
  username: string;
  sessionId: string;
  csrfToken: string;
  expiresAt: string;
  role: AdminRole;
  mfaVerified: boolean;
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
    role: undefined,
    mfaEnabled: false,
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

/** Reads the admin cookie and validates the server-side session, idle timeout, role and CSRF token. */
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
  const now = Date.now();
  if (new Date(record.expiresAt).getTime() <= now) {
    await service.adminSessions.delete(sessionId).catch(() => undefined);
    throw new ApiError(401, "session_expired", "The administrator session has expired. Sign in again.");
  }
  const lastActivity = new Date(record.lastSeenAt ?? record.createdAt).getTime();
  if (Number.isFinite(lastActivity) && now - lastActivity > ADMIN_SESSION_IDLE_TTL_SECONDS * 1000) {
    await service.adminSessions.delete(sessionId).catch(() => undefined);
    throw new ApiError(401, "session_expired", "The administrator session expired after inactivity. Sign in again.");
  }
  const admins = new AdministratorRepository(service.storage, service.config);
  const stored = await admins.getStored(record.username);
  if (!stored && record.username !== service.config.adminUsername) {
    throw new ApiError(401, "unauthenticated", "The administrator account no longer exists.");
  }
  const role: AdminRole = stored ? stored.role : await admins.roleFor(record.username);
  if (options.csrf !== false && !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
    const headerToken = request.headers.get("x-ap-csrf") ?? "";
    if (!headerToken || !csrfEqual(headerToken, record.csrfToken)) {
      throw new ApiError(403, "csrf_failed", "The request could not be verified. Refresh the page and try again.");
    }
  }
  // Refresh the idle timestamp at most once every five minutes to avoid a write per request.
  if (!record.lastSeenAt || now - new Date(record.lastSeenAt).getTime() > 5 * 60 * 1000) {
    await service.storage
      .updateJson<AdminSessionRecord>(`system/admin-sessions/${sha256Hex(sessionId)}.json`, (current) => (current ? { ...current, lastSeenAt: new Date(now).toISOString() } : null))
      .catch(() => undefined);
  }
  return {
    username: record.username,
    sessionId,
    csrfToken: record.csrfToken,
    expiresAt: record.expiresAt,
    role,
    mfaVerified: record.mfaVerified ?? false,
  };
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
  const admins = new AdministratorRepository(service.storage, config);
  const stored = await admins.getStored(admin.username);
  const info = await admins.effective(admin.username);
  void stored;
  return {
    authenticated: true,
    username: admin.username,
    role: admin.role,
    mfaEnabled: info.totpEnabled,
    csrfToken: admin.csrfToken,
    expiresAt: admin.expiresAt,
    config: publicConfigView(config),
  };
}

/** Verifies credentials, optional TOTP, persistent rate limiting, and opens a server-side admin session. */
export async function login(
  request: Request,
  service: ProvisioningService,
  config: ServerConfig,
  body: unknown
): Promise<{ admin: AdminContext; setCookie: string }> {
  const data = requireRecord(body, "Login");
  const username = typeof data.username === "string" ? data.username.trim() : "";
  const password = typeof data.password === "string" ? data.password : "";
  const totp = typeof data.totp === "string" ? data.totp.trim() : "";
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

  const admins = new AdministratorRepository(service.storage, config);
  const loginInfo = await admins.seekLogin(username);
  const usernameOk = loginInfo.exists;
  const passwordOk = usernameOk && verifyPassword(password, loginInfo.passwordHash);
  const failLogin = async (code: string, message: string): Promise<never> => {
    const attempt = await service.rateLimits.consume(limitKey, LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW_SECONDS);
    await service.audit.safeRecord({
      actor: `admin:${username.slice(0, 64) || "unknown"}`,
      action: "admin.login_failed",
      applicationId: null,
      environment: null,
      targetType: "admin",
      targetId: null,
      details: { ipHash: sha256Hex(ip).slice(0, 12), reason: code },
    });
    await service.security.record({
      type: "admin_authentication_failure",
      severity: "medium",
      actor: `admin:${username.slice(0, 64) || "unknown"}`,
      message: `Administrator sign-in failed (${code}).`,
      ip,
    });
    if (!attempt.allowed) {
      throw new ApiError(429, "rate_limited", `Too many sign-in attempts. Try again in ${attempt.retryAfterSeconds} seconds.`);
    }
    throw new ApiError(401, code, message);
  };
  if (!(usernameOk && passwordOk)) {
    await failLogin("invalid_credentials", "Invalid username or password.");
  }
  const role = await admins.roleFor(username);
  if (loginInfo.totpEnabled) {
    if (!totp) {
      // Not a failed credential attempt: the password was correct. Ask for the second factor.
      throw new ApiError(401, "mfa_required", "Enter the 6-digit code from your authenticator app.");
    }
    const valid = await admins.verifySecondFactor(username, totp);
    if (!valid) await failLogin("invalid_mfa_code", "The authenticator code is not valid.");
  } else {
    const securityPolicy = await service.security.policy().catch(() => null);
    if (securityPolicy?.requireAdminMFA && (role === "owner" || role === "admin")) {
      throw new ApiError(403, "mfa_enrollment_required", "Multifactor authentication is required by security policy. Sign in without MFA is blocked until TOTP is enrolled for this account.");
    }
  }

  await service.rateLimits.reset(limitKey).catch(() => undefined);
  const now = new Date();
  const sessionId = generateAdminSessionId();
  const record: AdminSessionRecord = {
    schemaVersion: 1,
    id: sessionId,
    username,
    csrfToken: generateCsrfToken(),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ADMIN_SESSION_TTL_SECONDS * 1000).toISOString(),
    role,
    mfaVerified: loginInfo.totpEnabled,
    lastSeenAt: now.toISOString(),
  };
  await service.adminSessions.create(record);
  await service.audit.safeRecord({
    actor: `admin:${record.username}`,
    action: "admin.login",
    applicationId: null,
    environment: null,
    targetType: "admin",
    targetId: null,
    details: { role, mfa: loginInfo.totpEnabled },
  });
  return {
    admin: { username: record.username, sessionId, csrfToken: record.csrfToken, expiresAt: record.expiresAt, role, mfaVerified: loginInfo.totpEnabled },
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
