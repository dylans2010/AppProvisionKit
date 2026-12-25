import type { APEnvironment } from "../../types/contracts";

// Shared record shapes for the expanded AppProvisionKit subsystems.
// All records are stored as individual JSON objects under the versioned
// `app-provision-kit/v1/` namespace. Optional fields keep older records valid.

export type AdminRole = "owner" | "admin" | "operator" | "viewer";

export type CapabilityGrantSource = "direct" | "group" | "profile" | "code" | "request";

export interface CapabilityGrantRecord {
  id: string;
  capabilityId: string;
  source: CapabilityGrantSource;
  /** Target that receives the grant: installation, group, profile, code or access request. */
  targetId: string;
  environment?: string | null;
  applicationId?: string | null;
  expiresAt?: string | null;
  denied?: boolean;
  reason?: string;
  createdAt: string;
  createdBy: string;
}

export interface CapabilityRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  key: string;
  name: string;
  description: string;
  dependencies: string[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface ProfileSecurityRequirements {
  deviceBindingRequired: boolean;
  proofOfPossessionRequired: boolean;
  allowOfflineAuthorization: boolean;
  minimumIntegrityLevel: "none" | "attestation" | "appAttest";
}

export interface ProvisioningProfileRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  name: string;
  description: string;
  environments: APEnvironment[];
  /** Higher precedence wins when profiles conflict. Ties break by id, deterministically. */
  precedence: number;
  accessDurationSeconds: number | null;
  sessionDurationSeconds: number | null;
  capabilityGrants: string[];
  capabilityDenies: string[];
  groupIds: string[];
  deviceBindingRequired: boolean;
  proofOfPossessionRequired: boolean;
  allowOfflineAuthorization: boolean;
  maximumOfflineDurationSeconds: number | null;
  securityRequirements: ProfileSecurityRequirements;
  minimumAppVersion: string | null;
  maximumAppVersion: string | null;
  minimumBuildNumber: string | null;
  activationAt: string | null;
  expiresAt: string | null;
  revision: number;
  enabled: boolean;
  archived: boolean;
  builtInExample: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export type ProfileAssignmentTarget = "code" | "group" | "installation" | "access_request";

export interface ProvisioningProfileAssignmentRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  profileId: string;
  targetType: ProfileAssignmentTarget;
  targetId: string;
  environment: APEnvironment | null;
  assignedAt: string;
  assignedBy: string;
}

export interface AccessGroupRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  name: string;
  description: string;
  organizationId: string | null;
  environments: APEnvironment[];
  capabilities: string[];
  profileIds: string[];
  restrictions: {
    deviceBindingRequired?: boolean;
    allowOfflineAuthorization?: boolean;
    minimumAppVersion?: string | null;
    deniedCapabilities?: string[];
  };
  featureFlagTargets: string[];
  configurationTargets: string[];
  releaseChannelId: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface AccessGroupMembershipRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  groupId: string;
  memberType: "installation" | "identity";
  memberId: string;
  environment: APEnvironment;
  status: "active" | "removed";
  expiresAt: string | null;
  addedAt: string;
  addedBy: string;
  removedAt: string | null;
  removedBy: string | null;
  source: "admin" | "code" | "access_request" | "system";
}

export interface CodeTemplateRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  name: string;
  description: string;
  generator: Record<string, unknown>;
  expirationPolicy: { expiresInSeconds: number | null };
  authorizationDurationSeconds: number | null;
  capabilityGrants: string[];
  capabilityDenies: string[];
  profileIds: string[];
  groupIds: string[];
  deviceBindingRequired: boolean | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface CodeCampaignRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  name: string;
  description: string;
  status: "draft" | "active" | "disabled" | "expired" | "revoked";
  activationAt: string | null;
  expiresAt: string | null;
  capabilityGrants: string[];
  profileIds: string[];
  groupIds: string[];
  metadata: Record<string, string | number | boolean>;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface CodeDependencyRecord {
  type: "existing_authorization" | "existing_capability" | "existing_group" | "existing_profile";
  targetId?: string | null;
}

