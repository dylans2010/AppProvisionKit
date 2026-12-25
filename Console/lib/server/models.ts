import type { APEnvironment, PolicyMode } from "../../types/contracts";

export interface ApplicationRecord {
  schemaVersion: 1;
  id: string;
  name: string;
  bundleIdentifier: string;
  environments: APEnvironment[];
  provisioningEnabled: boolean;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PolicyRecord {
  schemaVersion: 1;
  applicationId: string;
  environment: APEnvironment;
  mode: PolicyMode;
  provisioningEnabled: boolean;
  keepAuthorizedUsersAuthorized: boolean;
  allowNewAuthorizations: boolean;
  requireSessionRevalidation: boolean;
  minimumAppVersion: string | null;
  minimumBuildNumber: string | null;
  maximumOfflineAuthorizationDurationSeconds: number;
  allowOfflineAuthorization: boolean;
  sessionDurationSeconds: number;
  revalidationIntervalSeconds: number;
  deviceBindingRequired: boolean;
  allowedAccountIds: string[];
  customMessage: string;
  maintenanceMessage: string;
  revision: number;
  authorizationGeneration: number;
  updatedAt: string;
  updatedBy: string;
}

export interface CodeDigest {
  algorithm: "scrypt";
  salt: string;
  hash: string;
}

export interface IdempotencyEntry {
  sessionId: string;
  authorizationId: string;
  createdAt: string;
}

export interface CodeRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  label: string;
  notes: string;
  prefix: string;
  suffix: string;
  hint: string;
  source: "generated" | "custom";
  caseSensitive: boolean;
  status: "active" | "disabled" | "revoked";
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  activationAt: string | null;
  expiresAt: string | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  redeemedBy: string[];
  deviceBindingRequired: boolean | null;
  authorizationDurationSeconds: number | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revocationInvalidatesSessions?: boolean | null;
  disabledAt: string | null;
  digest: CodeDigest;
  idempotency: Record<string, IdempotencyEntry>;
  // Extended provisioning metadata (optional for backward compatibility).
  profileIds?: string[];
  capabilityGrants?: string[];
  capabilityDenies?: string[];
  groupIds?: string[];
  templateId?: string | null;
  campaignId?: string | null;
  scope?: { applicationIds: string[]; environments: APEnvironment[] } | null;
  dependencies?: { type: string; targetId?: string | null }[];
  upgradePolicy?: { mode: "additive" | "replace" | "reject"; replaceProfileIds?: string[] } | null;
  rotation?: {
    rotatedFromCodeId?: string | null;
    replacedByCodeId?: string | null;
    transitionEndsAt?: string | null;
    immediate?: boolean;
    rotatedAt?: string | null;
  } | null;
}

export interface DeviceRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  installationId: string;
  platform: string;
  osVersion: string;
  appVersion: string;
  buildNumber: string;
  registeredAt: string;
  lastSeenAt: string;
  authorized: boolean;
  authorizedAt: string | null;
  revoked: boolean;
  revokedAt: string | null;
  codeId: string | null;
  publicKey?: string | null;
  keyRegisteredAt?: string | null;
  trustState?: "unverified" | "pos_verified" | "invalid";
}

export interface SessionRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  authorizationId: string;
  codeId: string | null;
  installationId: string;
  deviceBound: boolean;
  issuedAt: string;
  expiresAt: string;
  lastVerifiedAt: string | null;
  revoked: boolean;
  revokedAt: string | null;
  revocationReason: string | null;
  policyRevision: number;
  authorizationGeneration: number;
  appVersion: string;
  buildNumber: string;
  bundleIdentifier: string;
  accountId: string | null;
  capabilityGrants?: string[];
  capabilityDenies?: string[];
  profileIds?: string[];
  groupIds?: string[];
  accessRequestId?: string | null;
}

export interface AuditRecord {
  schemaVersion: 1;
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  applicationId: string | null;
  environment: string | null;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, string | number | boolean>;
}

export interface AdminSessionRecord {
  schemaVersion: 1;
  id: string;
  username: string;
  csrfToken: string;
  createdAt: string;
  expiresAt: string;
  role?: "owner" | "admin" | "operator" | "viewer";
  mfaVerified?: boolean;
  lastSeenAt?: string;
}

export interface RateLimitRecord {
  schemaVersion: 1;
  count: number;
  resetAt: number;
}

export interface AuthorizationClaims {
  typ: string;
  applicationID: string;
  environment: APEnvironment;
  authorizationID: string;
  sessionID: string;
  installationID: string | null;
  deviceBound: boolean;
  issuedAt: number;
  expiresAt: number;
  policyRevision: number;
  authorizationGeneration: number;
}
