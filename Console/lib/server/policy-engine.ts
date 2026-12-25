import crypto from "node:crypto";
import type {
  AccessGroupRecord,
  AnnouncementRecord,
  CapabilityGrantRecord,
  ConfigurationRevisionRecord,
  ConfigurationSchemaEntry,
  ConfigurationTargetedOverride,
  FeatureFlagRecord,
  FeatureTargetingRules,
  MaintenancePolicyRecord,
  ProvisioningProfileRecord,
  ReleaseChannelRecord,
  RolloutRecord,
  UpdatePolicyRecord,
} from "./advanced-models";

// Pure, deterministic evaluation helpers shared by the public API, the admin
// snapshot preview and the test-suite. Keep this file free of I/O.

// MARK: - Versions

export interface ParsedVersion {
  core: number[];
  prerelease: string[];
}

/**
 * Parses a dotted numeric version with an optional prerelease part.
 * Convention (documented in Documentation/UpdatePolicies.md):
 * - core components are non-negative integers separated by dots,
 * - a prerelease follows `-` and is a dot-separated list of identifiers,
 * - build metadata after `+` is ignored,
 * - `1.2` equals `1.2.0`,
 * - any prerelease is lower than the same version without a prerelease.
 */
export function parseVersion(input: string): ParsedVersion | null {
  const trimmed = input.trim().replace(/^v/i, "").split("+")[0];
  if (!trimmed) return null;
  const dash = trimmed.indexOf("-");
  const corePart = dash >= 0 ? trimmed.slice(0, dash) : trimmed;
  const prePart = dash >= 0 ? trimmed.slice(dash + 1) : "";
  if (!/^[0-9]+(\.[0-9]+)*$/.test(corePart)) return null;
  const core = corePart.split(".").map((part) => Number.parseInt(part, 10));
  if (core.some((value) => !Number.isSafeInteger(value))) return null;
  const prerelease = prePart
    .split(".")
    .filter((part) => part.length > 0);
  if (prePart && !/^[0-9A-Za-z.-]+$/.test(prePart)) return null;
  return { core, prerelease };
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a && !b) return left.localeCompare(right);
  if (!a) return -1;
  if (!b) return 1;
  const length = Math.max(a.core.length, b.core.length);
  for (let index = 0; index < length; index += 1) {
    const x = a.core[index] ?? 0;
    const y = b.core[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const preLength = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < preLength; index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^[0-9]+$/.test(x);
    const yNum = /^[0-9]+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (xNum) {
      return -1;
    } else if (yNum) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function compareBuildNumbers(left: string, right: string): number {
  const a = /^[0-9]+$/.test(left.trim());
  const b = /^[0-9]+$/.test(right.trim());
  if (a && b) {
    const x = BigInt(left.trim());
    const y = BigInt(right.trim());
    return x === y ? 0 : x < y ? -1 : 1;
  }
  return left.localeCompare(right);
}

export function isVersionInRange(version: string, minimum: string | null | undefined, maximum: string | null | undefined): boolean {
  if (minimum && compareVersions(version, minimum) < 0) return false;
  if (maximum && compareVersions(version, maximum) > 0) return false;
  return true;
}

// MARK: - Deterministic bucketing

/** Returns a stable bucket in [0, 9999] for an installation within a rollout seed. */
export function stableBucket(seed: string, installationId: string): number {
  const digest = crypto.createHash("sha256").update(`${seed}:${installationId}`, "utf8").digest();
  const value = digest.readUInt32BE(0);
  return value % 10000;
}

export function isInPercentage(seed: string, installationId: string, percentage: number): boolean {
  if (!Number.isFinite(percentage)) return false;
  if (percentage <= 0) return false;
  if (percentage >= 100) return true;
  return stableBucket(seed, installationId) < Math.round(percentage * 100);
}

// MARK: - Targeting

export interface EvaluationContext {
  applicationId: string;
  environment: string;
  installationId: string;
  platform: string | null;
  appVersion: string;
  buildNumber: string;
  accountId: string | null;
  groupIds: string[];
  capabilityIds: string[];
  profileIds: string[];
  channelKey: string | null;
  now: Date;
}

export type RolloutLookup = (id: string) => RolloutRecord | null;

export function matchesTargeting(
  rules: FeatureTargetingRules,
  context: EvaluationContext,
  rollouts?: RolloutLookup
): boolean {
  if (rules.environments && rules.environments.length > 0 && !rules.environments.includes(context.environment as never)) {
    return false;
  }
  if (rules.platforms && rules.platforms.length > 0) {
    if (!context.platform || !rules.platforms.map((item) => item.toLowerCase()).includes(context.platform.toLowerCase())) {
      return false;
    }
  }
  if (rules.groupIds && rules.groupIds.length > 0) {
    if (!rules.groupIds.some((id) => context.groupIds.includes(id))) return false;
  }
  if (rules.capabilityIds && rules.capabilityIds.length > 0) {
    if (!rules.capabilityIds.some((id) => context.capabilityIds.includes(id))) return false;
  }
  if (rules.profileIds && rules.profileIds.length > 0) {
    if (!rules.profileIds.some((id) => context.profileIds.includes(id))) return false;
  }
  if (rules.channelIds && rules.channelIds.length > 0) {
    if (!context.channelKey || !rules.channelIds.includes(context.channelKey)) return false;
  }
  if (rules.installationIds && rules.installationIds.length > 0) {
    if (!rules.installationIds.includes(context.installationId)) return false;
  }
  if (rules.minimumAppVersion && compareVersions(context.appVersion, rules.minimumAppVersion) < 0) return false;
  if (rules.maximumAppVersion && compareVersions(context.appVersion, rules.maximumAppVersion) > 0) return false;
  if (rules.minimumBuildNumber && compareBuildNumbers(context.buildNumber, rules.minimumBuildNumber) < 0) return false;
  if (rules.percentage !== undefined && rules.percentage !== null) {
    if (!isInPercentage(`targeting:${context.applicationId}`, context.installationId, rules.percentage)) return false;
  }
  if (rules.rolloutId) {
    if (!rollouts) return false;
    const rollout = rollouts(rules.rolloutId);
    if (!rollout) return false;
    if (!isAssignedToRollout(rollout, context, rollouts)) return false;
  }
  return true;
}

// MARK: - Rollouts

export function effectiveRolloutPercentage(rollout: RolloutRecord, now: Date): number {
  if (rollout.scheduledChanges.length === 0) return rollout.percentage;
  const due = rollout.scheduledChanges
    .filter((change) => new Date(change.at).getTime() <= now.getTime())
    .sort((a, b) => a.at.localeCompare(b.at));
  if (due.length === 0) return rollout.percentage;
  return due[due.length - 1].percentage;
}

export function rolloutStateAt(rollout: RolloutRecord, now: Date): RolloutRecord["status"] {
  if (rollout.status === "suspended" || rollout.status === "cancelled") return rollout.status;
  if (rollout.endAt && new Date(rollout.endAt).getTime() <= now.getTime()) return "completed";
  if (rollout.status === "completed") return "completed";
  return "active";
}

export function isAssignedToRollout(
  rollout: RolloutRecord,
  context: EvaluationContext,
  rollouts?: RolloutLookup
): boolean {
  const now = context.now;
  const state = rolloutStateAt(rollout, now);
  if (state !== "active") return false;
  if (rollout.startAt && new Date(rollout.startAt).getTime() > now.getTime()) return false;
  if (rollout.endAt && new Date(rollout.endAt).getTime() <= now.getTime()) return false;
  if (rollout.allowlistInstallations.includes(context.installationId)) return true;
  if (rollout.platforms.length > 0) {
    if (!context.platform || !rollout.platforms.map((item) => item.toLowerCase()).includes(context.platform.toLowerCase())) {
      return false;
    }
  }
  if (rollout.groupIds.length > 0 && !rollout.groupIds.some((id) => context.groupIds.includes(id))) return false;
  if (rollout.capabilityIds.length > 0 && !rollout.capabilityIds.some((id) => context.capabilityIds.includes(id))) return false;
  if (rollout.minimumAppVersion && compareVersions(context.appVersion, rollout.minimumAppVersion) < 0) return false;
  if (rollout.maximumAppVersion && compareVersions(context.appVersion, rollout.maximumAppVersion) > 0) return false;
  if (rollouts && rollout.groupIds.length === 0 && rollout.capabilityIds.length === 0) {
    // No indirect conditions; nothing else to check.
  }
  const percentage = effectiveRolloutPercentage(rollout, now);
  return isInPercentage(rollout.seed, context.installationId, percentage);
}

// MARK: - Profiles

export interface ProfileResolution {
  applicable: ProvisioningProfileRecord[];
  deniedBy: string | null;
  effective: {
    accessDurationSeconds: number | null;
    sessionDurationSeconds: number | null;
    deviceBindingRequired: boolean;
    proofOfPossessionRequired: boolean;
    allowOfflineAuthorization: boolean;
    maximumOfflineDurationSeconds: number | null;
    minimumAppVersion: string | null;
    maximumAppVersion: string | null;
    minimumBuildNumber: string | null;
    groupIds: string[];
    capabilityGrants: string[];
    capabilityDenies: string[];
  };
}

export function isProfileActive(profile: ProvisioningProfileRecord, environment: string, now: Date, appVersion?: string, buildNumber?: string): boolean {
  if (!profile.enabled || profile.archived) return false;
  if (!profile.environments.includes(environment as never)) return false;
  if (profile.activationAt && new Date(profile.activationAt).getTime() > now.getTime()) return false;
  if (profile.expiresAt && new Date(profile.expiresAt).getTime() <= now.getTime()) return false;
  if (appVersion) {
    if (profile.minimumAppVersion && compareVersions(appVersion, profile.minimumAppVersion) < 0) return false;
    if (profile.maximumAppVersion && compareVersions(appVersion, profile.maximumAppVersion) > 0) return false;
  }
  if (buildNumber && profile.minimumBuildNumber && compareBuildNumbers(buildNumber, profile.minimumBuildNumber) < 0) return false;
  return true;
}

/**
 * Deterministic profile precedence: higher `precedence` wins; equal precedence
 * is ordered by profile id (ascending). Explicit capability denies always win
 * over grants. Version restrictions that fail exclude a profile and are
 * reported through `excludedProfileIds`.
 */
export function resolveProfiles(
  profiles: ProvisioningProfileRecord[],
  assignedProfileIds: string[],
  options: { environment: string; now: Date; appVersion: string; buildNumber: string; excludedProfileIds?: string[] }
): ProfileResolution {
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const applicable: ProvisioningProfileRecord[] = [];
  for (const id of new Set(assignedProfileIds)) {
    const profile = byId.get(id);
    if (!profile) continue;
    if (isProfileActive(profile, options.environment, options.now)) {
      if (
        (profile.minimumAppVersion && compareVersions(options.appVersion, profile.minimumAppVersion) < 0) ||
        (profile.maximumAppVersion && compareVersions(options.appVersion, profile.maximumAppVersion) > 0) ||
        (profile.minimumBuildNumber && compareBuildNumbers(options.buildNumber, profile.minimumBuildNumber) < 0)
      ) {
        options.excludedProfileIds?.push(profile.id);
        continue;
      }
      applicable.push(profile);
    } else {
      options.excludedProfileIds?.push(profile.id);
    }
  }
  applicable.sort((a, b) => b.precedence - a.precedence || a.id.localeCompare(b.id));
  const top = applicable[0] ?? null;
  const pick = <T>(getter: (profile: ProvisioningProfileRecord) => T | null): T | null => {
    for (const profile of applicable) {
      const value = getter(profile);
      if (value !== null) return value;
    }
    return null;
  };
  const grants = new Set<string>();
  const denies = new Set<string>();
  const groupIds = new Set<string>();
  for (const profile of applicable) {
    profile.capabilityGrants.forEach((id) => grants.add(id));
    profile.capabilityDenies.forEach((id) => denies.add(id));
    profile.groupIds.forEach((id) => groupIds.add(id));
  }
  return {
    applicable,
    deniedBy: null,
    effective: {
      accessDurationSeconds: top?.accessDurationSeconds ?? pick((profile) => profile.accessDurationSeconds),
      sessionDurationSeconds: pick((profile) => profile.sessionDurationSeconds),
      deviceBindingRequired: applicable.some((profile) => profile.deviceBindingRequired),
      proofOfPossessionRequired: applicable.some((profile) => profile.proofOfPossessionRequired),
      allowOfflineAuthorization: applicable.every((profile) => profile.allowOfflineAuthorization),
      maximumOfflineDurationSeconds: pick((profile) => profile.maximumOfflineDurationSeconds),
      minimumAppVersion: pick((profile) => profile.minimumAppVersion),
      maximumAppVersion: pick((profile) => profile.maximumAppVersion),
      minimumBuildNumber: pick((profile) => profile.minimumBuildNumber),
      groupIds: Array.from(groupIds),
      capabilityGrants: Array.from(grants),
      capabilityDenies: Array.from(denies),
    },
  };
}

// MARK: - Groups

export function activeGroupIds(
  groups: AccessGroupRecord[],
  memberships: { groupId: string; status: string; expiresAt: string | null }[],
  now: Date
): string[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const ids = new Set<string>();
  for (const membership of memberships) {
    if (membership.status !== "active") continue;
    if (membership.expiresAt && new Date(membership.expiresAt).getTime() <= now.getTime()) continue;
    const group = byId.get(membership.groupId);
    if (!group || group.archived) continue;
    ids.add(group.id);
  }
  return Array.from(ids).sort();
}

// MARK: - Capabilities

export interface CapabilityEvaluation {
  capabilityId: string;
  status: "granted" | "denied" | "expired" | "not_granted";
  sources: string[];
  expiresAt: string | null;
  reason: string | null;
}

export interface CapabilityEvaluationInput {
  grants: CapabilityGrantRecord[];
  profiles: ProvisioningProfileRecord[];
  groups: AccessGroupRecord[];
  groupIds: string[];
  profileIds: string[];
  environment: string;
  now: Date;
}

/**
 * Explicit deny always wins. Denies come from capability policy records
 * (`denied: true`), group restrictions and profile capability denies.
 */
export function evaluateCapabilities(input: CapabilityEvaluationInput): Record<string, CapabilityEvaluation> {
  const now = input.now.getTime();
  const result: Record<string, CapabilityEvaluation> = {};
  const groupById = new Map(input.groups.map((group) => [group.id, group]));
  const profileById = new Map(input.profiles.map((profile) => [profile.id, profile]));

  const denySources = new Map<string, string[]>();
  const addDeny = (capabilityId: string, source: string) => {
    const current = denySources.get(capabilityId) ?? [];
    current.push(source);
    denySources.set(capabilityId, current);
  };

  for (const grant of input.grants) {
    if (grant.denied) addDeny(grant.capabilityId, `policy:${grant.id}`);
  }
  for (const groupId of input.groupIds) {
    const group = groupById.get(groupId);
    if (!group) continue;
    for (const denied of group.restrictions.deniedCapabilities ?? []) addDeny(denied, `group:${group.id}`);
  }
  for (const profileId of input.profileIds) {
    const profile = profileById.get(profileId);
    if (!profile) continue;
    for (const denied of profile.capabilityDenies) addDeny(denied, `profile:${profile.id}`);
  }

  const seed = (capabilityId: string, source: string, expiresAt: string | null, denied: boolean) => {
    const deniedBy = denySources.get(capabilityId);
    if (deniedBy && deniedBy.length > 0) {
      result[capabilityId] = {
        capabilityId,
        status: "denied",
        sources: Array.from(new Set([...(result[capabilityId]?.sources ?? []), source, ...deniedBy])),
        expiresAt,
        reason: "explicit_deny",
      };
      return;
    }
    const existing = result[capabilityId];
    if (existing && existing.status === "granted") return;
    if (expiresAt && new Date(expiresAt).getTime() <= now) {
      result[capabilityId] = {
        capabilityId,
        status: existing?.status === "expired" ? "expired" : "expired",
        sources: Array.from(new Set([...(existing?.sources ?? []), source])),
        expiresAt,
        reason: "expired",
      };
      return;
    }
    result[capabilityId] = { capabilityId, status: "granted", sources: [source], expiresAt, reason: null };
    void denied;
  };

  for (const grant of input.grants) {
    if (grant.environment && grant.environment !== input.environment) continue;
    seed(grant.capabilityId, `direct:${grant.source}:${grant.id}`, grant.expiresAt ?? null, Boolean(grant.denied));
  }
  for (const groupId of input.groupIds) {
    const group = groupById.get(groupId);
    if (!group) continue;
    if (!group.environments.includes(input.environment as never)) continue;
    for (const capabilityId of group.capabilities) seed(capabilityId, `group:${group.id}`, null, false);
  }
  for (const profileId of input.profileIds) {
    const profile = profileById.get(profileId);
    if (!profile) continue;
    for (const capabilityId of profile.capabilityGrants) seed(capabilityId, `profile:${profile.id}`, null, false);
  }

  // Denies for capabilities that were never granted must still report as denied.
  for (const [capabilityId, sources] of denySources) {
    if (!result[capabilityId]) {
      result[capabilityId] = { capabilityId, status: "denied", sources: Array.from(new Set(sources)), expiresAt: null, reason: "explicit_deny" };
    }
  }
  return result;
}

// MARK: - Feature flags

export type FeatureValueType = FeatureFlagRecord["type"];

export function isValueOfType(type: FeatureValueType, value: unknown): boolean {
  switch (type) {
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "json":
      return value !== undefined && (typeof value === "object" || typeof value === "string" || typeof value === "number" || typeof value === "boolean");
    default:
      return false;
  }
}

export interface EvaluatedFlag {
  key: string;
  value: unknown;
  type: FeatureValueType;
  source: "default" | "flag_default" | "rule" | "channel_override" | "fallback";
  revision: number | null;
  reason: string | null;
}

/**
 * Feature flag evaluation:
 * 1. Flag missing, archived, disabled, before activation or after expiry -> caller default
 *    (server-side snapshots use the flag's developer-defined default value).
 * 2. Matching rules are tried by priority descending; the first rule whose targeting
 *    conditions match supplies the value.
 * 3. Otherwise the flag default value is used.
 * A malformed value falls back to the caller default. Flags never grant capabilities.
 */
export function evaluateFlag(
  flag: FeatureFlagRecord | null,
  context: EvaluationContext,
  options: { callerDefault: unknown; channelOverrides?: Record<string, unknown>; rollouts?: RolloutLookup }
): EvaluatedFlag {
  if (!flag || flag.archived || !flag.enabled) {
    return { key: flag?.key ?? "", value: options.callerDefault, type: flag?.type ?? "boolean", source: "default", revision: flag?.revision ?? null, reason: !flag ? "missing_flag" : flag.archived ? "archived_flag" : "disabled_flag" };
  }
  if (flag.activationAt && new Date(flag.activationAt).getTime() > context.now.getTime()) {
    return { key: flag.key, value: options.callerDefault, type: flag.type, source: "default", revision: flag.revision, reason: "not_yet_active" };
  }
  if (flag.expiresAt && new Date(flag.expiresAt).getTime() <= context.now.getTime()) {
    return { key: flag.key, value: options.callerDefault, type: flag.type, source: "default", revision: flag.revision, reason: "expired_flag" };
  }
  if (!matchesTargeting(flag.rollout, context, options.rollouts)) {
    return { key: flag.key, value: options.callerDefault, type: flag.type, source: "default", revision: flag.revision, reason: "rollout_excluded" };
  }
  if (options.channelOverrides && context.channelKey && Object.prototype.hasOwnProperty.call(options.channelOverrides, flag.key)) {
    const override = options.channelOverrides[flag.key];
    if (isValueOfType(flag.type, override)) {
      return { key: flag.key, value: override, type: flag.type, source: "channel_override", revision: flag.revision, reason: null };
    }
  }
  const rules = [...flag.rules].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  for (const rule of rules) {
    if (!matchesTargeting(rule.conditions, context, options.rollouts)) continue;
    if (!isValueOfType(flag.type, rule.value)) {
      return { key: flag.key, value: options.callerDefault, type: flag.type, source: "fallback", revision: flag.revision, reason: "malformed_rule_value" };
    }
    return { key: flag.key, value: rule.value, type: flag.type, source: "rule", revision: flag.revision, reason: null };
  }
  if (!isValueOfType(flag.type, flag.defaultValue)) {
    return { key: flag.key, value: options.callerDefault, type: flag.type, source: "fallback", revision: flag.revision, reason: "malformed_default_value" };
  }
  return { key: flag.key, value: flag.defaultValue, type: flag.type, source: "flag_default", revision: flag.revision, reason: null };
}

// MARK: - Remote configuration

const FORBIDDEN_CONFIG_KEY = /(^|[._-])(secret|password|passwd|private[_-]?key|signing[_-]?key|api[_-]?key|admin[_-]?token|access[_-]?token|credential|credentials|authorization)([._-]|$)/i;
const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export function validateConfigurationValue(entry: ConfigurationSchemaEntry, value: unknown): string | null {
  const typeError = (): string | null => {
    switch (entry.type) {
      case "boolean":
        return typeof value === "boolean" ? null : "must be a boolean";
      case "integer":
        return typeof value === "number" && Number.isInteger(value) ? null : "must be an integer";
      case "number":
        return typeof value === "number" && Number.isFinite(value) ? null : "must be a finite number";
      case "string":
        return typeof value === "string" ? null : "must be a string";
      case "url": {
        if (typeof value !== "string") return "must be a URL string";
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "must use http or https";
          return null;
        } catch {
          return "must be a valid URL";
        }
      }
      case "array":
        return Array.isArray(value) ? null : "must be an array";
      case "dictionary":
        return typeof value === "object" && value !== null && !Array.isArray(value) ? null : "must be an object";
      case "json":
        return JSON.stringify(value) !== undefined ? null : "must be JSON-serializable";
      default:
        return "has an unsupported schema type";
    }
  };
  const base = typeError();
  if (base) return base;
  if (entry.enumValues && entry.enumValues.length > 0) {
    if (typeof value !== "string" || !entry.enumValues.includes(value)) return "must be one of the allowed values";
  }
  if (typeof value === "number") {
    if (entry.minimum !== null && entry.minimum !== undefined && value < entry.minimum) return `must be at least ${entry.minimum}`;
    if (entry.maximum !== null && entry.maximum !== undefined && value > entry.maximum) return `must be at most ${entry.maximum}`;
  }
  if (typeof value === "string") {
    if (entry.maxLength !== null && entry.maxLength !== undefined && value.length > entry.maxLength) return `must be at most ${entry.maxLength} characters`;
    if (PEM_BLOCK.test(value)) return "must not contain private key material";
  }
  return null;
}

export interface ConfigurationValidationResult {
  valid: boolean;
  errors: { key: string; message: string }[];
}

export function validateConfiguration(
  values: Record<string, unknown>,
  schema: ConfigurationSchemaEntry[],
  overrides: ConfigurationTargetedOverride[] = []
): ConfigurationValidationResult {
  const errors: { key: string; message: string }[] = [];
  const schemaByKey = new Map<string, ConfigurationSchemaEntry>();
  for (const entry of schema) {
    if (schemaByKey.has(entry.key)) {
      errors.push({ key: entry.key, message: "schema defines this key more than once" });
      continue;
    }
    if (FORBIDDEN_CONFIG_KEY.test(entry.key)) {
      errors.push({ key: entry.key, message: "remote configuration must not distribute credentials or secrets" });
    }
    schemaByKey.set(entry.key, entry);
  }
  const checkKey = (key: string, value: unknown, contextLabel: string) => {
    if (FORBIDDEN_CONFIG_KEY.test(key)) {
      errors.push({ key, message: `${contextLabel} must not store credentials or secrets` });
      return;
    }
    if (typeof value === "string" && PEM_BLOCK.test(value)) {
      errors.push({ key, message: `${contextLabel} must not contain private key material` });
      return;
    }
    const entry = schemaByKey.get(key);
    if (!entry) {
      errors.push({ key, message: `${contextLabel} has no schema definition` });
      return;
    }
    const message = validateConfigurationValue(entry, value);
    if (message) errors.push({ key, message: `${contextLabel} ${message}` });
  };
  for (const [key, value] of Object.entries(values)) checkKey(key, value, "value");
  for (const entry of schema) {
    if (entry.required && !Object.prototype.hasOwnProperty.call(values, entry.key) && entry.defaultValue === undefined) {
      errors.push({ key: entry.key, message: "required value is missing" });
    }
  }
  for (const override of overrides) {
    for (const [key, value] of Object.entries(override.values)) checkKey(key, value, `override ${override.id}`);
  }
  return { valid: errors.length === 0, errors };
}

export function resolveConfigurationValues(
  revision: ConfigurationRevisionRecord | null,
  schema: ConfigurationSchemaEntry[],
  overrides: ConfigurationTargetedOverride[],
  context: EvaluationContext,
  options: { rollouts?: RolloutLookup } = {}
): { values: Record<string, unknown>; sources: Record<string, string>; revision: number | null; missing: string[] } {
  const values: Record<string, unknown> = {};
  const sources: Record<string, string> = {};
  for (const entry of schema) {
    if (entry.defaultValue !== undefined) {
      values[entry.key] = entry.defaultValue;
      sources[entry.key] = "schema_default";
    }
  }
  if (revision) {
    for (const [key, value] of Object.entries(revision.values)) {
      values[key] = value;
      sources[key] = "revision";
    }
  }
  const sorted = [...overrides].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  for (const override of sorted) {
    if (!matchesTargeting(override.conditions, context, options.rollouts)) continue;
    for (const [key, value] of Object.entries(override.values)) {
      if (!Object.prototype.hasOwnProperty.call(sources, key) || sources[key] !== "override") {
        // First matching override for a key wins because overrides are priority-sorted.
        values[key] = value;
        sources[key] = "override";
      } else if (sources[key] === "override") {
        continue;
      }
    }
  }
  const missing = schema
    .filter((entry) => entry.required && !Object.prototype.hasOwnProperty.call(values, entry.key))
    .map((entry) => entry.key);
  return { values, sources, revision: revision?.revision ?? null, missing };
}

// MARK: - Effective time-based state

export function isWithinWindow(startsAt: string | null, endsAt: string | null, now: Date): boolean {
  if (startsAt && new Date(startsAt).getTime() > now.getTime()) return false;
  if (endsAt && new Date(endsAt).getTime() <= now.getTime()) return false;
  return true;
}

export interface EffectiveMaintenance {
  active: boolean;
  policies: MaintenancePolicyRecord[];
  message: string | null;
  reason: string | null;
  supportURL: string | null;
  expectedEndAt: string | null;
  restrictedAccess: boolean;
  allowedProfileIds: string[];
  allowedInstallationIds: string[];
}

export function evaluateMaintenance(
  policies: MaintenancePolicyRecord[],
  context: { environment: string; platform: string | null; appVersion: string; channelKey: string | null; now: Date; profileIds: string[]; installationId: string }
): EffectiveMaintenance {
  const active = policies.filter((policy) => {
    if (!policy.enabled) return false;
    if (policy.environment && policy.environment !== context.environment) return false;
    if (!isWithinWindow(policy.startsAt, policy.expectedEndAt, context.now)) return false;
    if (policy.platforms.length > 0) {
      if (!context.platform || !policy.platforms.map((item) => item.toLowerCase()).includes(context.platform.toLowerCase())) return false;
    }
    if (policy.channelKeys.length > 0 && (!context.channelKey || !policy.channelKeys.includes(context.channelKey))) return false;
    if (policy.versions.length > 0 && !policy.versions.includes(context.appVersion)) return false;
    return true;
  });
  if (active.length === 0) {
    return { active: false, policies: [], message: null, reason: null, supportURL: null, expectedEndAt: null, restrictedAccess: false, allowedProfileIds: [], allowedInstallationIds: [] };
  }
  const first = active[0];
  const allowedProfileIds = Array.from(new Set(active.flatMap((policy) => policy.allowedProfileIds)));
  const allowedInstallationIds = Array.from(new Set(active.flatMap((policy) => policy.allowedInstallationIds)));
  const restrictedAccess = active.some((policy) => policy.restrictedAccess);
  const allowedForTarget =
    restrictedAccess &&
    (context.profileIds.some((id) => allowedProfileIds.includes(id)) || allowedInstallationIds.includes(context.installationId));
  return {
    active: !allowedForTarget,
    policies: active,
    message: first.message || null,
    reason: first.reason || null,
    supportURL: first.supportURL,
    expectedEndAt: first.expectedEndAt,
    restrictedAccess,
    allowedProfileIds,
    allowedInstallationIds,
  };
}

export function announcementStateAt(record: AnnouncementRecord, now: Date): "active" | "scheduled" | "expired" | "archived" {
  if (record.archived) return "archived";
  if (record.expiresAt && new Date(record.expiresAt).getTime() <= now.getTime()) return "expired";
  if (record.activationAt && new Date(record.activationAt).getTime() > now.getTime()) return "scheduled";
  return "active";
}

export function evaluateAnnouncements(
  announcements: AnnouncementRecord[],
  context: { environment: string; platform: string | null; groupIds: string[]; channelKey: string | null; now: Date }
): AnnouncementRecord[] {
  const rank: Record<AnnouncementRecord["priority"], number> = { critical: 4, high: 3, normal: 2, low: 1 };
  return announcements
    .filter((record) => {
      if (announcementStateAt(record, context.now) !== "active") return false;
      if (record.environment !== context.environment) return false;
      if (record.platforms.length > 0) {
        if (!context.platform || !record.platforms.map((item) => item.toLowerCase()).includes(context.platform.toLowerCase())) return false;
      }
      if (record.groupIds.length > 0 && !record.groupIds.some((id) => context.groupIds.includes(id))) return false;
      if (record.channelKeys.length > 0 && (!context.channelKey || !record.channelKeys.includes(context.channelKey))) return false;
      return true;
    })
    .sort((a, b) => rank[b.priority] - rank[a.priority] || b.createdAt.localeCompare(a.createdAt));
}

// MARK: - Release channels

export function resolveReleaseChannel(
  channels: ReleaseChannelRecord[],
  context: { environment: string; now: Date; appVersion: string; buildNumber: string; capabilityIds: string[]; profileIds: string[]; groupIds: string[]; requestedChannelKey: string | null }
): { channel: ReleaseChannelRecord | null; eligible: boolean; reason: string | null } {
  const enabled = channels.filter((channel) => channel.enabled && !channel.archived);
  let channel: ReleaseChannelRecord | null = null;
  if (context.requestedChannelKey) {
    channel = enabled.find((item) => item.key === context.requestedChannelKey) ?? null;
    if (!channel) return { channel: null, eligible: false, reason: "unknown_or_disabled_channel" };
  } else {
    channel = enabled.find((item) => item.key === "production") ?? enabled[0] ?? null;
  }
  if (!channel) return { channel: null, eligible: false, reason: "no_channel_configured" };
  if (channel.requiredCapabilityIds.length > 0 && !channel.requiredCapabilityIds.some((id) => context.capabilityIds.includes(id))) {
    return { channel, eligible: false, reason: "missing_required_capability" };
  }
  if (channel.requiredProfileIds.length > 0 && !channel.requiredProfileIds.some((id) => context.profileIds.includes(id))) {
    return { channel, eligible: false, reason: "missing_required_profile" };
  }
  if (channel.groupIds.length > 0 && !channel.groupIds.some((id) => context.groupIds.includes(id))) {
    return { channel, eligible: false, reason: "missing_required_group" };
  }
  if (channel.minimumSupportedVersion && compareVersions(context.appVersion, channel.minimumSupportedVersion) < 0) {
    return { channel, eligible: false, reason: "version_below_channel_minimum" };
  }
  return { channel, eligible: true, reason: null };
}

// MARK: - Updates

export function evaluateUpdateRequirement(
  policy: UpdatePolicyRecord | null,
  context: { appVersion: string; buildNumber: string; platform: string | null; channelKey: string | null }
): import("./advanced-models").UpdateRequirementRecord {
  if (!policy) {
    return {
      level: "up_to_date",
      message: "No update policy is configured.",
      minimumVersion: null,
      minimumBuildNumber: null,
      latestVersion: null,
      latestBuildNumber: null,
      releaseNotes: null,
      updateURL: null,
      reason: null,
    };
  }
  const platformKey = context.platform?.toLowerCase() ?? "";
  const platformPolicy = platformKey ? policy.platformPolicies[platformKey] : undefined;
  const channelPolicy = context.channelKey ? policy.channelPolicies[context.channelKey] : undefined;
  const minimumVersion = platformPolicy?.minimumSupportedVersion ?? channelPolicy?.minimumSupportedVersion ?? policy.minimumSupportedVersion;
  const minimumBuild = platformPolicy?.minimumBuildNumber ?? policy.minimumBuildNumber;
  const latestVersion = platformPolicy?.latestVersion ?? channelPolicy?.latestVersion ?? policy.latestVersion;
  const updateURL = platformPolicy?.updateURL ?? policy.updateURL;
  const recommended = channelPolicy?.recommendedVersion ?? policy.recommendedVersion;

  const base = {
    minimumVersion,
    minimumBuildNumber: minimumBuild,
    latestVersion,
    latestBuildNumber: policy.latestBuildNumber,
    releaseNotes: policy.releaseNotes || null,
    updateURL,
  };
  const versionBelowMinimum = Boolean(minimumVersion && compareVersions(context.appVersion, minimumVersion) < 0);
  const buildBelowMinimum = Boolean(minimumBuild && compareBuildNumbers(context.buildNumber, minimumBuild) < 0);
  if (versionBelowMinimum) {
    return { ...base, level: "unsupported_version", message: "This application version is no longer supported.", reason: "below_minimum_supported_version" };
  }
  if (buildBelowMinimum) {
    return { ...base, level: "unsupported_build", message: "This application build is no longer supported.", reason: "below_minimum_build_number" };
  }
  const belowForced = Boolean(policy.forceUpdateBelowVersion && compareVersions(context.appVersion, policy.forceUpdateBelowVersion) < 0);
  if (belowForced) {
    return { ...base, level: "required", message: "A required update is available.", reason: "below_forced_update_version" };
  }
  if (latestVersion && compareVersions(context.appVersion, latestVersion) < 0) {
    const belowRecommended = Boolean(recommended && compareVersions(context.appVersion, recommended) < 0);
    if (belowRecommended) {
      return { ...base, level: "recommended", message: "A recommended update is available.", reason: "below_recommended_version" };
    }
    return { ...base, level: "available", message: "An update is available.", reason: "newer_version_available" };
  }
  return { ...base, level: "up_to_date", message: "The application is up to date.", reason: null };
}