export interface CodeScopeRecord {
  applicationIds: string[];
  environments: APEnvironment[];
}

export interface CodeUpgradePolicyRecord {
  mode: "additive" | "replace" | "reject";
  replaceProfileIds?: string[];
}

export interface ExtendedCodeFields {
  profileIds?: string[];
  capabilityGrants?: string[];
  capabilityDenies?: string[];
  groupIds?: string[];
  templateId?: string | null;
  campaignId?: string | null;
  scope?: CodeScopeRecord | null;
  dependencies?: CodeDependencyRecord[];
  upgradePolicy?: CodeUpgradePolicyRecord | null;
  rotation?: {
    rotatedFromCodeId?: string | null;
    replacedByCodeId?: string | null;
    transitionEndsAt?: string | null;
    immediate?: boolean;
    rotatedAt?: string | null;
  } | null;
}

export interface AccessRequestConfigurationRecord {
  schemaVersion: 1;
  applicationId: string;
  environment: APEnvironment;
  enabled: boolean;
  collectDisplayName: boolean;
  collectEmail: boolean;
  collectReason: boolean;
  metadataFields: string[];
  requiresManualApproval: boolean;
  approvalExpirationSeconds: number;
  defaultProfileIds: string[];
  defaultGroupIds: string[];
  defaultCapabilityGrants: string[];
  defaultAuthorizationDurationSeconds: number | null;
  requireProofOfPossession: boolean;
  maxRequestsPerInstallationPerHour: number;
  maxRequestsPerIpPerHour: number;
  updatedAt: string;
  updatedBy: string;
}

export interface AccessRequestRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  installationId: string;
  tokenHash: string;
  status: "pending" | "approved" | "denied" | "expired" | "cancelled" | "revoked" | "completed";
  displayName: string | null;
  email: string | null;
  reason: string | null;
  metadata: Record<string, string>;
  appVersion: string;
  buildNumber: string;
  platform: string | null;
  profileIds: string[];
  groupIds: string[];
  capabilityGrants: string[];
  authorizationDurationSeconds: number | null;
  adminNotes: string[];
  decision: {
    decidedBy: string | null;
    decidedAt: string | null;
    approvalExpiresAt: string | null;
    denialReason: string | null;
  };
  consumedAt: string | null;
  consumedSessionId: string | null;
  history: { at: string; actor: string; action: string; detail?: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface FeatureTargetingRules {
  environments?: APEnvironment[];
  platforms?: string[];
  groupIds?: string[];
  capabilityIds?: string[];
  profileIds?: string[];
  channelIds?: string[];
  installationIds?: string[];
  minimumAppVersion?: string | null;
  maximumAppVersion?: string | null;
  minimumBuildNumber?: string | null;
  percentage?: number | null;
  /** Optional rollout reference for deterministic bucketing. */
  rolloutId?: string | null;
}

export interface FeatureFlagRule {
  id: string;
  description: string;
  priority: number;
  conditions: FeatureTargetingRules;
  value: unknown;
}

export interface FeatureFlagRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  key: string;
  name: string;
  description: string;
  type: "boolean" | "string" | "integer" | "number" | "json";
  defaultValue: unknown;
  rules: FeatureFlagRule[];
  rollout: FeatureTargetingRules;
  enabled: boolean;
  archived: boolean;
  activationAt: string | null;
  expiresAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface ConfigurationValueRecord {
  key: string;
  value: unknown;
}

export interface ConfigurationSchemaEntry {
  key: string;
  type: "boolean" | "integer" | "number" | "string" | "url" | "array" | "dictionary" | "json";
  description: string;
  required: boolean;
  defaultValue?: unknown;
  enumValues?: string[];
  minimum?: number | null;
  maximum?: number | null;
  maxLength?: number | null;
}

export interface ConfigurationTargetedOverride {
  id: string;
  description: string;
  priority: number;
  conditions: FeatureTargetingRules;
  values: Record<string, unknown>;
}

export interface ConfigurationRevisionRecord {
  schemaVersion: 1;
  applicationId: string;
  environment: APEnvironment;
  revision: number;
  status: "published" | "scheduled" | "rolled_back";
  values: Record<string, unknown>;
  schema: ConfigurationSchemaEntry[];
  overrides: ConfigurationTargetedOverride[];
  publishAt: string | null;
  publishedAt: string;
  publishedBy: string;
  note: string;
  rollbackOf: number | null;
}

export interface ConfigurationDocumentRecord {
  schemaVersion: 1;
  applicationId: string;
  environment: APEnvironment;
  draft: {
    values: Record<string, unknown>;
    schema: ConfigurationSchemaEntry[];
    overrides: ConfigurationTargetedOverride[];
    updatedAt: string;
    updatedBy: string;
  } | null;
  draftRevision: number;
  updatedAt: string;
}

export interface ReleaseChannelRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  key: string;
  name: string;
  description: string;
  builtIn: "production" | "beta" | "nightly" | "internal" | "development" | null;
  enabled: boolean;
  minimumSupportedVersion: string | null;
  minimumBuildNumber: string | null;
  recommendedVersion: string | null;
  requiredCapabilityIds: string[];
  requiredProfileIds: string[];
  groupIds: string[];
  featureFlagOverrides: Record<string, unknown>;
  configurationOverrides: Record<string, unknown>;
  platformSettings: Record<string, Record<string, unknown>>;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface ReleaseMetadataRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  version: string;
  buildNumber: string;
  channelKeys: string[];
  releaseNotes: string;
  updateURL: string | null;
  publishedAt: string;
  publishedBy: string;
}

