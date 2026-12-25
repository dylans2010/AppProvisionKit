export type APEnvironment = "development" | "beta" | "production";

export const ENVIRONMENTS: APEnvironment[] = ["development", "beta", "production"];

export type PolicyMode =
  | "public"
  | "access_code_required"
  | "authorized_devices_only"
  | "account_restricted"
  | "maintenance"
  | "version_restricted"
  | "private"
  | "emergency_lockdown";

export const POLICY_MODES: PolicyMode[] = [
  "public",
  "access_code_required",
  "authorized_devices_only",
  "account_restricted",
  "maintenance",
  "version_restricted",
  "private",
  "emergency_lockdown",
];

export interface ApplicationView {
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

export interface PolicyView {
  schemaVersion: number;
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

export type CodeEffectiveStatus = "active" | "disabled" | "expired" | "revoked" | "scheduled";

export interface CodeView {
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
  effectiveStatus: CodeEffectiveStatus;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  activationAt: string | null;
  expiresAt: string | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  deviceBindingRequired: boolean | null;
  authorizationDurationSeconds: number | null;
  revokedAt: string | null;
  revokedBy: string | null;
  disabledAt: string | null;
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

export interface DeviceView {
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
}

export interface SessionView {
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
  accountId: string | null;
  effectiveStatus: "active" | "expired" | "revoked" | "stale";
}

export interface AuditView {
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

export interface Paged<T> {
  items: T[];
  nextCursor: string | null;
}

export interface OverviewStats {
  applicationId: string;
  environment: APEnvironment;
  registeredApplications: number;
  restrictedApplications: number;
  activeCodes: number;
  revokedCodes: number;
  authorizedDevices: number;
  activeSessions: number;
  recentActivity: AuditView[];
  storage: StorageHealthView;
  generatedAt: string;
}

export interface StorageHealthView {
  configured: boolean;
  reachable: boolean;
  latencyMs: number;
  namespace: string;
  checkedAt: string;
  error: string | null;
}

export interface AdminSessionView {
  authenticated: boolean;
  username: string | null;
  role?: "owner" | "admin" | "operator" | "viewer";
  mfaEnabled?: boolean;
  csrfToken: string | null;
  expiresAt: string | null;
  config: {
    serverUrl: string;
    signingKeyId: string | null;
    signingPublicKey: string | null;
    additionalPublicKeys: { keyId: string; publicKeyBase64: string }[];
    storageConfigured: boolean;
    storageNamespace: string;
  };
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

export interface GeneratorOptions {
  prefix: string;
  suffix: string;
  randomLength: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
  customAlphabet: string;
  separator: string;
  groupSize: number;
  caseSensitive: boolean;
  excludeAmbiguous: boolean;
}

export interface CodeCreateOptions {
  label?: string;
  notes?: string;
  activationAt?: string | null;
  expiresAt?: string | null;
  maxRedemptions?: number | null;
  deviceBindingRequired?: boolean | null;
  authorizationDurationSeconds?: number | null;
}
