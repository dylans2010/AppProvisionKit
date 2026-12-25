import crypto from "node:crypto";
import type { APEnvironment,
  AuditView,
  CodeView,
  DeviceView,
  OverviewStats,
  Paged,
  PolicyView,
  SessionView,
  StorageHealthView,
} from "../../types/contracts";
import type { ServerConfig } from "../env";
import { STORAGE_NAMESPACE } from "../env";
import { ApiError, ConflictError, NotFoundError, StorageFailureError, ValidationError } from "./errors";
import type { ApplicationRecord, CodeRecord, PolicyRecord, SessionRecord } from "./models";
import {
  AccessCodeRepository,
  AdminSessionRepository,
  ApplicationRepository,
  AuditRepository,
  DeviceRepository,
  PolicyRepository,
  RateLimitRepository,
  SessionRepository,
  effectiveCodeStatus,
  parseCodeCreateOptions,
  requireRecord,
  toCodeView,
  toDeviceView,
  toSessionView,
} from "./repositories";
import { signAuthorizationToken, signPolicyToken, verifyAuthorizationToken } from "./signing";
import { BlobStorageManager, StorageHealthManager, paginate } from "./storage";
import { randomId } from "./crypto";
import {
  checkCodeDependencies,
  ensureCodeGroupMemberships,
  findActiveSession,
  isMaintenanceActiveFor,
  loadEmergencyPolicy,
  loadMaintenancePolicies,
  mergeEntitlements,
  type SessionEntitlements,
} from "./entitlements";
import { SecurityCenter } from "./security-center";
import { WebhookManager } from "./webhooks";

export interface PublicContext {
  applicationId: string;
  environment: APEnvironment;
  bundleIdentifier: string;
  appVersion: string;
  buildNumber: string;
  sdkVersion: string;
  installationId: string;
  accountId: string | null;
  requestId: string | null;
}

function isEnv(value: unknown): value is APEnvironment {
  return value === "development" || value === "beta" || value === "production";
}

function str(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== "string") throw new ValidationError(`${label} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw new ValidationError(`${label} is required.`);
  if (trimmed.length > max) throw new ValidationError(`${label} must be at most ${max} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new ValidationError(`${label} contains control characters.`);
  return trimmed;
}

function installationIdOf(value: unknown): string {
  const id = str(value, "installationId", 8, 100);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ValidationError("installationId is not valid.");
  return id;
}

export function parsePublicContext(raw: Record<string, unknown>): PublicContext {
  const applicationId = str(raw.applicationId, "applicationId", 1, 128);
  if (!/^[A-Za-z0-9_.-]+$/.test(applicationId)) throw new ValidationError("applicationId is not valid.");
  if (!isEnv(raw.environment)) throw new ValidationError("environment must be development, beta, or production.");
  const accountId = raw.accountId === undefined || raw.accountId === null || raw.accountId === "" ? null : str(raw.accountId, "accountId", 1, 128);
  const requestId = raw.requestId === undefined || raw.requestId === null || raw.requestId === "" ? null : str(raw.requestId, "requestId", 1, 128);
  return {
    applicationId,
    environment: raw.environment,
    bundleIdentifier: str(raw.bundleIdentifier, "bundleIdentifier", 1, 200),
    appVersion: str(raw.appVersion, "appVersion", 1, 64),
    buildNumber: str(raw.buildNumber, "buildNumber", 1, 64),
    sdkVersion: str(raw.sdkVersion, "sdkVersion", 1, 32),
    installationId: installationIdOf(raw.installationId),
    accountId,
    requestId,
  };
}

function policyForToken(policy: PolicyRecord, app: ApplicationRecord): PolicyRecord {
  return { ...policy, provisioningEnabled: policy.provisioningEnabled && app.provisioningEnabled };
}