export interface UpdateRequirementRecord {
  level: "up_to_date" | "available" | "recommended" | "required" | "unsupported_version" | "unsupported_build";
  message: string;
  minimumVersion: string | null;
  minimumBuildNumber: string | null;
  latestVersion: string | null;
  latestBuildNumber: string | null;
  releaseNotes: string | null;
  updateURL: string | null;
  reason: string | null;
}

export interface UpdatePolicyRecord {
  schemaVersion: 1;
  applicationId: string;
  environment: APEnvironment;
  minimumSupportedVersion: string | null;
  minimumBuildNumber: string | null;
  recommendedVersion: string | null;
  latestVersion: string | null;
  latestBuildNumber: string | null;
  releaseNotes: string;
  updateURL: string | null;
  channelPolicies: Record<string, { minimumSupportedVersion?: string | null; recommendedVersion?: string | null; latestVersion?: string | null }>;
  platformPolicies: Record<string, { minimumSupportedVersion?: string | null; minimumBuildNumber?: string | null; latestVersion?: string | null; updateURL?: string | null }>;
  forceUpdateBelowVersion: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface RolloutChangeRecord {
  at: string;
  percentage: number;
}

export interface RolloutRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  name: string;
  description: string;
  targetType: "feature" | "configuration" | "release";
  targetKey: string;
  status: "active" | "suspended" | "cancelled" | "completed";
  percentage: number;
  seed: string;
  allowlistInstallations: string[];
  groupIds: string[];
  capabilityIds: string[];
  platforms: string[];
  minimumAppVersion: string | null;
  maximumAppVersion: string | null;
  startAt: string | null;
  endAt: string | null;
  scheduledChanges: RolloutChangeRecord[];
  preserveAssignments: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface MaintenancePolicyRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment | null;
  name: string;
  reason: string;
  message: string;
  supportURL: string | null;
  platforms: string[];
  channelKeys: string[];
  versions: string[];
  startsAt: string | null;
  expectedEndAt: string | null;
  restrictedAccess: boolean;
  allowedProfileIds: string[];
  allowedInstallationIds: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface EmergencyPolicyRecord {
  schemaVersion: 1;
  applicationId: string;
  environment: APEnvironment;
  suspendRedemptions: boolean;
  suspendAccessRequests: boolean;
  revokeAuthorizations: boolean;
  revocationCutoffAt: string | null;
  reason: string;
  updatedAt: string;
  updatedBy: string;
}

export interface AnnouncementRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  title: string;
  message: string;
  priority: "low" | "normal" | "high" | "critical";
  kind: "general" | "maintenance" | "release" | "security" | "developer";
  activationAt: string | null;
  expiresAt: string | null;
  platforms: string[];
  groupIds: string[];
  channelKeys: string[];
  action: { label: string; url: string } | null;
  dismissalPolicy: "dismissible" | "sticky";
  dismissDurationSeconds: number | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface ScheduleRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  name: string;
  operationType:
    | "code.activate"
    | "code.expire"
    | "policy.activate"
    | "maintenance.window"
    | "feature.activate"
    | "configuration.publish"
    | "rollout.change"
    | "announcement.activate"
    | "capability.grant.expire";
  targetId: string | null;
  runAt: string;
  payload: Record<string, unknown>;
  requiresWorker: boolean;
  status: "pending" | "executed" | "cancelled" | "failed";
  executedAt: string | null;
  result: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface SecurityEventRecord {
  schemaVersion: 1;
  id: string;
  timestamp: string;
  type: string;
  severity: "info" | "low" | "medium" | "high" | "critical";
  applicationId: string | null;
  environment: string | null;
  installationId: string | null;
  actor: string | null;
  message: string;
  metadata: Record<string, string | number | boolean>;
  ipHash: string | null;
}

export interface SecurityPolicyRecord {
  schemaVersion: 1;
  maxInvalidCodeAttemptsPer10Minutes: number;
  invalidSignatureAlertThreshold: number;
  replayAlertThreshold: number;
  failedDeviceVerificationThreshold: number;
  unauthorizedApiAlertThreshold: number;
  requireAdminMFA: boolean;
  sensitiveOperationConfirmation: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface WebhookSubscriptionRecord {
  schemaVersion: 1;
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  secret: string;
  previousSecret: string | null;
  previousSecretExpiresAt: string | null;
  applicationId: string | null;
  description: string;
  disabledReason: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  consecutiveFailures: number;
}

export interface WebhookDeliveryRecord {
  schemaVersion: 1;
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  url: string;
  status: "pending" | "delivered" | "retrying" | "failed" | "blocked";
  attempts: number;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  responseStatus: number | null;
  error: string | null;
  durationMs: number | null;
  payloadBytes: number;
  createdAt: string;
  completedAt: string | null;
}

export interface EventRecord {
  schemaVersion: 1;
  id: string;
  type: string;
  timestamp: string;
  applicationId: string | null;
  environment: string | null;
  payload: Record<string, unknown>;
}

export interface AdministratorRecord {
  schemaVersion: 1;
  username: string;
  role: AdminRole;
  passwordHash: string | null;
  totpEnabled: boolean;
  totpSecret: string | null;
  totpPendingSecret: string | null;
  passwordUpdatedAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface DeviceChallengeRecord {
  schemaVersion: 1;
  id: string;
  applicationId: string;
  environment: APEnvironment;
  installationId: string;
  purpose: string;
  nonce: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface VercelConnectionRecord {
  schemaVersion: 1;
  connected: boolean;
  authMethod: "oauth" | "token" | null;
  accessTokenEncrypted: string | null;
  tokenFingerprint: string | null;
  account: { id: string; username: string; email: string | null; name: string | null } | null;
  scope: { type: "personal" | "team"; id: string | null; slug: string; name: string } | null;
  project: { id: string; name: string } | null;
  blobStore: { id: string; name: string; region: string | null; access: string | null } | null;
  status: "disconnected" | "connected" | "invalid" | "error";
  lastValidatedAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface SetupChecklistRecord {
  schemaVersion: 1;
  credentialsGeneratedAt: string | null;
  storageVerifiedAt: string | null;
  firstApplicationAt: string | null;
  apManagerConfigGeneratedAt: string | null;
  onboardingCompletedAt: string | null;
  updatedAt: string;
}
