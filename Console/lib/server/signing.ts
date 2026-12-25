import crypto from "node:crypto";
import type { ServerConfig } from "../env";
import type { APEnvironment, PolicyMode } from "../../types/contracts";
import { importP256PublicKey, publicKeyFromPrivate, signJws, verifyJws } from "./crypto";
import type { AuthorizationClaims, PolicyRecord, SessionRecord } from "./models";

export const POLICY_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Builds the map of trusted verification keys for this server. */
export function buildVerificationKeys(config: ServerConfig): Map<string, crypto.KeyObject> {
  const keys = new Map<string, crypto.KeyObject>();
  const primaryPublic = config.signingPublicKey || publicKeyFromPrivate(config.signingPrivateKey);
  keys.set(config.signingKeyId, importP256PublicKey(primaryPublic));
  for (const key of config.additionalPublicKeys) {
    keys.set(key.keyId, importP256PublicKey(key.publicKeyBase64));
  }
  return keys;
}

/** Signs a policy record into the compact JWS expected by the Swift SDK. */
export function signPolicyToken(policy: PolicyRecord, config: ServerConfig, now: Date = new Date()): string {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const payload = {
    typ: "ap-policy",
    applicationID: policy.applicationId,
    environment: policy.environment,
    issuedAt,
    expiresAt: issuedAt + POLICY_TOKEN_TTL_SECONDS,
    policy: {
      schemaVersion: policy.schemaVersion,
      applicationId: policy.applicationId,
      environment: policy.environment,
      mode: policy.mode,
      provisioningEnabled: policy.provisioningEnabled,
      keepAuthorizedUsersAuthorized: policy.keepAuthorizedUsersAuthorized,
      allowNewAuthorizations: policy.allowNewAuthorizations,
      requireSessionRevalidation: policy.requireSessionRevalidation,
      minimumAppVersion: policy.minimumAppVersion,
      minimumBuildNumber: policy.minimumBuildNumber,
      maximumOfflineAuthorizationDurationSeconds: policy.maximumOfflineAuthorizationDurationSeconds,
      allowOfflineAuthorization: policy.allowOfflineAuthorization,
      sessionDurationSeconds: policy.sessionDurationSeconds,
      revalidationIntervalSeconds: policy.revalidationIntervalSeconds,
      deviceBindingRequired: policy.deviceBindingRequired,
      allowedAccountIds: policy.allowedAccountIds,
      customMessage: policy.customMessage,
      maintenanceMessage: policy.maintenanceMessage,
      revision: policy.revision,
      authorizationGeneration: policy.authorizationGeneration,
      updatedAt: policy.updatedAt,
    },
  };
  return signJws({ alg: "ES256", kid: config.signingKeyId, typ: "JWT" }, payload, config.signingPrivateKey);
}

/** Signs an authorization session into the compact JWS expected by the Swift SDK. */
export function signAuthorizationToken(
  session: SessionRecord,
  config: ServerConfig,
  options: { now?: Date; expiresAt?: Date } = {}
): string {
  const now = options.now ?? new Date();
  const expiresAt = options.expiresAt ?? new Date(session.expiresAt);
  const issuedAt = Math.floor(now.getTime() / 1000);
  const payload: AuthorizationClaims = {
    typ: "ap-authorization",
    applicationID: session.applicationId,
    environment: session.environment,
    authorizationID: session.authorizationId,
    sessionID: session.id,
    installationID: session.installationId,
    deviceBound: session.deviceBound,
    issuedAt,
    expiresAt: Math.floor(expiresAt.getTime() / 1000),
    policyRevision: session.policyRevision,
    authorizationGeneration: session.authorizationGeneration,
  };
  return signJws({ alg: "ES256", kid: config.signingKeyId, typ: "JWT" }, payload as unknown as Record<string, unknown>, config.signingPrivateKey);
}

/** Verifies the signature of an authorization token and returns its claims. */
export function verifyAuthorizationToken(token: string, config: ServerConfig): AuthorizationClaims {
  const keys = buildVerificationKeys(config);
  const verified = verifyJws<AuthorizationClaims>(token, keys);
  if (verified.payload.typ !== "ap-authorization") {
    throw new Error("Unexpected token type.");
  }
  if (
    typeof verified.payload.applicationID !== "string" ||
    typeof verified.payload.sessionID !== "string" ||
    typeof verified.payload.authorizationID !== "string"
  ) {
    throw new Error("Malformed authorization claims.");
  }
  return verified.payload;
}

export function isEnvironment(value: unknown): value is APEnvironment {
  return value === "development" || value === "beta" || value === "production";
}

export const POLICY_MODE_VALUES: PolicyMode[] = [
  "public",
  "access_code_required",
  "authorized_devices_only",
  "account_restricted",
  "maintenance",
  "version_restricted",
  "private",
  "emergency_lockdown",
];

export function isPolicyMode(value: unknown): value is PolicyMode {
  return typeof value === "string" && (POLICY_MODE_VALUES as string[]).includes(value);
}