function versionSatisfied(appVersion: string, buildNumber: string, minimumAppVersion: string | null, minimumBuildNumber: string | null): boolean {
  const compareVersion = (a: string, b: string): number => {
    const left = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const right = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const length = Math.max(left.length, right.length);
    for (let i = 0; i < length; i += 1) {
      const x = left[i] ?? 0;
      const y = right[i] ?? 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };
  if (minimumAppVersion && compareVersion(appVersion, minimumAppVersion) < 0) return false;
  if (minimumBuildNumber) {
    const left = Number.parseInt(buildNumber, 10);
    const right = Number.parseInt(minimumBuildNumber, 10);
    if (Number.isFinite(left) && Number.isFinite(right)) {
      if (left < right) return false;
    } else if (buildNumber.localeCompare(minimumBuildNumber) < 0) {
      return false;
    }
  }
  return true;
}

function parseClientAddress(request?: Request): string {
  if (!request) return "local";
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || "local";
  return request.headers.get("x-real-ip") ?? "local";
}

/** Exported client address helper shared with access request throttling. */
export function sourceLabel(request: Request): string {
  return parseClientAddress(request);
}

export class ProvisioningService {
  readonly storage: BlobStorageManager;
  readonly config: ServerConfig;
  readonly policies: PolicyRepository;
  readonly applications: ApplicationRepository;
  readonly codes: AccessCodeRepository;
  readonly devices: DeviceRepository;
  readonly sessions: SessionRepository;
  readonly audit: AuditRepository;
  readonly adminSessions: AdminSessionRepository;
  readonly rateLimits: RateLimitRepository;
  readonly healthManager: StorageHealthManager;
  readonly security: SecurityCenter;
  readonly events: WebhookManager;
  private readonly now: () => Date;

  constructor(storage: BlobStorageManager, config: ServerConfig, now: () => Date = () => new Date()) {
    this.storage = storage;
    this.config = config;
    this.now = now;
    this.policies = new PolicyRepository(storage);
    this.applications = new ApplicationRepository(storage, this.policies);
    this.codes = new AccessCodeRepository(storage, config.codeHashSecret);
    this.devices = new DeviceRepository(storage);
    this.sessions = new SessionRepository(storage);
    this.audit = new AuditRepository(storage);
    this.adminSessions = new AdminSessionRepository(storage);
    this.rateLimits = new RateLimitRepository(storage);
    this.healthManager = new StorageHealthManager(storage);
    this.security = new SecurityCenter(storage, now);
    this.events = new WebhookManager(storage, now);
  }

  /** Throws when maintenance policies or the emergency policy block access for this target. */
  private async assertNotSuspended(
    applicationId: string,
    environment: APEnvironment,
    options: { action: "redemption" | "access_request"; platform?: string | null; appVersion?: string; installationId: string; profileIds?: string[] }
  ): Promise<void> {
    const emergency = await loadEmergencyPolicy(this.storage, applicationId, environment);
    if (options.action === "redemption" && emergency?.suspendRedemptions) {
      throw new ApiError(423, "redemptions_suspended", "New code redemptions are temporarily suspended.");
    }
    if (options.action === "access_request" && emergency?.suspendAccessRequests) {
      throw new ApiError(423, "access_requests_suspended", "New access requests are temporarily suspended.");
    }
    const policies = await loadMaintenancePolicies(this.storage, applicationId, environment);
    if (policies.length === 0) return;
    const effective = isMaintenanceActiveFor(policies, {
      environment,
      platform: options.platform ?? null,
      appVersion: options.appVersion ?? "0.0.0",
      now: this.now(),
      profileIds: options.profileIds ?? [],
      installationId: options.installationId,
    });
    if (effective.active) {
      throw new ApiError(423, "maintenance", effective.message || "The application is in maintenance mode.");
    }
  }

  async requireEnvironment(applicationId: string, environment: APEnvironment): Promise<{ app: ApplicationRecord; policy: PolicyRecord }> {
    const app = await this.applications.get(applicationId);
    if (!app) throw new ApiError(404, "application_not_found", "The application is not registered.");
    if (app.archived) throw new ApiError(403, "application_archived", "The application is archived.");
    if (!app.environments.includes(environment)) {
      throw new ApiError(404, "environment_not_configured", "This environment is not configured for the application.");
    }
    const policy = await this.policies.get(applicationId, environment);
    if (!policy) throw new ApiError(404, "environment_not_configured", "No policy exists for this environment.");
    return { app, policy };
  }

  // MARK: - Public API

  async health(): Promise<{ status: string; version: string; time: string; storage: string }> {
    const storage = await this.healthManager.health();
    return {
      status: storage.configured && storage.reachable ? "ok" : "degraded",
      version: "1.0.0",
      time: this.now().toISOString(),
      storage: storage.configured && storage.reachable ? "ok" : "unavailable",
    };
  }

  async getPolicy(input: Record<string, unknown>): Promise<{ policyToken: string }> {
    const applicationId = str(input.applicationId, "applicationId", 1, 128);
    if (!isEnv(input.environment)) throw new ValidationError("environment must be development, beta, or production.");
    const { app, policy } = await this.requireEnvironment(applicationId, input.environment);
    // Optional context fields are validated when sent.
    if (input.installationId !== undefined && input.installationId !== null && input.installationId !== "") {
      installationIdOf(input.installationId);
    }
    return { policyToken: signPolicyToken(policyForToken(policy, app), this.config, this.now()) };
  }

  async registerDevice(body: Record<string, unknown>): Promise<{ deviceId: string; authorized: boolean; revoked: boolean; authorizedAt: string | null; lastVerifiedAt: string | null }> {
    const context = parsePublicContext(requireRecord(body.context, "context"));
    const platform = str(body.platform ?? "unknown", "platform", 1, 64);
    const osVersion = str(body.osVersion ?? "unknown", "osVersion", 1, 64);
    await this.requireEnvironment(context.applicationId, context.environment);
    const device = await this.devices.upsert(context.applicationId, context.environment, {
      installationId: context.installationId,
      platform,
      osVersion,
      appVersion: context.appVersion,
      buildNumber: context.buildNumber,
    });
    if (body.publicKey !== undefined && body.publicKey !== null) {
      const publicKey = str(body.publicKey, "publicKey", 40, 400);
      try {
        const key = crypto.createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
        if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
          throw new Error("Unsupported key type. Use an ES256 (P-256) public key in SPKI DER format, base64 encoded.");
        }
      } catch (error) {
        throw new ValidationError(error instanceof Error && error.message.startsWith("Unsupported") ? error.message : "publicKey must be a base64-encoded ES256 (P-256) SPKI DER public key.");
      }
      await this.devices.registerPublicKey(context.applicationId, context.environment, context.installationId, publicKey);
    }
    await this.events.emit(
      "device.registered",
      { installationId: context.installationId, platform, appVersion: context.appVersion },
      { applicationId: context.applicationId, environment: context.environment }
    );
    return {
      deviceId: device.id,
      authorized: device.authorized,
      revoked: device.revoked,
      authorizedAt: device.authorizedAt,
      lastVerifiedAt: device.lastSeenAt,
    };
  }

  async redeemCode(body: Record<string, unknown>, request?: Request): Promise<{
    authorizationToken: string;
    authorizationId: string;
    sessionId: string;
    expiresAt: string;
    policyToken: string;
    status: string;
  }> {
    const context = parsePublicContext(requireRecord(body.context, "context"));
    const rawCode = str(body.code, "code", 4, 256);
    const idempotencyKey = str(body.idempotencyKey, "idempotencyKey", 8, 128);
    const ip = parseClientAddress(request);

    const ipLimit = await this.rateLimits.consume(`redeem:ip:${ip}`, 30, 300);
    if (!ipLimit.allowed) {
      throw new ApiError(429, "rate_limited", `Too many attempts. Try again in ${ipLimit.retryAfterSeconds} seconds.`);
    }
    const installationLimit = await this.rateLimits.consume(`redeem:installation:${context.installationId}`, 20, 600);
    if (!installationLimit.allowed) {
      throw new ApiError(429, "rate_limited", `Too many attempts. Try again in ${installationLimit.retryAfterSeconds} seconds.`);
    }

    const { app, policy } = await this.requireEnvironment(context.applicationId, context.environment);
    const existingDevice = await this.devices.get(context.applicationId, context.environment, context.installationId);
    if (existingDevice?.revoked) {
      throw new ApiError(403, "device_revoked", "This installation has been revoked.");
    }
    const effectivePolicy = policyForToken(policy, app);
    if (!effectivePolicy.provisioningEnabled) {
      throw new ApiError(403, "provisioning_disabled", "Provisioning is disabled for this application.");
    }
    if (effectivePolicy.mode === "maintenance") {
      throw new ApiError(423, "maintenance", effectivePolicy.maintenanceMessage || "The application is in maintenance mode.");
    }
    if (effectivePolicy.mode === "emergency_lockdown") {
      throw new ApiError(423, "locked_down", effectivePolicy.maintenanceMessage || "Access is temporarily locked down.");
    }
    if (effectivePolicy.mode === "private") {
      throw new ApiError(403, "redemptions_disabled", "New access-code redemptions are disabled for this application.");
    }
    if (!effectivePolicy.allowNewAuthorizations) {
      throw new ApiError(403, "authorizations_disabled", "New authorizations are disabled.");
    }
    if (!versionSatisfied(context.appVersion, context.buildNumber, effectivePolicy.minimumAppVersion, effectivePolicy.minimumBuildNumber)) {
      throw new ApiError(400, "version_restricted", "This application version is not supported.");
    }
    if (effectivePolicy.mode === "account_restricted" && effectivePolicy.allowedAccountIds.length > 0) {
      if (!context.accountId || !effectivePolicy.allowedAccountIds.includes(context.accountId)) {
        throw new ApiError(403, "account_restricted", "This account is not allowed to access the application.");
      }
    }

    const found = await this.codes.findByCode(context.applicationId, context.environment, rawCode);
    if (found?.value.rotation?.replacedByCodeId && found.value.rotation.transitionEndsAt) {
      const endsAt = new Date(found.value.rotation.transitionEndsAt).getTime();
      if (Number.isFinite(endsAt) && endsAt <= this.now().getTime()) {
        await this.events.emit("code.expired", { codeId: found.value.id, reason: "rotation_transition_ended" }, { applicationId: context.applicationId, environment: context.environment });
        throw new ApiError(403, "code_disabled", "This access code was rotated and its transition period has ended.");
      }
    }
    if (!found) {
      await this.security.record({
        type: "invalid_code_attempt",
        severity: "low",
        applicationId: context.applicationId,
        environment: context.environment,
        installationId: context.installationId,
        message: "An access code redemption attempt used an unknown code.",
        ip,
      });
      await this.events.emit("authorization.denied", { reason: "invalid_code", installationId: context.installationId }, { applicationId: context.applicationId, environment: context.environment });
      throw new ApiError(401, "invalid_code", "The access code is not valid.");
    }

    // Universal codes carry an explicit scope. A code record found in this
    // application/environment must include this application and environment.
    if (found.value.scope) {
      if (
        !found.value.scope.applicationIds.includes(context.applicationId) ||
        !found.value.scope.environments.includes(context.environment)
      ) {
        await this.security.record({
          type: "invalid_application_scope",
          severity: "medium",
          applicationId: context.applicationId,
          environment: context.environment,
          installationId: context.installationId,
          message: "An access code was presented outside its application or environment scope.",
          ip,
        });
        throw new ApiError(403, "invalid_scope", "The access code is not valid for this application or environment.");
      }
    }
    if (found.value.campaignId) {
      const campaign = await this.storage
        .readJson<{ status: string; expiresAt: string | null }>(
          `applications/${context.applicationId}/code-campaigns/${found.value.campaignId}.json`
        )
        .catch(() => null);
      if (campaign) {
        const expired = campaign.value.expiresAt && new Date(campaign.value.expiresAt).getTime() <= this.now().getTime();
        if (campaign.value.status === "revoked" || campaign.value.status === "disabled" || expired) {
          throw new ApiError(403, "code_disabled", "The access code campaign is not active.");
        }
      }
    }

    const activeSession = await findActiveSession(this.storage, context.applicationId, context.environment, context.installationId, this.now());
    const dependency = await checkCodeDependencies(this.storage, context.applicationId, context.environment, context.installationId, found.value, activeSession, this.now(), {
      appVersion: context.appVersion,
      buildNumber: context.buildNumber,
    });
    if (!dependency.ok) {
      await this.security.record({
        type: "invalid_code_attempt",
        severity: "low",
        applicationId: context.applicationId,
        environment: context.environment,
        installationId: context.installationId,
        message: "An access code dependency was not satisfied.",
        metadata: { dependency: dependency.failedDependency?.type ?? "unknown" },
        ip,
      });
      throw new ApiError(403, "code_dependency_not_met", "This access code requires an existing authorization, capability, group, or profile.");
    }
    let entitlements: SessionEntitlements;
    try {
      entitlements = await mergeEntitlements(this.storage, context.applicationId, context.environment, context.installationId, found.value, activeSession);
    } catch (error) {
      if (error instanceof ConflictError) throw error;
      throw error;
    }
    await this.assertNotSuspended(context.applicationId, context.environment, {
      action: "redemption",
      platform: "",
      appVersion: context.appVersion,
      installationId: context.installationId,
      profileIds: entitlements.profileIds,
    });

    const sessionId = randomId("ap_ses", 10);
    const authorizationId = randomId("ap_aut", 10);
    const claim = await this.codes.claimRedemption(context.applicationId, context.environment, found, {
      installationId: context.installationId,
      policyDeviceBindingRequired: effectivePolicy.deviceBindingRequired,
      policyRevision: policy.revision,
      allowExistingInstallation: effectivePolicy.keepAuthorizedUsersAuthorized,
      idempotencyKey,
      nowMs: this.now().getTime(),
      newSession: { sessionId, authorizationId },
    });

    if (claim.outcome === "rejected") {
      await this.security.record({
        type: "invalid_code_attempt",
        severity: claim.reason === "code_revoked" || claim.reason === "code_limit_reached" ? "medium" : "low",
        applicationId: context.applicationId,
        environment: context.environment,
        installationId: context.installationId,
        message: `Access code redemption rejected: ${claim.reason}.`,
        ip,
      });
      await this.events.emit("authorization.denied", { reason: claim.reason, installationId: context.installationId }, { applicationId: context.applicationId, environment: context.environment });
      const statusMap: Record<string, number> = {
        invalid_code: 401,
        code_expired: 403,
        code_revoked: 403,
        code_disabled: 403,
        code_not_yet_active: 403,
        code_limit_reached: 403,
      };
      const messages: Record<string, string> = {
        invalid_code: "The access code is not valid.",
        code_expired: "The access code has expired.",
        code_revoked: "The access code has been revoked.",
        code_disabled: "The access code is disabled.",
        code_not_yet_active: "The access code is not active yet.",
        code_limit_reached: "The access code has reached its redemption limit.",
      };
      throw new ApiError(statusMap[claim.reason] ?? 401, claim.reason, messages[claim.reason] ?? "The access code cannot be redeemed.");
    }

    let sessionIdToUse: string;
    if (claim.outcome === "idempotent") {
      sessionIdToUse = claim.sessionId;
      const existing = await this.sessions.get(context.applicationId, context.environment, sessionIdToUse);
      if (!existing || existing.installationId !== context.installationId) {
        throw new ConflictError("The original redemption could not be found.", "idempotency_conflict");
      }
      if (existing.revoked) throw new ApiError(403, "session_revoked", "The authorization was revoked.");
      const token = signAuthorizationToken(existing, this.config, { now: this.now() });
      return {
        authorizationToken: token,
        authorizationId: existing.authorizationId,
        sessionId: existing.id,
        expiresAt: existing.expiresAt,
        policyToken: signPolicyToken(effectivePolicy, this.config, this.now()),
        status: "authorized",
      };
    }

    const code = claim.record;
    const now = this.now();
    const durationSeconds = code.authorizationDurationSeconds ?? effectivePolicy.sessionDurationSeconds;
    const expiresAt = new Date(now.getTime() + durationSeconds * 1000).toISOString();
    const session: SessionRecord = {
      schemaVersion: 1,
      id: sessionId,
      applicationId: context.applicationId,
      environment: context.environment,
      authorizationId,
      codeId: code.id,
      installationId: context.installationId,
      deviceBound: code.deviceBindingRequired === true || effectivePolicy.deviceBindingRequired,
      issuedAt: now.toISOString(),
      expiresAt,
      lastVerifiedAt: now.toISOString(),
      revoked: false,
      revokedAt: null,
      revocationReason: null,
      policyRevision: policy.revision,
      authorizationGeneration: policy.authorizationGeneration,
      appVersion: context.appVersion,
      buildNumber: context.buildNumber,
      bundleIdentifier: context.bundleIdentifier,
      accountId: context.accountId,
      capabilityGrants: entitlements.capabilityGrants,
      capabilityDenies: entitlements.capabilityDenies,
      profileIds: entitlements.profileIds,
      groupIds: entitlements.groupIds,
    };

    await this.sessions.create(session);
    await ensureCodeGroupMemberships(this.storage, context.applicationId, context.environment, context.installationId, entitlements.groupIds, now, "code");
    await this.devices.markAuthorized(context.applicationId, context.environment, context.installationId, code.id);
    await this.audit.safeRecord({
      actor: `installation:${context.installationId}`,
      action: "code.redeemed",
      applicationId: context.applicationId,
      environment: context.environment,
      targetType: "code",
      targetId: code.id,
      details: { sessionId: session.id, appVersion: context.appVersion, buildNumber: context.buildNumber },
    });
    await this.events.emit(
      "code.redeemed",
      { codeId: code.id, installationId: context.installationId, campaignId: code.campaignId ?? null, upgrade: Boolean(activeSession) },
      { applicationId: context.applicationId, environment: context.environment }
    );
    await this.events.emit(
      "authorization.granted",
      { authorizationId: session.authorizationId, sessionId: session.id, installationId: context.installationId, profileIds: session.profileIds ?? [] },
      { applicationId: context.applicationId, environment: context.environment }
    );
    await this.events.emit(
      "session.created",
      { sessionId: session.id, installationId: context.installationId, expiresAt: session.expiresAt },
      { applicationId: context.applicationId, environment: context.environment }
    );

    const token = signAuthorizationToken(session, this.config, { now });
    return {
      authorizationToken: token,
      authorizationId: session.authorizationId,
      sessionId: session.id,
      expiresAt: session.expiresAt,
      policyToken: signPolicyToken(effectivePolicy, this.config, now),
      status: "authorized",
    };
  }

  private async loadTokenSession(tokenInput: unknown, contextRaw?: unknown): Promise<{
    claims: ReturnType<typeof verifyAuthorizationToken>;
    session: SessionRecord | null;
    app: ApplicationRecord | null;
    policy: PolicyRecord | null;
    context: PublicContext | null;
  }> {
    const token = str(tokenInput, "token", 20, 8192);
    let claims: ReturnType<typeof verifyAuthorizationToken>;
    try {
      claims = verifyAuthorizationToken(token, this.config);
    } catch {
      throw new ApiError(401, "invalid_token", "The authorization token is not valid.");
    }
    let context: PublicContext | null = null;
    if (contextRaw !== undefined && contextRaw !== null) {
      context = parsePublicContext(requireRecord(contextRaw, "context"));
      if (context.applicationId !== claims.applicationID || context.environment !== claims.environment) {
        throw new ApiError(401, "invalid_token", "The authorization token does not match this application.");
      }
    }
    const app = await this.applications.get(claims.applicationID);
    const session = await this.sessions.get(claims.applicationID, claims.environment, claims.sessionID);
    const policy = await this.policies.get(claims.applicationID, claims.environment);
    return { claims, session, app, policy, context };
  }

  private sessionStatusPayload(
    status: string,
    options: { message?: string; session?: SessionRecord | null; token?: string; policy?: PolicyRecord | null; now: Date }
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = { status };
    if (options.message) payload.message = options.message;
    if (options.session) {
      payload.authorizationId = options.session.authorizationId;
      payload.sessionId = options.session.id;
      payload.expiresAt = options.session.expiresAt;
    }
    if (options.token) payload.authorizationToken = options.token;
    if (options.policy) {
      payload.policyToken = signPolicyToken(options.policy, this.config, options.now);
      payload.revalidateAfterSeconds = options.policy.revalidationIntervalSeconds;
    }
    return payload;
  }

  async verifySession(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const now = this.now();
    const { claims, session, app, policy, context } = await this.loadTokenSession(body.token, body.context);
    if (!session) return this.sessionStatusPayload("not_found", { message: "The session was not found.", now });
    if (!app) return this.sessionStatusPayload("revoked", { message: "The application is no longer registered.", session, now });
    if (session.revoked) {
      return this.sessionStatusPayload("revoked", {
        message: session.revocationReason === "code_revoked" ? "The access code was revoked." : "The authorization was revoked.",
        session,
        now,
      });
    }
    if (session.deviceBound && claims.installationID && session.installationId !== claims.installationID) {
      return this.sessionStatusPayload("revoked", { message: "The authorization is bound to a different installation.", session, now });
    }
    if (context && context.installationId !== session.installationId) {
      return this.sessionStatusPayload("revoked", { message: "The authorization is bound to a different installation.", session, now });
    }
    const device = await this.devices.get(session.applicationId, session.environment, session.installationId);
    if (device?.revoked) {
      return this.sessionStatusPayload("device_revoked", { message: "This installation has been revoked.", session, now });
    }
    if (new Date(session.expiresAt).getTime() <= now.getTime()) {
      return this.sessionStatusPayload("expired", { message: "The authorization session has expired.", session, now });
    }
    if (app.archived) {
      return this.sessionStatusPayload("revoked", { message: "The application is archived.", session, now });
    }
    if (!policy) return this.sessionStatusPayload("revoked", { message: "The access policy no longer exists.", session, now });
    const effectivePolicy = policyForToken(policy, app);
    if (effectivePolicy.mode === "maintenance") {
      return this.sessionStatusPayload("maintenance", { message: effectivePolicy.maintenanceMessage || "The application is in maintenance mode.", now });
    }
    if (effectivePolicy.mode === "emergency_lockdown") {
      return this.sessionStatusPayload("locked_down", { message: effectivePolicy.maintenanceMessage || "Access is temporarily locked down.", now });
    }
    const emergencyPolicy = await loadEmergencyPolicy(this.storage, session.applicationId, session.environment);
    if (emergencyPolicy?.revocationCutoffAt && new Date(session.issuedAt).getTime() < new Date(emergencyPolicy.revocationCutoffAt).getTime()) {
      return this.sessionStatusPayload("revoked", { message: "The authorization was revoked by an emergency policy.", session, now });
    }
    const maintenancePolicies = await loadMaintenancePolicies(this.storage, session.applicationId, session.environment);
    if (maintenancePolicies.length > 0) {
      const maintenance = isMaintenanceActiveFor(maintenancePolicies, {
        environment: session.environment,
        platform: device?.platform ?? null,
        appVersion: context?.appVersion ?? session.appVersion,
        now,
        profileIds: session.profileIds ?? [],
        installationId: session.installationId,
      });
      if (maintenance.active) {
        return this.sessionStatusPayload("maintenance", { message: maintenance.message || "The application is in maintenance mode.", now });
      }
    }
    if (session.codeId) {
      let code: CodeRecord | null = null;
      try {
        code = (await this.codes.findById(session.applicationId, session.environment, session.codeId)).value;
      } catch {
        code = null;
      }
      if (code && code.status === "revoked" && code.revocationInvalidatesSessions !== false) {
        return this.sessionStatusPayload("code_revoked", { message: "The access code was revoked.", session, now });
      }
    }
    const appVersion = context?.appVersion ?? session.appVersion;
    const buildNumber = context?.buildNumber ?? session.buildNumber;
    if (!versionSatisfied(appVersion, buildNumber, effectivePolicy.minimumAppVersion, effectivePolicy.minimumBuildNumber)) {
      return {
        ...this.sessionStatusPayload("version_restricted", { message: "This application version is not supported.", session, policy: effectivePolicy, now }),
        minimumAppVersion: effectivePolicy.minimumAppVersion,
        minimumBuildNumber: effectivePolicy.minimumBuildNumber,
      };
    }
    if (session.authorizationGeneration !== policy.authorizationGeneration) {
      return this.sessionStatusPayload("policy_changed", { message: "The access policy changed and the authorization is no longer valid.", session, policy: effectivePolicy, now });
    }
    if (effectivePolicy.requireSessionRevalidation && session.policyRevision !== policy.revision) {
      return this.sessionStatusPayload("revalidation_required", { message: "Enter a new access code to continue.", session, policy: effectivePolicy, now });
    }
    if (!effectivePolicy.provisioningEnabled && !effectivePolicy.keepAuthorizedUsersAuthorized) {
      return this.sessionStatusPayload("revoked", { message: "Provisioning is disabled for this application.", session, policy: effectivePolicy, now });
    }
    if (effectivePolicy.mode === "account_restricted" && effectivePolicy.allowedAccountIds.length > 0) {
      const accountId = context?.accountId ?? session.accountId;
      if (!accountId || !effectivePolicy.allowedAccountIds.includes(accountId)) {
        return this.sessionStatusPayload("revoked", { message: "This account is not allowed to access the application.", session, policy: effectivePolicy, now });
      }
    }

    const updated = await this.sessions.update(session.applicationId, session.environment, session.id, (current, stamp) => ({
      ...current,
      lastVerifiedAt: stamp,
      policyRevision: policy.revision,
    }));
    await this.devices.markSeen(session.applicationId, session.environment, session.installationId).catch(() => undefined);
    const token = signAuthorizationToken(updated, this.config, { now });
    return this.sessionStatusPayload("valid", { session: updated, token, policy: effectivePolicy, now });
  }

  async refreshSession(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const now = this.now();
    const { claims, session, app, policy, context } = await this.loadTokenSession(body.token, body.context);
    if (!session) return this.sessionStatusPayload("not_found", { message: "The session was not found.", now });
    if (!app) return this.sessionStatusPayload("revoked", { message: "The application is no longer registered.", session, now });
    if (session.revoked) {
      return this.sessionStatusPayload("revoked", {
        message: session.revocationReason === "code_revoked" ? "The access code was revoked." : "The authorization was revoked.",
        session,
        now,
      });
    }
    if (session.deviceBound && claims.installationID && session.installationId !== claims.installationID) {
      return this.sessionStatusPayload("revoked", { message: "The authorization is bound to a different installation.", session, now });
    }
    if (context && context.installationId !== session.installationId) {
      return this.sessionStatusPayload("revoked", { message: "The authorization is bound to a different installation.", session, now });
    }
    const device = await this.devices.get(session.applicationId, session.environment, session.installationId);
    if (device?.revoked) {
      return this.sessionStatusPayload("device_revoked", { message: "This installation has been revoked.", session, now });
    }
    if (app.archived) {
      return this.sessionStatusPayload("revoked", { message: "The application is archived.", session, now });
    }
    if (!policy) return this.sessionStatusPayload("revoked", { message: "The access policy no longer exists.", session, now });
    const effectivePolicy = policyForToken(policy, app);
    if (effectivePolicy.mode === "maintenance") {
      return this.sessionStatusPayload("maintenance", { message: effectivePolicy.maintenanceMessage || "The application is in maintenance mode.", now });
    }
    if (effectivePolicy.mode === "emergency_lockdown") {
      return this.sessionStatusPayload("locked_down", { message: effectivePolicy.maintenanceMessage || "Access is temporarily locked down.", now });
    }
    const emergencyPolicy = await loadEmergencyPolicy(this.storage, session.applicationId, session.environment);
    if (emergencyPolicy?.revocationCutoffAt && new Date(session.issuedAt).getTime() < new Date(emergencyPolicy.revocationCutoffAt).getTime()) {
      return this.sessionStatusPayload("revoked", { message: "The authorization was revoked by an emergency policy.", session, now });
    }
    const maintenancePolicies = await loadMaintenancePolicies(this.storage, session.applicationId, session.environment);
    if (maintenancePolicies.length > 0) {
      const maintenance = isMaintenanceActiveFor(maintenancePolicies, {
        environment: session.environment,
        platform: device?.platform ?? null,
        appVersion: context?.appVersion ?? session.appVersion,
        now,
        profileIds: session.profileIds ?? [],
        installationId: session.installationId,
      });
      if (maintenance.active) {
        return this.sessionStatusPayload("maintenance", { message: maintenance.message || "The application is in maintenance mode.", now });
      }
    }
    if (session.codeId) {
      let code: CodeRecord | null = null;
      try {
        code = (await this.codes.findById(session.applicationId, session.environment, session.codeId)).value;
      } catch {
        code = null;
      }
      if (code && code.status === "revoked" && code.revocationInvalidatesSessions !== false) {
        return this.sessionStatusPayload("code_revoked", { message: "The access code was revoked.", session, now });
      }
    }
    if (session.authorizationGeneration !== policy.authorizationGeneration) {
      return this.sessionStatusPayload("policy_changed", { message: "The access policy changed and the authorization is no longer valid.", session, policy: effectivePolicy, now });
    }
    if (effectivePolicy.requireSessionRevalidation && session.policyRevision !== policy.revision) {
      return this.sessionStatusPayload("revalidation_required", { message: "Enter a new access code to continue.", session, policy: effectivePolicy, now });
    }
    const expired = new Date(session.expiresAt).getTime() <= now.getTime();
    if (expired && (!effectivePolicy.keepAuthorizedUsersAuthorized || !effectivePolicy.provisioningEnabled)) {
      return this.sessionStatusPayload("expired", { message: "The authorization session has expired.", session, now });
    }
    if (!effectivePolicy.provisioningEnabled && !effectivePolicy.keepAuthorizedUsersAuthorized) {
      return this.sessionStatusPayload("revoked", { message: "Provisioning is disabled for this application.", session, policy: effectivePolicy, now });
    }
    if (!effectivePolicy.keepAuthorizedUsersAuthorized && !effectivePolicy.allowNewAuthorizations) {
      return this.sessionStatusPayload("revoked", { message: "Session renewal is disabled.", session, policy: effectivePolicy, now });
    }
    const newExpiresAt = new Date(now.getTime() + effectivePolicy.sessionDurationSeconds * 1000).toISOString();
    const updated = await this.sessions.update(session.applicationId, session.environment, session.id, (current, stamp) => ({
      ...current,
      expiresAt: newExpiresAt,
      lastVerifiedAt: stamp,
      policyRevision: policy.revision,
    }));
    await this.devices.markSeen(session.applicationId, session.environment, session.installationId).catch(() => undefined);
    const token = signAuthorizationToken(updated, this.config, { now });
    return this.sessionStatusPayload("valid", { session: updated, token, policy: effectivePolicy, now });
  }

  async revokeSession(body: Record<string, unknown>): Promise<{ revoked: boolean; sessionId: string | null }> {
    let claims: ReturnType<typeof verifyAuthorizationToken>;
    try {
      const token = str(body.token, "token", 20, 8192);
      claims = verifyAuthorizationToken(token, this.config);
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      throw new ApiError(401, "invalid_token", "The authorization token is not valid.");
    }
    const session = await this.sessions.get(claims.applicationID, claims.environment, claims.sessionID);
    if (session && !session.revoked) {
      await this.sessions.revoke(claims.applicationID, claims.environment, session.id, "client_revoked");
      await this.audit.safeRecord({
        actor: `installation:${session.installationId}`,
        action: "session.self_revoked",
        applicationId: claims.applicationID,
        environment: claims.environment,
        targetType: "session",
        targetId: session.id,
      });
      await this.events.emit("session.revoked", { sessionId: session.id, reason: "client_revoked" }, { applicationId: claims.applicationID, environment: claims.environment });
    }
    return { revoked: true, sessionId: claims.sessionID };
  }

  // MARK: - Admin API

  async listCodes(
    applicationId: string,
    environment: APEnvironment,
    query: { search?: string | null; status?: string | null; sort?: string | null; limit?: number; cursor?: string | null }
  ): Promise<Paged<CodeView>> {
    await this.applications.require(applicationId);
    const now = this.now();
    let views = (await this.codes.list(applicationId, environment)).map((record) => toCodeView(record, now));
    const search = (query.search ?? "").trim().toLowerCase();
    if (search) {
      views = views.filter((view) =>
        [view.id, view.label, view.prefix, view.suffix, view.hint, view.status, view.effectiveStatus, view.notes]
          .join(" ")
          .toLowerCase()
          .includes(search)
      );
    }
    const status = (query.status ?? "").trim().toLowerCase();
    if (status && status !== "all") {
      views = views.filter((view) => view.effectiveStatus === status || view.status === status);
    }
    const sort = query.sort ?? "newest";
    views.sort((a, b) => {
      if (sort === "oldest") return a.createdAt.localeCompare(b.createdAt);
      if (sort === "label") return (a.label || a.hint).localeCompare(b.label || b.hint);
      if (sort === "redemptions") return b.redemptionCount - a.redemptionCount;
      return b.createdAt.localeCompare(a.createdAt);
    });
    return paginate(views, query.cursor, query.limit ?? 50);
  }

  async getCode(applicationId: string, environment: APEnvironment, codeId: string): Promise<CodeView> {
    const found = await this.codes.findById(applicationId, environment, codeId);
    return toCodeView(found.value);
  }

  async createCodes(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<{ codes: CodeView[]; plaintexts: string[]; notices: string[] }> {
    await this.applications.require(applicationId);
    const data = requireRecord(body, "Code request");
    const metadata = parseCodeCreateOptions(data);
    const mode = data.mode;
    if (mode === "custom") {
      const { record, plaintext } = await this.codes.createCustom(applicationId, environment, data, actor);
      await this.audit.safeRecord({
        actor: `admin:${actor}`,
        action: "code.created",
        applicationId,
        environment,
        targetType: "code",
        targetId: record.id,
        details: { source: "custom", label: record.label },
      });
      await this.events.emit(
        "code.created",
        { codeId: record.id, source: "custom", campaignId: record.campaignId ?? null, templateId: record.templateId ?? null },
        { applicationId, environment }
      );
      return { codes: [toCodeView(record)], plaintexts: [plaintext], notices: [] };
    }
    if (mode === "generate") {
      const { records, plaintexts } = await this.codes.createGenerated(
        applicationId,
        environment,
        data.generator,
        metadata,
        data.count,
        actor
      );
      await this.audit.safeRecord({
        actor: `admin:${actor}`,
        action: "codes.generated",
        applicationId,
        environment,
        targetType: "codes",
        targetId: null,
        details: { count: records.length, label: metadata.label },
      });
      await this.events.emit(
        "code.created",
        { count: records.length, campaignId: metadata.campaignId, templateId: metadata.templateId, label: metadata.label },
        { applicationId, environment }
      );
      const notices = ["Plaintext codes are shown only once. Store them now; the server keeps only secure digests."];
      if (metadata.maxRedemptions !== null) {
        notices.push("Redemption limits are enforced with conditional writes on the code record. A successful redemption claim is not rolled back if session creation then fails, so limits fail closed.");
      }
      return { codes: records.map((record) => toCodeView(record)), plaintexts, notices };
    }
    throw new ValidationError("mode must be 'generate' or 'custom'.");
  }

  async updateCode(applicationId: string, environment: APEnvironment, codeId: string, patch: unknown, actor: string): Promise<CodeView> {
    const updated = await this.codes.update(applicationId, environment, codeId, patch, actor);
    await this.audit.safeRecord({
      actor: `admin:${actor}`,
      action: "code.updated",
      applicationId,
      environment,
      targetType: "code",
      targetId: updated.id,
      details: { status: updated.status },
    });
    return toCodeView(updated);
  }

  async revokeCode(
    applicationId: string,
    environment: APEnvironment,
    codeId: string,
    body: unknown,
    actor: string
  ): Promise<{ code: CodeView; revokedSessions: number; alreadyRevoked: boolean }> {
    const data = body === undefined || body === null ? {} : requireRecord(body, "Revoke request");
    const invalidateSessions = data.invalidateSessions === true;
    const { record, alreadyRevoked } = await this.codes.revoke(applicationId, environment, codeId, actor, invalidateSessions);
    let revokedSessions = 0;
    if (invalidateSessions && !alreadyRevoked) {
      revokedSessions = await this.sessions.revokeByCode(applicationId, environment, codeId, "code_revoked");
    }
    await this.audit.safeRecord({
      actor: `admin:${actor}`,
      action: "code.revoked",
      applicationId,
      environment,
      targetType: "code",
      targetId: codeId,
      details: { invalidateSessions, revokedSessions },
    });
    if (!alreadyRevoked) {
      await this.events.emit(
        "code.revoked",
        { codeId, invalidateSessions, revokedSessions },
        { applicationId, environment }
      );
      if (invalidateSessions) {
        await this.events.emit("authorization.revoked", { reason: "code_revoked", codeId, revokedSessions }, { applicationId, environment });
      }
    }
    return { code: toCodeView(record), revokedSessions, alreadyRevoked };
  }

  async getPolicyView(applicationId: string, environment: APEnvironment): Promise<PolicyView> {
    const policy = await this.policies.require(applicationId, environment);
    return this.policies.toView(policy);
  }

  async updatePolicy(
    applicationId: string,
    environment: APEnvironment,
    patch: unknown,
    actor: string
  ): Promise<{ policy: PolicyView; revokedSessions: number }> {
    await this.applications.require(applicationId);
    const data = requireRecord(patch, "Policy update");
    const invalidateAllSessions = data.invalidateAllSessions === true;
    const updated = await this.policies.update(applicationId, environment, data, actor, { invalidateSessions: invalidateAllSessions });
    let revokedSessions = 0;
    if (invalidateAllSessions) {
      revokedSessions = await this.sessions.revokeAllActive(applicationId, environment, "policy_generation_changed");
    }
    await this.audit.safeRecord({
      actor: `admin:${actor}`,
      action: "policy.updated",
      applicationId,
      environment,
      targetType: "policy",
      targetId: environment,
      details: { revision: updated.revision, authorizationGeneration: updated.authorizationGeneration, mode: updated.mode, invalidateAllSessions },
    });
    await this.events.emit(
      "policy.updated",
      { revision: updated.revision, authorizationGeneration: updated.authorizationGeneration, mode: updated.mode, invalidateAllSessions },
      { applicationId, environment }
    );
    return { policy: this.policies.toView(updated), revokedSessions };
  }

  async listDevices(
    applicationId: string,
    environment: APEnvironment,
    query: { search?: string | null; status?: string | null; limit?: number; cursor?: string | null }
  ): Promise<Paged<DeviceView>> {
    await this.applications.require(applicationId);
    let views = (await this.devices.list(applicationId, environment)).map(toDeviceView);
    const search = (query.search ?? "").trim().toLowerCase();
    if (search) {
      views = views.filter((view) =>
        [view.installationId, view.platform, view.osVersion, view.appVersion, view.buildNumber, view.codeId ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(search)
      );
    }
    const status = (query.status ?? "").toLowerCase();
    if (status === "revoked") views = views.filter((view) => view.revoked);
    else if (status === "authorized") views = views.filter((view) => view.authorized && !view.revoked);
    else if (status === "unauthorized") views = views.filter((view) => !view.authorized && !view.revoked);
    return paginate(views, query.cursor, query.limit ?? 50);
  }

  async revokeDevice(applicationId: string, environment: APEnvironment, installationId: string, actor: string): Promise<{ device: DeviceView; revokedSessions: number }> {
    const device = await this.devices.revoke(applicationId, environment, installationId);
    const revokedSessions = await this.sessions.revokeByDevice(applicationId, environment, installationId, "device_revoked");
    await this.audit.safeRecord({
      actor: `admin:${actor}`,
      action: "device.revoked",
      applicationId,
      environment,
      targetType: "device",
      targetId: installationId,
      details: { revokedSessions },
    });
    await this.events.emit("device.revoked", { installationId, revokedSessions }, { applicationId, environment });
    await this.events.emit("authorization.revoked", { reason: "device_revoked", installationId, revokedSessions }, { applicationId, environment });
    return { device: toDeviceView(device), revokedSessions };
  }

  async listSessions(
    applicationId: string,
    environment: APEnvironment,
    query: { search?: string | null; status?: string | null; limit?: number; cursor?: string | null }
  ): Promise<Paged<SessionView>> {
    await this.applications.require(applicationId);
    const now = this.now();
    let views = (await this.sessions.list(applicationId, environment)).map((record) => toSessionView(record, now));
    const search = (query.search ?? "").trim().toLowerCase();
    if (search) {
      views = views.filter((view) =>
        [view.id, view.authorizationId, view.installationId, view.codeId ?? "", view.appVersion, view.buildNumber]
          .join(" ")
          .toLowerCase()
          .includes(search)
      );
    }
    const status = (query.status ?? "").toLowerCase();
    if (status && status !== "all") views = views.filter((view) => view.effectiveStatus === status);
    return paginate(views, query.cursor, query.limit ?? 50);
  }

  async revokeSessionByAdmin(applicationId: string, environment: APEnvironment, sessionId: string, actor: string): Promise<SessionView> {
    const session = await this.sessions.revoke(applicationId, environment, sessionId, "admin_revoked");
    await this.audit.safeRecord({
      actor: `admin:${actor}`,
      action: "session.revoked",
      applicationId,
      environment,
      targetType: "session",
      targetId: sessionId,
      details: {},
    });
    await this.events.emit("session.revoked", { sessionId }, { applicationId, environment });
    await this.events.emit("authorization.revoked", { reason: "admin_revoked", sessionId }, { applicationId, environment });
    return toSessionView(session);
  }

  async listActivity(query: { applicationId?: string | null; environment?: string | null; limit?: number; cursor?: string | null }): Promise<Paged<AuditView>> {
    return this.audit.list(query);
  }

  async storageHealth(): Promise<StorageHealthView> {
    const health = await this.healthManager.health();
    return { ...health, namespace: this.storage.namespace || STORAGE_NAMESPACE };
  }

  async overview(applicationId: string, environment: APEnvironment): Promise<OverviewStats> {
    const apps = await this.applications.list();
    const codes = await this.codes.list(applicationId, environment);
    const devices = await this.devices.list(applicationId, environment);
    const sessions = await this.sessions.list(applicationId, environment);
    const activity = await this.audit.list({ applicationId, environment, limit: 8 });
    const health = await this.storageHealth();
    const now = new Date();
    let restrictedApplications = 0;
    for (const app of apps) {
      if (app.archived || !app.provisioningEnabled) {
        restrictedApplications += 1;
        continue;
      }
      for (const env of app.environments) {
        const policy = await this.policies.get(app.id, env);
        if (policy && policy.mode !== "public") {
          restrictedApplications += 1;
          break;
        }
      }
    }
    const activeCodes = codes.filter((code) => effectiveCodeStatus(code, now) === "active").length;
    const revokedCodes = codes.filter((code) => code.status === "revoked").length;
    const authorizedDevices = devices.filter((device) => device.authorized && !device.revoked).length;
    const activeSessions = sessions.filter((session) => !session.revoked && new Date(session.expiresAt).getTime() > now.getTime()).length;
    return {
      applicationId,
      environment,
      registeredApplications: apps.length,
      restrictedApplications,
      activeCodes,
      revokedCodes,
      authorizedDevices,
      activeSessions,
      recentActivity: activity.items,
      storage: health,
      generatedAt: now.toISOString(),
    };
  }
}

export { ApiError, ConflictError, NotFoundError, StorageFailureError, ValidationError };
