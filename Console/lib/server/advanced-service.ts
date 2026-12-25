import crypto from "node:crypto";
import type { APEnvironment } from "../../types/contracts";
import { ENVIRONMENTS } from "../../types/contracts";
import type { ServerConfig } from "../env";
import { DEFAULT_GENERATOR_OPTIONS, validateGeneratorOptions } from "../code-format";
import { constantTimeEqual, randomId, randomToken, sha256Hex } from "./crypto";
import { ApiError, ConflictError, NotFoundError, StorageFailureError, ValidationError } from "./errors";
import { AdvancedResourceStore } from "./advanced-store";
import type {
  CapabilityGrantSource,
  AccessGroupMembershipRecord,
  AccessGroupRecord,
  AccessRequestConfigurationRecord,
  AccessRequestRecord,
  AnnouncementRecord,
  CapabilityGrantRecord,
  CapabilityRecord,
  CodeCampaignRecord,
  CodeTemplateRecord,
  EmergencyPolicyRecord,
  MaintenancePolicyRecord,
  ProvisioningProfileAssignmentRecord,
  ProvisioningProfileRecord,
  ScheduleRecord,
  SecurityEventRecord,
} from "./advanced-models";
import { entitlementsFromCode, entitlementsFromSession, findActiveSession, loadEmergencyPolicy, loadMaintenancePolicies, isMaintenanceActiveFor } from "./entitlements";
import { parseVersion, resolveProfiles, evaluateMaintenance } from "./policy-engine";
import { isEnvironment } from "./signing";
import { signAuthorizationToken } from "./signing";
import { parsePublicContext, sourceLabel, type ProvisioningService } from "./service";
import { parseCodeCreateOptions, requireRecord, toCodeView, type CodeCreateMetadata } from "./repositories";
import { buildAlphabet, formatCode } from "../code-format";
import { assertSafeSegment, type BlobStorageManager } from "./storage";
import type { CodeRecord, SessionRecord } from "./models";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const CAPABILITY_KEY = /^[a-z0-9][a-z0-9._-]{1,63}$/;

export const EXAMPLE_PROFILE_NAMES = [
  "Internal Development",
  "Public Beta",
  "Early Access",
  "Administrator",
  "Quality Assurance",
  "Temporary Access",
  "Production Access",
] as const;

export function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== "string") throw new ValidationError(`${label} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw new ValidationError(`${label} is required.`);
  if (trimmed.length > max) throw new ValidationError(`${label} must be at most ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) throw new ValidationError(`${label} contains control characters.`);
  return trimmed;
}

export function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ValidationError(`${label} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ValidationError(`${label} must be at most ${max} characters.`);
  return trimmed.length > 0 ? trimmed : null;
}

export function optionalDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ValidationError(`${label} must be an ISO date string.`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ValidationError(`${label} must be a valid ISO date.`);
  return date.toISOString();
}

export function optionalInteger(value: unknown, label: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${label} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function optionalBoolean(value: unknown, label: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") throw new ValidationError(`${label} must be a boolean.`);
  return value;
}

export function identifierList(value: unknown, label: string, maxItems = 100): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new ValidationError(`${label} must be an array of at most ${maxItems} identifiers.`);
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !IDENTIFIER.test(item.trim())) {
      throw new ValidationError(`${label} contains an invalid identifier.`);
    }
    result.push(item.trim());
  }
  return Array.from(new Set(result)).sort();
}

function environmentList(value: unknown, label: string, fallback: APEnvironment[] = []): APEnvironment[] {
  if (value === undefined || value === null) return fallback;
  if (!Array.isArray(value) || value.length === 0) throw new ValidationError(`${label} must be a non-empty array.`);
  const result: APEnvironment[] = [];
  for (const item of value) {
    if (!isEnvironment(item)) throw new ValidationError(`${label} contains an unknown environment.`);
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

function requireEnvironmentValue(value: unknown): APEnvironment {
  if (!isEnvironment(value)) throw new ValidationError("environment must be development, beta, or production.");
  return value;
}

function optionalVersion(value: unknown, label: string): string | null {
  const parsed = optionalText(value, label, 64);
  if (parsed && !parseVersion(parsed)) throw new ValidationError(`${label} must be a dotted numeric version such as 1.2.0 or 1.2.0-beta.1.`);
  return parsed;
}

export class AdvancedService {
  readonly store: AdvancedResourceStore;

  constructor(
    readonly storage: BlobStorageManager,
    readonly config: ServerConfig,
    readonly core: ProvisioningService,
    readonly now: () => Date = () => new Date()
  ) {
    this.store = new AdvancedResourceStore(storage);
  }

  // MARK: - Audit helper

  async audit(action: string, applicationId: string | null, environment: string | null, targetType: string | null, targetId: string | null, actor: string, details: Record<string, string | number | boolean> = {}): Promise<void> {
    await this.core.audit.safeRecord({
      actor: `admin:${actor}`,
      action,
      applicationId,
      environment,
      targetType,
      targetId,
      details,
    });
  }

  // MARK: - Provisioning profiles

  async listProfiles(applicationId: string): Promise<ProvisioningProfileRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<ProvisioningProfileRecord>("profiles", applicationId);
    return records
      .map((record) => record.value)
      .sort((a, b) => b.precedence - a.precedence || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async profileReferences(applicationId: string): Promise<Record<string, { codes: number; groups: number; accessRequests: number; assignments: number }>> {
    const app = await this.core.applications.require(applicationId);
    const profileIds = (await this.listProfiles(applicationId)).map((profile) => profile.id);
    const references: Record<string, { codes: number; groups: number; accessRequests: number; assignments: number }> = {};
    for (const id of profileIds) references[id] = { codes: 0, groups: 0, accessRequests: 0, assignments: 0 };
    const bump = (id: string | undefined, key: keyof (typeof references)[string]) => {
      if (id && references[id]) references[id][key] += 1;
    };
    for (const environment of app.environments) {
      const codes = await this.storage.listJson<CodeRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/codes/`);
      for (const record of codes) for (const id of record.value.profileIds ?? []) bump(id, "codes");
      const requests = await this.storage.listJson<AccessRequestRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/access-requests/`);
      for (const record of requests) for (const id of record.value.profileIds ?? []) bump(id, "accessRequests");
    }
    const groups = await this.store.list<AccessGroupRecord>("groups", applicationId);
    for (const record of groups) for (const id of record.value.profileIds ?? []) bump(id, "groups");
    const assignments = await this.store.list<ProvisioningProfileAssignmentRecord>("profile-assignments", applicationId);
    for (const record of assignments) bump(record.value.profileId, "assignments");
    return references;
  }

  private parseProfileInput(body: Record<string, unknown>, existing?: ProvisioningProfileRecord): Omit<ProvisioningProfileRecord, "schemaVersion" | "id" | "createdAt" | "updatedAt" | "updatedBy" | "revision" | "applicationId"> {
    const appEnvironments = existing ? existing.environments : ENVIRONMENTS;
    const name = body.name !== undefined || !existing ? text(body.name, "name", 1, 100) : existing.name;
    const description = body.description !== undefined ? optionalText(body.description, "description", 2000) ?? "" : existing?.description ?? "";
    const environments = body.environments !== undefined ? environmentList(body.environments, "environments") : existing?.environments ?? [...appEnvironments];
    const precedence = body.precedence !== undefined ? optionalInteger(body.precedence, "precedence", -1000, 1000) ?? 0 : existing?.precedence ?? 0;
    const accessDurationSeconds = body.accessDurationSeconds !== undefined ? optionalInteger(body.accessDurationSeconds, "accessDurationSeconds", 60, 315_360_000) : existing?.accessDurationSeconds ?? null;
    const sessionDurationSeconds = body.sessionDurationSeconds !== undefined ? optionalInteger(body.sessionDurationSeconds, "sessionDurationSeconds", 60, 315_360_000) : existing?.sessionDurationSeconds ?? null;
    const capabilityGrants = body.capabilityGrants !== undefined ? identifierList(body.capabilityGrants, "capabilityGrants") : existing?.capabilityGrants ?? [];
    const capabilityDenies = body.capabilityDenies !== undefined ? identifierList(body.capabilityDenies, "capabilityDenies") : existing?.capabilityDenies ?? [];
    const groupIds = body.groupIds !== undefined ? identifierList(body.groupIds, "groupIds") : existing?.groupIds ?? [];
    const deviceBindingRequired = body.deviceBindingRequired !== undefined ? optionalBoolean(body.deviceBindingRequired, "deviceBindingRequired") ?? false : existing?.deviceBindingRequired ?? false;
    const proofOfPossessionRequired = body.proofOfPossessionRequired !== undefined ? optionalBoolean(body.proofOfPossessionRequired, "proofOfPossessionRequired") ?? false : existing?.proofOfPossessionRequired ?? false;
    const allowOfflineAuthorization = body.allowOfflineAuthorization !== undefined ? optionalBoolean(body.allowOfflineAuthorization, "allowOfflineAuthorization") ?? true : existing?.allowOfflineAuthorization ?? true;
    const maximumOfflineDurationSeconds = body.maximumOfflineDurationSeconds !== undefined ? optionalInteger(body.maximumOfflineDurationSeconds, "maximumOfflineDurationSeconds", 0, 2_592_000) : existing?.maximumOfflineDurationSeconds ?? null;
    const securityRaw = body.securityRequirements !== undefined ? requireRecord(body.securityRequirements, "securityRequirements") : null;
    const minimumIntegrityRaw = securityRaw?.minimumIntegrityLevel ?? existing?.securityRequirements.minimumIntegrityLevel ?? "none";
    if (minimumIntegrityRaw !== "none" && minimumIntegrityRaw !== "attestation" && minimumIntegrityRaw !== "appAttest") {
      throw new ValidationError("securityRequirements.minimumIntegrityLevel must be none, attestation, or appAttest.");
    }
    const securityRequirements = {
      deviceBindingRequired: securityRaw?.deviceBindingRequired !== undefined ? optionalBoolean(securityRaw.deviceBindingRequired, "securityRequirements.deviceBindingRequired") ?? false : deviceBindingRequired,
      proofOfPossessionRequired: securityRaw?.proofOfPossessionRequired !== undefined ? optionalBoolean(securityRaw.proofOfPossessionRequired, "securityRequirements.proofOfPossessionRequired") ?? false : proofOfPossessionRequired,
      allowOfflineAuthorization: securityRaw?.allowOfflineAuthorization !== undefined ? optionalBoolean(securityRaw.allowOfflineAuthorization, "securityRequirements.allowOfflineAuthorization") ?? true : allowOfflineAuthorization,
      minimumIntegrityLevel: minimumIntegrityRaw as "none" | "attestation" | "appAttest",
    };
    const minimumAppVersion = body.minimumAppVersion !== undefined ? optionalVersion(body.minimumAppVersion, "minimumAppVersion") : existing?.minimumAppVersion ?? null;
    const maximumAppVersion = body.maximumAppVersion !== undefined ? optionalVersion(body.maximumAppVersion, "maximumAppVersion") : existing?.maximumAppVersion ?? null;
    const minimumBuildNumber = body.minimumBuildNumber !== undefined ? optionalVersion(body.minimumBuildNumber, "minimumBuildNumber") : existing?.minimumBuildNumber ?? null;
    const activationAt = body.activationAt !== undefined ? optionalDate(body.activationAt, "activationAt") : existing?.activationAt ?? null;
    const expiresAt = body.expiresAt !== undefined ? optionalDate(body.expiresAt, "expiresAt") : existing?.expiresAt ?? null;
    if (activationAt && expiresAt && new Date(expiresAt).getTime() <= new Date(activationAt).getTime()) {
      throw new ValidationError("expiresAt must be after activationAt.");
    }
    if (minimumAppVersion && maximumAppVersion && parseVersion(maximumAppVersion) && parseVersion(minimumAppVersion) && minimumAppVersion.localeCompare(maximumAppVersion) > 0) {
      // Compared precisely below only when both parse.
      const a = parseVersion(minimumAppVersion);
      const b = parseVersion(maximumAppVersion);
      if (a && b) {
        const length = Math.max(a.core.length, b.core.length);
        for (let index = 0; index < length; index += 1) {
          const x = a.core[index] ?? 0;
          const y = b.core[index] ?? 0;
          if (x > y) throw new ValidationError("maximumAppVersion must not be lower than minimumAppVersion.");
          if (x < y) break;
        }
      }
    }
    const enabled = body.enabled !== undefined ? optionalBoolean(body.enabled, "enabled") ?? true : existing?.enabled ?? true;
    const archived = body.archived !== undefined ? optionalBoolean(body.archived, "archived") ?? false : existing?.archived ?? false;
    const builtInExampleRaw = body.builtInExample !== undefined ? optionalText(body.builtInExample, "builtInExample", 64) : existing?.builtInExample ?? null;
    if (builtInExampleRaw && !(EXAMPLE_PROFILE_NAMES as readonly string[]).includes(builtInExampleRaw)) {
      throw new ValidationError("builtInExample must be one of the documented example profile names.");
    }
    return {
      name,
      description,
      environments,
      precedence,
      accessDurationSeconds,
      sessionDurationSeconds,
      capabilityGrants,
      capabilityDenies,
      groupIds,
      deviceBindingRequired,
      proofOfPossessionRequired,
      allowOfflineAuthorization,
      maximumOfflineDurationSeconds,
      securityRequirements,
      minimumAppVersion,
      maximumAppVersion,
      minimumBuildNumber,
      activationAt,
      expiresAt,
      enabled,
      archived,
      builtInExample: builtInExampleRaw,
    };
  }

  async createProfile(applicationId: string, body: unknown, actor: string): Promise<ProvisioningProfileRecord> {
    await this.core.applications.requireActive(applicationId);
    const data = requireRecord(body, "Profile");
    const parsed = this.parseProfileInput(data);
    const now = this.now().toISOString();
    const id = randomId("ap_prof", 8);
    const record: ProvisioningProfileRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      ...parsed,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.store.create("profiles", applicationId, id, record);
    await this.audit("profile.created", applicationId, null, "profile", id, actor, { name: record.name, precedence: record.precedence });
    await this.core.events.emit("policy.updated", { kind: "profile", profileId: id, revision: 1, action: "created" }, { applicationId });
    return record;
  }

  async updateProfile(applicationId: string, profileId: string, patch: unknown, actor: string): Promise<ProvisioningProfileRecord> {
    const data = requireRecord(patch, "Profile update");
    const current = await this.store.require<ProvisioningProfileRecord>("profiles", applicationId, profileId);
    const parsed = this.parseProfileInput(data, current.value);
    let updated!: ProvisioningProfileRecord;
    const result = await this.store.update<ProvisioningProfileRecord>("profiles", applicationId, profileId, (existing, now) => {
      updated = { ...existing, ...parsed, revision: existing.revision + 1, updatedAt: now, updatedBy: actor };
      return updated;
    });
    updated = result.value;
    await this.audit("profile.updated", applicationId, null, "profile", profileId, actor, { revision: updated.revision, enabled: updated.enabled });
    await this.core.events.emit("policy.updated", { kind: "profile", profileId, revision: updated.revision, action: "updated" }, { applicationId });
    return updated;
  }

  async duplicateProfile(applicationId: string, profileId: string, body: unknown, actor: string): Promise<ProvisioningProfileRecord> {
    const data = body === undefined || body === null ? {} : requireRecord(body, "Duplicate profile");
    const source = await this.store.require<ProvisioningProfileRecord>("profiles", applicationId, profileId);
    const name = data.name !== undefined ? text(data.name, "name", 1, 100) : `${source.value.name} copy`.slice(0, 100);
    return this.createProfile(
      applicationId,
      {
        ...source.value,
        name,
        revision: undefined,
        builtInExample: source.value.builtInExample,
        enabled: false,
      },
      actor
    );
  }

  async removeProfile(applicationId: string, profileId: string, actor: string): Promise<void> {
    const references = await this.profileReferences(applicationId);
    const ref = references[profileId];
    if (ref && ref.codes + ref.groups + ref.accessRequests + ref.assignments > 0) {
      throw new ConflictError("The profile is still referenced by codes, groups, access requests or assignments. Archive or disable it instead.", "profile_in_use");
    }
    await this.store.delete("profiles", applicationId, profileId);
    await this.audit("profile.deleted", applicationId, null, "profile", profileId, actor);
  }

  async assignProfile(applicationId: string, body: unknown, actor: string): Promise<ProvisioningProfileAssignmentRecord> {
    const data = requireRecord(body, "Profile assignment");
    const profileId = text(data.profileId, "profileId", 1, 128);
    await this.store.require<ProvisioningProfileRecord>("profiles", applicationId, profileId);
    const targetType = data.targetType;
    if (targetType !== "code" && targetType !== "group" && targetType !== "installation" && targetType !== "access_request") {
      throw new ValidationError("targetType must be code, group, installation, or access_request.");
    }
    const targetId = text(data.targetId, "targetId", 1, 128);
    const environment = data.environment === undefined || data.environment === null ? null : requireEnvironmentValue(data.environment);
    const now = this.now().toISOString();
    const id = randomId("ap_pas", 8);

    if (targetType === "group") {
      const group = await this.store.require<AccessGroupRecord>("groups", applicationId, targetId);
      if (!group.value.profileIds.includes(profileId)) {
        await this.store.update<AccessGroupRecord>("groups", applicationId, targetId, (current, stamp) => ({
          ...current,
          profileIds: [...current.profileIds, profileId].sort(),
          updatedAt: stamp,
          updatedBy: actor,
        }));
      }
    } else if (targetType === "code") {
      const app = await this.core.applications.require(applicationId);
      const envs = environment ? [environment] : app.environments;
      let found = false;
      for (const env of envs) {
        const records = await this.storage.listJson<CodeRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${env}/codes/`);
        const match = records.find((record) => record.value.id === targetId);
        if (match) {
          found = true;
          await this.storage.updateJson<CodeRecord>(this.storage.relative(match.pathname), (current, stamp) => {
            if (!current) return null;
            return { ...current, profileIds: Array.from(new Set([...(current.profileIds ?? []), profileId])).sort(), updatedAt: stamp };
          });
          break;
        }
      }
      if (!found) throw new NotFoundError("The access code was not found.");
    } else if (targetType === "access_request") {
      const app = await this.core.applications.require(applicationId);
      const envs = environment ? [environment] : app.environments;
      let found = false;
      for (const env of envs) {
        try {
          const record = await this.store.require<AccessRequestRecord>("access-requests", applicationId, targetId, env);
          found = true;
          await this.store.update<AccessRequestRecord>("access-requests", applicationId, targetId, (current, stamp) => ({
            ...current,
            profileIds: Array.from(new Set([...current.profileIds, profileId])).sort(),
            updatedAt: stamp,
          }), env);
          void record;
          break;
        } catch {
          // try next environment
        }
      }
      if (!found) throw new NotFoundError("The access request was not found.");
    }
    const record: ProvisioningProfileAssignmentRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      profileId,
      targetType,
      targetId,
      environment,
      assignedAt: now,
      assignedBy: actor,
    };
    await this.store.create("profile-assignments", applicationId, id, record);
    await this.audit("profile.assigned", applicationId, environment, targetType, targetId, actor, { profileId });
    return record;
  }

  async removeProfileAssignment(applicationId: string, assignmentId: string, actor: string): Promise<void> {
    const record = await this.store.require<ProvisioningProfileAssignmentRecord>("profile-assignments", applicationId, assignmentId);
    await this.store.delete("profile-assignments", applicationId, assignmentId);
    if (record.value.targetType === "group") {
      await this.store.update<AccessGroupRecord>("groups", applicationId, record.value.targetId, (current, stamp) => ({
        ...current,
        profileIds: current.profileIds.filter((id) => id !== record.value.profileId),
        updatedAt: stamp,
        updatedBy: actor,
      })).catch(() => undefined);
    }
    await this.audit("profile.assignment_removed", applicationId, record.value.environment, record.value.targetType, record.value.targetId, actor, { profileId: record.value.profileId });
  }

  // MARK: - Access groups

  private parseGroupInput(body: Record<string, unknown>, existing?: AccessGroupRecord): Omit<AccessGroupRecord, "id" | "applicationId" | "createdAt" | "updatedAt" | "updatedBy" | "archived" | "schemaVersion"> {
    const name = body.name !== undefined || !existing ? text(body.name, "name", 1, 100) : existing.name;
    const description = body.description !== undefined ? optionalText(body.description, "description", 2000) ?? "" : existing?.description ?? "";
    const organizationId = body.organizationId !== undefined ? optionalText(body.organizationId, "organizationId", 128) : existing?.organizationId ?? null;
    const environments = body.environments !== undefined ? environmentList(body.environments, "environments") : existing?.environments ?? [...ENVIRONMENTS];
    const capabilities = body.capabilities !== undefined ? identifierList(body.capabilities, "capabilities") : existing?.capabilities ?? [];
    const profileIds = body.profileIds !== undefined ? identifierList(body.profileIds, "profileIds") : existing?.profileIds ?? [];
    const restrictionsRaw = body.restrictions !== undefined ? requireRecord(body.restrictions, "restrictions") : {};
    const restrictions = {
      deviceBindingRequired: restrictionsRaw.deviceBindingRequired !== undefined ? optionalBoolean(restrictionsRaw.deviceBindingRequired, "restrictions.deviceBindingRequired") ?? undefined : existing?.restrictions.deviceBindingRequired,
      allowOfflineAuthorization: restrictionsRaw.allowOfflineAuthorization !== undefined ? optionalBoolean(restrictionsRaw.allowOfflineAuthorization, "restrictions.allowOfflineAuthorization") ?? undefined : existing?.restrictions.allowOfflineAuthorization,
      minimumAppVersion: restrictionsRaw.minimumAppVersion !== undefined ? optionalVersion(restrictionsRaw.minimumAppVersion, "restrictions.minimumAppVersion") : existing?.restrictions.minimumAppVersion ?? null,
      deniedCapabilities: restrictionsRaw.deniedCapabilities !== undefined ? identifierList(restrictionsRaw.deniedCapabilities, "restrictions.deniedCapabilities") : existing?.restrictions.deniedCapabilities ?? [],
    };
    const featureFlagTargets = body.featureFlagTargets !== undefined ? identifierList(body.featureFlagTargets, "featureFlagTargets") : existing?.featureFlagTargets ?? [];
    const configurationTargets = body.configurationTargets !== undefined ? identifierList(body.configurationTargets, "configurationTargets", 50) : existing?.configurationTargets ?? [];
    const releaseChannelId = body.releaseChannelId !== undefined ? optionalText(body.releaseChannelId, "releaseChannelId", 128) : existing?.releaseChannelId ?? null;
    return { name, description, organizationId, environments, capabilities, profileIds, restrictions, featureFlagTargets, configurationTargets, releaseChannelId };
  }

  async listGroups(applicationId: string): Promise<AccessGroupRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<AccessGroupRecord>("groups", applicationId);
    return records.map((record) => record.value).sort((a, b) => a.name.localeCompare(b.name));
  }

  async createGroup(applicationId: string, body: unknown, actor: string): Promise<AccessGroupRecord> {
    await this.core.applications.requireActive(applicationId);
    const data = requireRecord(body, "Access group");
    const parsed = this.parseGroupInput(data);
    const now = this.now().toISOString();
    const id = randomId("ap_grp", 8);
    const record: AccessGroupRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      ...parsed,
      archived: false,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.store.create("groups", applicationId, id, record);
    await this.audit("group.created", applicationId, null, "group", id, actor, { name: record.name });
    return record;
  }

  async updateGroup(applicationId: string, groupId: string, patch: unknown, actor: string): Promise<AccessGroupRecord> {
    const data = requireRecord(patch, "Group update");
    const existing = await this.store.require<AccessGroupRecord>("groups", applicationId, groupId);
    const parsed = this.parseGroupInput(data, existing.value);
    const archived = data.archived !== undefined ? optionalBoolean(data.archived, "archived") ?? false : existing.value.archived;
    const result = await this.store.update<AccessGroupRecord>("groups", applicationId, groupId, (current, now) => ({
      ...current,
      ...parsed,
      archived,
      updatedAt: now,
      updatedBy: actor,
    }));
    await this.audit("group.updated", applicationId, null, "group", groupId, actor, { archived });
    return result.value;
  }

  async deleteGroup(applicationId: string, groupId: string, actor: string): Promise<void> {
    const memberships = await this.listMemberships(applicationId, groupId);
    if (memberships.some((membership) => membership.status === "active")) {
      throw new ConflictError("Remove active members before deleting the group, or archive it instead.", "group_in_use");
    }
    await this.store.delete("groups", applicationId, groupId);
    await this.audit("group.deleted", applicationId, null, "group", groupId, actor);
  }

  async listMemberships(applicationId: string, groupId?: string | null, environment?: APEnvironment | null): Promise<AccessGroupMembershipRecord[]> {
    const records = await this.store.list<AccessGroupMembershipRecord>("group-memberships", applicationId);
    return records
      .map((record) => record.value)
      .filter((membership) => (groupId ? membership.groupId === groupId : true))
      .filter((membership) => (environment ? membership.environment === environment : true))
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  }

  async addGroupMember(applicationId: string, groupId: string, body: unknown, actor: string): Promise<AccessGroupMembershipRecord> {
    const data = requireRecord(body, "Group membership");
    const group = await this.store.require<AccessGroupRecord>("groups", applicationId, groupId);
    if (group.value.archived) throw new ConflictError("Archived groups cannot receive members.", "group_archived");
    const memberType = data.memberType ?? "installation";
    if (memberType !== "installation" && memberType !== "identity") throw new ValidationError("memberType must be installation or identity.");
    const memberId = text(data.memberId, "memberId", 3, 128);
    if (!/^[A-Za-z0-9_.:-]+$/.test(memberId)) throw new ValidationError("memberId contains invalid characters.");
    const environment = requireEnvironmentValue(data.environment);
    if (!group.value.environments.includes(environment)) throw new ValidationError("The group is not scoped to this environment.");
    const expiresAt = optionalDate(data.expiresAt, "expiresAt");
    const id = `mem_${sha256Hex(`${applicationId}:${environment}:${groupId}:${memberType}:${memberId}`).slice(0, 24)}`;
    const now = this.now().toISOString();
    const result = await this.storage.updateJson<AccessGroupMembershipRecord>(
      `applications/${assertSafeSegment(applicationId, "application identifier")}/group-memberships/${id}.json`,
      (current, stamp) => {
        if (current) {
          return { ...current, status: "active", expiresAt, removedAt: null, removedBy: null, addedAt: current.addedAt, addedBy: actor };
        }
        return {
          schemaVersion: 1,
          id,
          applicationId,
          groupId,
          memberType,
          memberId,
          environment,
          status: "active",
          expiresAt,
          addedAt: stamp,
          addedBy: actor,
          removedAt: null,
          removedBy: null,
          source: "admin",
        };
      }
    );
    if (!result) throw new StorageFailureError("Group membership update did not complete.");
    await this.audit("group.member_added", applicationId, environment, "group", groupId, actor, { memberId, memberType });
    void now;
    return result.value;
  }

  async removeGroupMember(applicationId: string, groupId: string, body: unknown, actor: string): Promise<AccessGroupMembershipRecord> {
    const data = requireRecord(body, "Group membership removal");
    const memberId = text(data.memberId, "memberId", 3, 128);
    const environment = requireEnvironmentValue(data.environment);
    const memberType = data.memberType ?? "installation";
    const id = `mem_${sha256Hex(`${applicationId}:${environment}:${groupId}:${memberType}:${memberId}`).slice(0, 24)}`;
    const result = await this.storage.updateJson<AccessGroupMembershipRecord>(
      `applications/${assertSafeSegment(applicationId, "application identifier")}/group-memberships/${id}.json`,
      (current, stamp) => {
        if (!current) throw new NotFoundError("The group membership was not found.");
        return { ...current, status: "removed", removedAt: stamp, removedBy: actor };
      }
    );
    if (!result) throw new StorageFailureError("Group membership removal did not complete.");
    await this.audit("group.member_removed", applicationId, environment, "group", groupId, actor, { memberId });
    return result.value;
  }

  async bulkGroupMembers(applicationId: string, groupId: string, body: unknown, actor: string): Promise<{ succeeded: string[]; failed: { memberId: string; reason: string }[] }> {
    const data = requireRecord(body, "Bulk group operation");
    if (!Array.isArray(data.members) || data.members.length === 0 || data.members.length > 500) {
      throw new ValidationError("members must be a non-empty array of at most 500 entries.");
    }
    if (data.action !== "add" && data.action !== "remove") throw new ValidationError("action must be add or remove.");
    const succeeded: string[] = [];
    const failed: { memberId: string; reason: string }[] = [];
    for (const entry of data.members) {
      const record = typeof entry === "string" ? { memberId: entry } : requireRecord(entry, "Member");
      const memberId = typeof record.memberId === "string" ? record.memberId : "";
      try {
        if (data.action === "add") {
          await this.addGroupMember(applicationId, groupId, { memberId, memberType: record.memberType ?? "installation", environment: record.environment ?? data.environment, expiresAt: record.expiresAt ?? data.expiresAt }, actor);
        } else {
          await this.removeGroupMember(applicationId, groupId, { memberId, memberType: record.memberType ?? "installation", environment: record.environment ?? data.environment }, actor);
        }
        succeeded.push(memberId);
      } catch (error) {
        failed.push({ memberId: memberId || "(missing)", reason: error instanceof Error ? error.message : "failed" });
      }
    }
    await this.audit("group.bulk_membership", applicationId, typeof data.environment === "string" ? data.environment : null, "group", groupId, actor, { action: data.action, succeeded: succeeded.length, failed: failed.length });
    return { succeeded, failed };
  }

  async groupActivity(applicationId: string, groupId: string, limit = 50): Promise<{ items: import("../../types/contracts").AuditView[]; nextCursor: string | null }> {
    const records = await this.storage.listJson<import("./models").AuditRecord>("audit/");
    const items = records
      .map((record) => record.value)
      .filter((record) => record.applicationId === applicationId && record.targetId === groupId && record.action.startsWith("group."))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, Math.max(1, Math.min(200, limit)));
    return { items, nextCursor: null };
  }

  // MARK: - Capabilities

  async listCapabilities(applicationId: string): Promise<CapabilityRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<CapabilityRecord>("capabilities", applicationId);
    return records.map((record) => record.value).sort((a, b) => a.key.localeCompare(b.key));
  }

  async createCapability(applicationId: string, body: unknown, actor: string): Promise<CapabilityRecord> {
    await this.core.applications.requireActive(applicationId);
    const data = requireRecord(body, "Capability");
    const key = text(data.key, "key", 2, 64).toLowerCase();
    if (!CAPABILITY_KEY.test(key)) throw new ValidationError("Capability keys use lowercase letters, digits, dots, underscores and hyphens, for example cloud.sync.");
    const existing = await this.listCapabilities(applicationId);
    if (existing.some((capability) => capability.key === key)) {
      throw new ConflictError("A capability with this key already exists.", "duplicate_capability");
    }
    const dependencies = identifierList(data.dependencies, "dependencies", 20).map((id) => id.toLowerCase());
    for (const dependency of dependencies) {
      if (dependency === key) throw new ValidationError("A capability cannot depend on itself.");
      if (!existing.some((capability) => capability.key === dependency)) {
        throw new ValidationError(`Dependency ${dependency} is not registered. Register it first.`);
      }
    }
    const now = this.now().toISOString();
    const id = randomId("ap_cap", 8);
    const record: CapabilityRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      key,
      name: text(data.name ?? key, "name", 1, 100),
      description: optionalText(data.description, "description", 1000) ?? "",
      dependencies,
      archived: false,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.store.create("capabilities", applicationId, id, record);
    await this.audit("capability.created", applicationId, null, "capability", id, actor, { key });
    return record;
  }

  async updateCapability(applicationId: string, capabilityId: string, patch: unknown, actor: string): Promise<CapabilityRecord> {
    const data = requireRecord(patch, "Capability update");
    const existing = await this.store.require<CapabilityRecord>("capabilities", applicationId, capabilityId);
    const all = await this.listCapabilities(applicationId);
    const dependencies = data.dependencies !== undefined ? identifierList(data.dependencies, "dependencies", 20).map((id) => id.toLowerCase()) : existing.value.dependencies;
    for (const dependency of dependencies) {
      if (dependency === existing.value.key) throw new ValidationError("A capability cannot depend on itself.");
      if (!all.some((capability) => capability.key === dependency)) throw new ValidationError(`Dependency ${dependency} is not registered.`);
    }
    const result = await this.store.update<CapabilityRecord>("capabilities", applicationId, capabilityId, (current, now) => ({
      ...current,
      name: data.name !== undefined ? text(data.name, "name", 1, 100) : current.name,
      description: data.description !== undefined ? optionalText(data.description, "description", 1000) ?? "" : current.description,
      dependencies,
      archived: data.archived !== undefined ? optionalBoolean(data.archived, "archived") ?? current.archived : current.archived,
      updatedAt: now,
      updatedBy: actor,
    }));
    await this.audit("capability.updated", applicationId, null, "capability", capabilityId, actor, { key: result.value.key });
    return result.value;
  }

  async deleteCapability(applicationId: string, capabilityId: string, actor: string): Promise<void> {
    const record = await this.store.require<CapabilityRecord>("capabilities", applicationId, capabilityId);
    const grants = await this.listCapabilityGrants(applicationId);
    if (grants.some((grant) => grant.capabilityId === record.value.key && !grant.denied)) {
      throw new ConflictError("The capability still has active grants. Revoke them first or archive the capability.", "capability_in_use");
    }
    await this.store.delete("capabilities", applicationId, capabilityId);
    await this.audit("capability.deleted", applicationId, null, "capability", capabilityId, actor, { key: record.value.key });
  }

  async listCapabilityGrants(applicationId: string): Promise<CapabilityGrantRecord[]> {
    const records = await this.storage.listJson<CapabilityGrantRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/capability-grants/`);
    return records.map((record) => record.value).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async grantCapability(applicationId: string, body: unknown, actor: string): Promise<CapabilityGrantRecord> {
    const data = requireRecord(body, "Capability grant");
    const capabilityKey = text(data.capabilityId ?? data.capability, "capabilityId", 2, 64).toLowerCase();
    const capabilities = await this.listCapabilities(applicationId);
    const capability = capabilities.find((item) => item.key === capabilityKey || item.id === data.capabilityId);
    if (!capability) throw new NotFoundError("The capability is not registered. Register the capability identifier first.");
    if (capability.archived) throw new ConflictError("Archived capabilities cannot receive grants.", "capability_archived");
    const sourceRaw = data.source ?? "direct";
    if (typeof sourceRaw !== "string" || !["direct", "group", "profile", "code", "request"].includes(sourceRaw)) {
      throw new ValidationError("source must be direct, group, profile, code, or request.");
    }
    const source = sourceRaw as CapabilityGrantSource;
    const denied = Boolean(data.denied);
    const targetId = data.targetId === undefined || data.targetId === null || data.targetId === "" ? (source === "direct" ? "*" : null) : text(data.targetId, "targetId", 1, 128);
    if (!targetId) throw new ValidationError("targetId is required for this grant source.");
    if (source === "group") await this.store.require<AccessGroupRecord>("groups", applicationId, targetId);
    if (source === "profile") await this.store.require<ProvisioningProfileRecord>("profiles", applicationId, targetId);
    const environment = data.environment === undefined || data.environment === null ? null : requireEnvironmentValue(data.environment);
    const expiresAt = optionalDate(data.expiresAt, "expiresAt");
    // Dependency validation: every dependency must be granted to the same target unless this is a deny.
    if (!denied && capability.dependencies.length > 0) {
      const grants = await this.listCapabilityGrants(applicationId);
      for (const dependency of capability.dependencies) {
        const satisfied = grants.some(
          (grant) =>
            grant.capabilityId === dependency &&
            !grant.denied &&
            grant.source === source &&
            grant.targetId === targetId &&
            (grant.environment ?? null) === environment &&
            (!grant.expiresAt || new Date(grant.expiresAt).getTime() > this.now().getTime())
        );
        if (!satisfied) {
          // Group and profile records can also carry capability grants directly.
          const viaGroup = source === "group" && (await this.store.require<AccessGroupRecord>("groups", applicationId, targetId)).value.capabilities.includes(dependency);
          const viaProfile = source === "profile" && (await this.store.require<ProvisioningProfileRecord>("profiles", applicationId, targetId)).value.capabilityGrants.includes(dependency);
          if (!viaGroup && !viaProfile) {
            throw new ValidationError(`Capability ${capability.key} depends on ${dependency}, which is not granted to the same target.`);
          }
        }
      }
    }
    const now = this.now().toISOString();
    const id = randomId("ap_cg", 8);
    const record: CapabilityGrantRecord = {
      id,
      capabilityId: capability.key,
      source,
      targetId,
      environment,
      applicationId,
      expiresAt,
      denied,
      reason: optionalText(data.reason, "reason", 300) ?? undefined,
      createdAt: now,
      createdBy: actor,
    };
    await this.storage.createJson(`applications/${assertSafeSegment(applicationId, "application identifier")}/capability-grants/${id}.json`, record);
    await this.audit("capability.granted", applicationId, environment, "capability", capability.key, actor, { grantId: id, source, targetId, denied, expiresAt: expiresAt ?? "" });
    await this.core.events.emit(denied ? "capability.revoked" : "capability.granted", { capabilityId: capability.key, source, targetId, denied, grantId: id }, { applicationId, environment });
    return record;
  }

  async revokeCapabilityGrant(applicationId: string, grantId: string, actor: string): Promise<void> {
    const record = await this.storage.readJson<CapabilityGrantRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/capability-grants/${assertSafeSegment(grantId, "grant id")}.json`);
    if (!record) throw new NotFoundError("The capability grant was not found.");
    await this.storage.delete(`applications/${assertSafeSegment(applicationId, "application identifier")}/capability-grants/${assertSafeSegment(grantId, "grant id")}.json`);
    await this.audit("capability.revoked", applicationId, record.value.environment ?? null, "capability", record.value.capabilityId, actor, { grantId });
    await this.core.events.emit("capability.revoked", { capabilityId: record.value.capabilityId, grantId, source: record.value.source, targetId: record.value.targetId }, { applicationId, environment: record.value.environment ?? null });
  }

  // MARK: - Code templates

  async listCodeTemplates(applicationId: string): Promise<CodeTemplateRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<CodeTemplateRecord>("code-templates", applicationId);
    return records.map((record) => record.value).sort((a, b) => a.name.localeCompare(b.name));
  }

  private parseTemplateGenerator(value: unknown): Record<string, unknown> {
    const data = requireRecord(value, "generator");
    const generator = {
      prefix: typeof data.prefix === "string" ? data.prefix : "",
      suffix: typeof data.suffix === "string" ? data.suffix : "",
      randomLength: typeof data.randomLength === "number" ? data.randomLength : Number.parseInt(String(data.randomLength ?? "12"), 10),
      uppercase: data.uppercase !== false,
      lowercase: data.lowercase === true,
      numbers: data.numbers !== false,
      symbols: data.symbols === true,
      customAlphabet: typeof data.customAlphabet === "string" ? data.customAlphabet : "",
      separator: typeof data.separator === "string" ? data.separator : "-",
      groupSize: typeof data.groupSize === "number" ? data.groupSize : Number.parseInt(String(data.groupSize ?? "4"), 10),
      caseSensitive: data.caseSensitive === true,
      excludeAmbiguous: data.excludeAmbiguous !== false,
    };
    const validation = validateGeneratorOptions(generator);
    if (validation.errors.length > 0) throw new ValidationError(validation.errors.join(" "));
    return generator;
  }

  async createCodeTemplate(applicationId: string, body: unknown, actor: string): Promise<CodeTemplateRecord> {
    await this.core.applications.requireActive(applicationId);
    const data = requireRecord(body, "Code template");
    const now = this.now().toISOString();
    const id = randomId("ap_tpl", 8);
    const record: CodeTemplateRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      name: text(data.name, "name", 1, 100),
      description: optionalText(data.description, "description", 1000) ?? "",
      generator: this.parseTemplateGenerator(data.generator ?? DEFAULT_GENERATOR_OPTIONS),
      expirationPolicy: { expiresInSeconds: optionalInteger(requireRecord(data.expirationPolicy ?? {}, "expirationPolicy").expiresInSeconds, "expirationPolicy.expiresInSeconds", 60, 315_360_000) },
      authorizationDurationSeconds: optionalInteger(data.authorizationDurationSeconds, "authorizationDurationSeconds", 60, 315_360_000),
      capabilityGrants: identifierList(data.capabilityGrants, "capabilityGrants"),
      capabilityDenies: identifierList(data.capabilityDenies, "capabilityDenies"),
      profileIds: identifierList(data.profileIds, "profileIds"),
      groupIds: identifierList(data.groupIds, "groupIds"),
      deviceBindingRequired: optionalBoolean(data.deviceBindingRequired, "deviceBindingRequired"),
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.store.create("code-templates", applicationId, id, record);
    await this.audit("code_template.created", applicationId, null, "code_template", id, actor, { name: record.name });
    return record;
  }

  async updateCodeTemplate(applicationId: string, templateId: string, patch: unknown, actor: string): Promise<CodeTemplateRecord> {
    const data = requireRecord(patch, "Code template update");
    const existing = await this.store.require<CodeTemplateRecord>("code-templates", applicationId, templateId);
    const result = await this.store.update<CodeTemplateRecord>("code-templates", applicationId, templateId, (current, now) => ({
      ...current,
      name: data.name !== undefined ? text(data.name, "name", 1, 100) : current.name,
      description: data.description !== undefined ? optionalText(data.description, "description", 1000) ?? "" : current.description,
      generator: data.generator !== undefined ? this.parseTemplateGenerator(data.generator) : current.generator,
      expirationPolicy: data.expirationPolicy !== undefined ? { expiresInSeconds: optionalInteger(requireRecord(data.expirationPolicy, "expirationPolicy").expiresInSeconds, "expirationPolicy.expiresInSeconds", 60, 315_360_000) } : current.expirationPolicy,
      authorizationDurationSeconds: data.authorizationDurationSeconds !== undefined ? optionalInteger(data.authorizationDurationSeconds, "authorizationDurationSeconds", 60, 315_360_000) : current.authorizationDurationSeconds,
      capabilityGrants: data.capabilityGrants !== undefined ? identifierList(data.capabilityGrants, "capabilityGrants") : current.capabilityGrants,
      capabilityDenies: data.capabilityDenies !== undefined ? identifierList(data.capabilityDenies, "capabilityDenies") : current.capabilityDenies,
      profileIds: data.profileIds !== undefined ? identifierList(data.profileIds, "profileIds") : current.profileIds,
      groupIds: data.groupIds !== undefined ? identifierList(data.groupIds, "groupIds") : current.groupIds,
      deviceBindingRequired: data.deviceBindingRequired !== undefined ? optionalBoolean(data.deviceBindingRequired, "deviceBindingRequired") : current.deviceBindingRequired,
      updatedAt: now,
      updatedBy: actor,
    }));
    await this.audit("code_template.updated", applicationId, null, "code_template", templateId, actor, { name: existing.value.name });
    return result.value;
  }

  async deleteCodeTemplate(applicationId: string, templateId: string, actor: string): Promise<void> {
    await this.store.require<CodeTemplateRecord>("code-templates", applicationId, templateId);
    await this.store.delete("code-templates", applicationId, templateId);
    await this.audit("code_template.deleted", applicationId, null, "code_template", templateId, actor);
  }

  // MARK: - Code campaigns

  async listCampaigns(applicationId: string): Promise<CodeCampaignRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<CodeCampaignRecord>("code-campaigns", applicationId);
    return records.map((record) => record.value).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private parseCampaignMetadata(value: unknown): Record<string, string | number | boolean> {
    if (value === undefined || value === null) return {};
    const data = requireRecord(value, "metadata");
    const result: Record<string, string | number | boolean> = {};
    const entries = Object.entries(data);
    if (entries.length > 30) throw new ValidationError("metadata supports at most 30 entries.");
    for (const [key, entry] of entries) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) throw new ValidationError("metadata keys must be simple identifiers.");
      if (typeof entry === "string") result[key] = entry.slice(0, 500);
      else if (typeof entry === "number" || typeof entry === "boolean") result[key] = entry;
      else throw new ValidationError("metadata values must be strings, numbers, or booleans.");
    }
    return result;
  }

  async createCampaign(applicationId: string, body: unknown, actor: string): Promise<CodeCampaignRecord> {
    await this.core.applications.requireActive(applicationId);
    const data = requireRecord(body, "Code campaign");
    const now = this.now().toISOString();
    const id = randomId("ap_cmp", 8);
    const activationAt = optionalDate(data.activationAt, "activationAt");
    const expiresAt = optionalDate(data.expiresAt, "expiresAt");
    if (activationAt && expiresAt && new Date(expiresAt).getTime() <= new Date(activationAt).getTime()) {
      throw new ValidationError("expiresAt must be after activationAt.");
    }
    const record: CodeCampaignRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      name: text(data.name, "name", 1, 100),
      description: optionalText(data.description, "description", 2000) ?? "",
      status: "draft",
      activationAt,
      expiresAt,
      capabilityGrants: identifierList(data.capabilityGrants, "capabilityGrants"),
      profileIds: identifierList(data.profileIds, "profileIds"),
      groupIds: identifierList(data.groupIds, "groupIds"),
      metadata: this.parseCampaignMetadata(data.metadata),
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.store.create("code-campaigns", applicationId, id, record);
    await this.audit("campaign.created", applicationId, null, "campaign", id, actor, { name: record.name });
    return record;
  }

  async updateCampaign(applicationId: string, campaignId: string, patch: unknown, actor: string): Promise<CodeCampaignRecord> {
    const data = requireRecord(patch, "Campaign update");
    const result = await this.store.update<CodeCampaignRecord>("code-campaigns", applicationId, campaignId, (current, now) => {
      const activationAt = data.activationAt !== undefined ? optionalDate(data.activationAt, "activationAt") : current.activationAt;
      const expiresAt = data.expiresAt !== undefined ? optionalDate(data.expiresAt, "expiresAt") : current.expiresAt;
      if (activationAt && expiresAt && new Date(expiresAt).getTime() <= new Date(activationAt).getTime()) {
        throw new ValidationError("expiresAt must be after activationAt.");
      }
      return {
        ...current,
        name: data.name !== undefined ? text(data.name, "name", 1, 100) : current.name,
        description: data.description !== undefined ? optionalText(data.description, "description", 2000) ?? "" : current.description,
        activationAt,
        expiresAt,
        capabilityGrants: data.capabilityGrants !== undefined ? identifierList(data.capabilityGrants, "capabilityGrants") : current.capabilityGrants,
        profileIds: data.profileIds !== undefined ? identifierList(data.profileIds, "profileIds") : current.profileIds,
        groupIds: data.groupIds !== undefined ? identifierList(data.groupIds, "groupIds") : current.groupIds,
        metadata: data.metadata !== undefined ? this.parseCampaignMetadata(data.metadata) : current.metadata,
        updatedAt: now,
        updatedBy: actor,
      };
    });
    await this.audit("campaign.updated", applicationId, null, "campaign", campaignId, actor);
    return result.value;
  }

  async campaignAction(applicationId: string, campaignId: string, action: string, actor: string): Promise<{ campaign: CodeCampaignRecord; affectedCodes: number }> {
    const app = await this.core.applications.require(applicationId);
    let affectedCodes = 0;
    if (action === "activate") {
      const result = await this.store.update<CodeCampaignRecord>("code-campaigns", applicationId, campaignId, (current, stamp) => ({
        ...current,
        status: "active",
        activationAt: current.activationAt ?? stamp,
        updatedAt: stamp,
        updatedBy: actor,
      }));
      await this.audit("campaign.activated", applicationId, null, "campaign", campaignId, actor);
      return { campaign: result.value, affectedCodes: 0 };
    }
    if (action === "disable" || action === "expire" || action === "revoke") {
      const status = action === "disable" ? "disabled" : action === "expire" ? "expired" : "revoked";
      const result = await this.store.update<CodeCampaignRecord>("code-campaigns", applicationId, campaignId, (current, stamp) => ({
        ...current,
        status,
        updatedAt: stamp,
        updatedBy: actor,
      }));
      if (action === "revoke") {
        for (const environment of app.environments) {
          const codes = await this.storage.listJson<CodeRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/codes/`);
          for (const code of codes) {
            if (code.value.campaignId !== campaignId || code.value.status === "revoked") continue;
            await this.storage.updateJson<CodeRecord>(this.storage.relative(code.pathname), (current, stamp) => {
              if (!current || current.status === "revoked") return null;
              return { ...current, status: "revoked", revokedAt: stamp, revokedBy: actor, updatedAt: stamp };
            });
            affectedCodes += 1;
          }
        }
      }
      await this.audit(`campaign.${status === "revoked" ? "revoked" : status === "expired" ? "expired" : "disabled"}`, applicationId, null, "campaign", campaignId, actor, { affectedCodes });
      return { campaign: result.value, affectedCodes };
    }
    throw new ValidationError("Unsupported campaign action.");
  }

  async campaignCodes(applicationId: string, campaignId: string): Promise<{ items: ReturnType<typeof toCodeView>[]; nextCursor: string | null }> {
    const app = await this.core.applications.require(applicationId);
    const now = this.now();
    const items: ReturnType<typeof toCodeView>[] = [];
    for (const environment of app.environments) {
      const codes = await this.storage.listJson<CodeRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/codes/`);
      for (const code of codes) {
        if (code.value.campaignId === campaignId) items.push(toCodeView(code.value, now));
      }
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { items, nextCursor: null };
  }

  /**
   * Creates codes using the existing generator while applying template defaults,
   * campaign entitlements, capability reference checks and scope validation.
   * Explicit request fields override template defaults; capability and profile
   * lists are additive so a template cannot silently drop requested grants.
   */
  async createCodesAdvanced(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<{ codes: ReturnType<typeof toCodeView>[]; plaintexts: string[]; notices: string[] }> {
    await this.core.applications.require(applicationId);
    const data = requireRecord(body, "Code request");
    const merged: Record<string, unknown> = { ...data };
    const union = (a: unknown, b: string[]): string[] => {
      const left = Array.isArray(a) ? a.filter((item): item is string => typeof item === "string") : [];
      return Array.from(new Set([...left, ...b]));
    };
    if (typeof data.templateId === "string" && data.templateId) {
      const template = await this.store.require<CodeTemplateRecord>("code-templates", applicationId, data.templateId);
      const value = template.value;
      if (data.mode === "generate" && data.generator === undefined) merged.generator = value.generator;
      if (data.mode === "generate" && data.count === undefined) merged.count = 1;
      if (merged.label === undefined) merged.label = value.name;
      if (merged.expiresAt === undefined && value.expirationPolicy.expiresInSeconds) {
        merged.expiresAt = new Date(this.now().getTime() + value.expirationPolicy.expiresInSeconds * 1000).toISOString();
      }
      if (merged.authorizationDurationSeconds === undefined && value.authorizationDurationSeconds !== null) merged.authorizationDurationSeconds = value.authorizationDurationSeconds;
      if (merged.deviceBindingRequired === undefined && value.deviceBindingRequired !== null) merged.deviceBindingRequired = value.deviceBindingRequired;
      merged.capabilityGrants = union(merged.capabilityGrants, value.capabilityGrants);
      merged.capabilityDenies = union(merged.capabilityDenies, value.capabilityDenies);
      merged.profileIds = union(merged.profileIds, value.profileIds);
      merged.groupIds = union(merged.groupIds, value.groupIds);
    }
    if (typeof data.campaignId === "string" && data.campaignId) {
      const campaign = await this.store.require<CodeCampaignRecord>("code-campaigns", applicationId, data.campaignId);
      const value = campaign.value;
      const expired = value.expiresAt !== null && new Date(value.expiresAt).getTime() <= this.now().getTime();
      if (value.status !== "active" || expired) {
        throw new ConflictError("Codes can only be created for an active campaign.", "campaign_inactive");
      }
      merged.capabilityGrants = union(merged.capabilityGrants, value.capabilityGrants);
      merged.profileIds = union(merged.profileIds, value.profileIds);
      merged.groupIds = union(merged.groupIds, value.groupIds);
    }
    const metadata = parseCodeCreateOptions(merged);
    await this.validateCodeReferences(applicationId, environment, metadata);
    if (metadata.capabilityGrants.length > 0 || metadata.capabilityDenies.length > 0) {
      const capabilities = await this.store.list<CapabilityRecord>("capabilities", applicationId);
      const byKey = new Map(capabilities.map((record) => [record.value.key, record.value]));
      for (const key of [...metadata.capabilityGrants, ...metadata.capabilityDenies]) {
        const capability = byKey.get(key);
        if (!capability) throw new ValidationError(`Unknown capability: ${key}. Register the capability identifier first.`);
        if (capability.archived) throw new ConflictError(`Capability ${key} is archived.`, "capability_archived");
      }
    }
    return this.core.createCodes(applicationId, environment, merged, actor);
  }

  // MARK: - Code metadata validation used by code creation

  async validateCodeReferences(applicationId: string, environment: APEnvironment, metadata: CodeCreateMetadata): Promise<void> {
    if (metadata.profileIds.length > 0) {
      const profiles = await this.store.list<ProvisioningProfileRecord>("profiles", applicationId);
      const ids = new Set(profiles.map((record) => record.value.id));
      for (const id of metadata.profileIds) {
        if (!ids.has(id)) throw new ValidationError(`Unknown profile: ${id}.`);
      }
    }
    if (metadata.groupIds.length > 0) {
      const groups = await this.store.list<AccessGroupRecord>("groups", applicationId);
      const ids = new Set(groups.map((record) => record.value.id));
      for (const id of metadata.groupIds) {
        if (!ids.has(id)) throw new ValidationError(`Unknown access group: ${id}.`);
      }
    }
    if (metadata.campaignId) {
      const campaign = await this.store.require<CodeCampaignRecord>("code-campaigns", applicationId, metadata.campaignId);
      if (campaign.value.status === "revoked" || campaign.value.status === "disabled" || campaign.value.status === "expired") {
        throw new ConflictError("The selected campaign is not active.", "campaign_inactive");
      }
    }
    if (metadata.templateId) {
      await this.store.require<CodeTemplateRecord>("code-templates", applicationId, metadata.templateId);
    }
    if (metadata.scope) {
      if (!metadata.scope.applicationIds.includes(applicationId) || !metadata.scope.environments.includes(environment)) {
        throw new ValidationError("scope must include the target application and environment.");
      }
    }
    void environment;
  }

  // MARK: - Universal access codes

  async createUniversalCodes(body: unknown, actor: string): Promise<{
    codes: ReturnType<typeof toCodeView>[];
    plaintexts: string[];
    targets: { applicationId: string; environment: APEnvironment }[];
    notices: string[];
  }> {
    const data = requireRecord(body, "Universal code request");
    if (!Array.isArray(data.targets) || data.targets.length === 0 || data.targets.length > 25) {
      throw new ValidationError("targets must be a non-empty array of at most 25 application/environment targets.");
    }
    const targets: { applicationId: string; environment: APEnvironment }[] = [];
    for (const entry of data.targets) {
      const record = requireRecord(entry, "Target");
      const applicationId = text(record.applicationId, "target applicationId", 1, 128);
      const environment = requireEnvironmentValue(record.environment);
      if (!targets.some((target) => target.applicationId === applicationId && target.environment === environment)) {
        targets.push({ applicationId, environment });
      }
    }
    for (const target of targets) {
      await this.core.applications.requireActive(target.applicationId);
      await this.core.requireEnvironment(target.applicationId, target.environment);
    }
    const applicationIds = Array.from(new Set(targets.map((target) => target.applicationId)));
    const environments = Array.from(new Set(targets.map((target) => target.environment)));
    const metadata = parseCodeCreateOptions({ ...data, scope: { applicationIds, environments } });
    const mode = data.mode;
    if (mode !== "generate" && mode !== "custom") throw new ValidationError("mode must be 'generate' or 'custom'.");
    const count = optionalInteger(data.count ?? 1, "count", 1, 200) ?? 1;
    if (mode === "custom" && count !== 1) throw new ValidationError("Custom codes can only be created once per request.");

    // Pre-flight duplicate check for universal custom codes.
    if (mode === "custom") {
      const rawCode = text(data.code, "code", 4, 256);
      for (const target of targets) {
        const existing = await this.core.codes.findByCode(target.applicationId, target.environment, rawCode);
        if (existing) throw new ConflictError(`A code with this value already exists in ${target.applicationId} (${target.environment}).`, "duplicate_code");
      }
    }

    const createdRecords: { target: { applicationId: string; environment: APEnvironment }; record: CodeRecord; relative: string }[] = [];
    const codes: ReturnType<typeof toCodeView>[] = [];
    const plaintexts: string[] = [];
    try {
      if (mode === "custom") {
        const rawCode = text(data.code, "code", 4, 256);
        for (const target of targets) {
          await this.validateCodeReferences(target.applicationId, target.environment, metadata);
          const { record, plaintext } = await this.core.codes.createCustom(target.applicationId, target.environment, { ...data, code: rawCode }, actor);
          createdRecords.push({ target, record, relative: "" });
          codes.push(toCodeView(record));
          if (!plaintexts.includes(plaintext)) plaintexts.push(plaintext);
        }
      } else {
        // Generate plaintext values once and create the same codes in every target so
        // one code works across the explicitly selected applications only.
        const generator = requireRecord(data.generator ?? DEFAULT_GENERATOR_OPTIONS, "generator");
        const options = {
          prefix: typeof generator.prefix === "string" ? generator.prefix : "",
          suffix: typeof generator.suffix === "string" ? generator.suffix : "",
          randomLength: typeof generator.randomLength === "number" ? generator.randomLength : Number.parseInt(String(generator.randomLength ?? "12"), 10),
          uppercase: generator.uppercase !== false,
          lowercase: generator.lowercase === true,
          numbers: generator.numbers !== false,
          symbols: generator.symbols === true,
          customAlphabet: typeof generator.customAlphabet === "string" ? generator.customAlphabet : "",
          separator: typeof generator.separator === "string" ? generator.separator : "-",
          groupSize: typeof generator.groupSize === "number" ? generator.groupSize : Number.parseInt(String(generator.groupSize ?? "4"), 10),
          caseSensitive: generator.caseSensitive === true,
          excludeAmbiguous: generator.excludeAmbiguous !== false,
        };
        const validation = validateGeneratorOptions(options);
        if (validation.errors.length > 0) throw new ValidationError(validation.errors.join(" "));
        const alphabet = buildAlphabet(options);
        const generated: string[] = [];
        for (let index = 0; index < count; index += 1) {
          let randomPart = "";
          for (let position = 0; position < options.randomLength; position += 1) randomPart += alphabet[crypto.randomInt(0, alphabet.length)];
          generated.push(formatCode(randomPart, options));
        }
        // Store the exact same plaintext in every selected target. Each target keeps
        // its own code record, lookup hash and authorization binding.
        for (const code of generated) {
          const shared = options.caseSensitive ? code : code.toUpperCase();
          for (const target of targets) {
            await this.validateCodeReferences(target.applicationId, target.environment, metadata);
            try {
              const result = await this.core.codes.createCustom(
                target.applicationId,
                target.environment,
                { ...data, code: shared, caseSensitive: options.caseSensitive },
                actor
              );
              createdRecords.push({ target, record: result.record, relative: "" });
              codes.push(toCodeView(result.record));
              if (!plaintexts.includes(result.plaintext)) plaintexts.push(result.plaintext);
            } catch (error) {
              if (error instanceof ConflictError) {
                throw new ConflictError("A generated universal code collided with an existing code. Try again.", "duplicate_code");
              }
              throw error;
            }
          }
        }
      }
    } catch (error) {
      // Best-effort rollback of partially created universal codes.
      for (const created of createdRecords) {
        try {
          const found = await this.core.codes.findById(created.target.applicationId, created.target.environment, created.record.id);
          await this.storage.delete(this.storage.relative(found.pathname));
        } catch {
          // A partially created universal code is left for manual inspection.
        }
      }
      if (error instanceof ConflictError || error instanceof ValidationError || error instanceof ApiError) throw error;
      throw error;
    }
    await this.audit("codes.universal_created", null, null, "codes", null, actor, { count: plaintexts.length, applications: applicationIds.length, environments: environments.length });
    return {
      codes,
      plaintexts,
      targets,
      notices: [
        "Universal codes authorize only the explicitly selected applications and environments. Each resulting authorization stays bound to its own application and environment.",
        "Plaintext codes are shown once. Export or copy them now.",
      ],
    };
  }

  // MARK: - Code rotation

  async rotateCode(applicationId: string, environment: APEnvironment, codeId: string, body: unknown, actor: string): Promise<{
    code: ReturnType<typeof toCodeView>;
    plaintext: string;
    replacedCode: ReturnType<typeof toCodeView>;
  }> {
    const data = body === undefined || body === null ? {} : requireRecord(body, "Rotation request");
    const immediate = data.immediate === true;
    const transitionSeconds = optionalInteger(data.transitionSeconds ?? (immediate ? 0 : 86_400), "transitionSeconds", 0, 2_592_000) ?? 0;
    const found = await this.core.codes.findById(applicationId, environment, codeId);
    const old = found.value;
    if (old.status === "revoked") throw new ConflictError("Revoked codes cannot be rotated.", "code_revoked");
    if (old.rotation?.replacedByCodeId) throw new ConflictError("This code has already been rotated.", "code_already_rotated");
    await this.core.applications.requireActive(applicationId);

    const metadata: CodeCreateMetadata = {
      label: old.label,
      notes: old.notes,
      activationAt: old.activationAt,
      expiresAt: old.expiresAt,
      maxRedemptions: old.maxRedemptions,
      deviceBindingRequired: old.deviceBindingRequired,
      authorizationDurationSeconds: old.authorizationDurationSeconds,
      profileIds: old.profileIds ?? [],
      capabilityGrants: old.capabilityGrants ?? [],
      capabilityDenies: old.capabilityDenies ?? [],
      groupIds: old.groupIds ?? [],
      templateId: old.templateId ?? null,
      campaignId: old.campaignId ?? null,
      scope: old.scope ?? null,
      dependencies: old.dependencies ?? [],
      upgradePolicy: old.upgradePolicy ?? null,
    };
    const generated = await this.core.codes.createGenerated(
      applicationId,
      environment,
      {
        prefix: old.prefix || "APP",
        suffix: old.suffix,
        randomLength: 12,
        uppercase: true,
        lowercase: old.caseSensitive,
        numbers: true,
        symbols: false,
        customAlphabet: "",
        separator: "-",
        groupSize: 4,
        caseSensitive: old.caseSensitive,
        excludeAmbiguous: true,
      },
      metadata,
      1,
      actor
    );
    const fresh = generated.records[0];
    const now = this.now();
    const transitionEndsAt = new Date(now.getTime() + transitionSeconds * 1000).toISOString();
    const updatedOld = await this.storage.updateJson<CodeRecord>(this.storage.relative(found.pathname), (current, stamp) => {
      if (!current) return null;
      return {
        ...current,
        rotation: {
          rotatedFromCodeId: current.rotation?.rotatedFromCodeId ?? null,
          replacedByCodeId: fresh.id,
          transitionEndsAt,
          immediate,
          rotatedAt: stamp,
        },
        updatedAt: stamp,
      };
    });
    if (!updatedOld) throw new StorageFailureError("Code rotation did not complete.");
    await this.audit("code.rotated", applicationId, environment, "code", codeId, actor, { replacementCodeId: fresh.id, immediate, transitionEndsAt });
    await this.securityRecord({
      type: "code_rotation",
      severity: "info",
      applicationId,
      environment,
      message: "An access code was rotated by an administrator.",
      metadata: { codeId, replacementCodeId: fresh.id, immediate },
    });
    await this.core.events.emit("code.created", { codeId: fresh.id, rotatedFrom: codeId, immediate }, { applicationId, environment });
    return { code: toCodeView(fresh, now), plaintext: generated.plaintexts[0], replacedCode: toCodeView(updatedOld.value, now) };
  }

  // MARK: - Access requests

  async securityRecord(input: import("./security-center").SecurityEventInput): Promise<void> {
    await this.core.security.record(input);
  }

  async getAccessRequestConfig(applicationId: string, environment: APEnvironment): Promise<AccessRequestConfigurationRecord> {
    const record = await this.storage.readJson<AccessRequestConfigurationRecord>(
      `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/access-requests/_config.json`
    );
    if (record) return record.value;
    return {
      schemaVersion: 1,
      applicationId,
      environment,
      enabled: false,
      collectDisplayName: false,
      collectEmail: false,
      collectReason: false,
      metadataFields: [],
      requiresManualApproval: true,
      approvalExpirationSeconds: 86_400,
      defaultProfileIds: [],
      defaultGroupIds: [],
      defaultCapabilityGrants: [],
      defaultAuthorizationDurationSeconds: null,
      requireProofOfPossession: false,
      maxRequestsPerInstallationPerHour: 5,
      maxRequestsPerIpPerHour: 20,
      updatedAt: this.now().toISOString(),
      updatedBy: "system",
    };
  }

  async updateAccessRequestConfig(applicationId: string, environment: APEnvironment, patch: unknown, actor: string): Promise<AccessRequestConfigurationRecord> {
    const data = requireRecord(patch, "Access request configuration");
    const current = await this.getAccessRequestConfig(applicationId, environment);
    const next: AccessRequestConfigurationRecord = {
      ...current,
      enabled: data.enabled !== undefined ? optionalBoolean(data.enabled, "enabled") ?? current.enabled : current.enabled,
      collectDisplayName: data.collectDisplayName !== undefined ? optionalBoolean(data.collectDisplayName, "collectDisplayName") ?? current.collectDisplayName : current.collectDisplayName,
      collectEmail: data.collectEmail !== undefined ? optionalBoolean(data.collectEmail, "collectEmail") ?? current.collectEmail : current.collectEmail,
      collectReason: data.collectReason !== undefined ? optionalBoolean(data.collectReason, "collectReason") ?? current.collectReason : current.collectReason,
      metadataFields: data.metadataFields !== undefined ? identifierList(data.metadataFields, "metadataFields", 20) : current.metadataFields,
      requiresManualApproval: data.requiresManualApproval !== undefined ? optionalBoolean(data.requiresManualApproval, "requiresManualApproval") ?? current.requiresManualApproval : current.requiresManualApproval,
      approvalExpirationSeconds: data.approvalExpirationSeconds !== undefined ? optionalInteger(data.approvalExpirationSeconds, "approvalExpirationSeconds", 300, 31_536_000) ?? current.approvalExpirationSeconds : current.approvalExpirationSeconds,
      defaultProfileIds: data.defaultProfileIds !== undefined ? identifierList(data.defaultProfileIds, "defaultProfileIds") : current.defaultProfileIds,
      defaultGroupIds: data.defaultGroupIds !== undefined ? identifierList(data.defaultGroupIds, "defaultGroupIds") : current.defaultGroupIds,
      defaultCapabilityGrants: data.defaultCapabilityGrants !== undefined ? identifierList(data.defaultCapabilityGrants, "defaultCapabilityGrants") : current.defaultCapabilityGrants,
      defaultAuthorizationDurationSeconds: data.defaultAuthorizationDurationSeconds !== undefined ? optionalInteger(data.defaultAuthorizationDurationSeconds, "defaultAuthorizationDurationSeconds", 60, 315_360_000) : current.defaultAuthorizationDurationSeconds,
      requireProofOfPossession: data.requireProofOfPossession !== undefined ? optionalBoolean(data.requireProofOfPossession, "requireProofOfPossession") ?? current.requireProofOfPossession : current.requireProofOfPossession,
      maxRequestsPerInstallationPerHour: data.maxRequestsPerInstallationPerHour !== undefined ? optionalInteger(data.maxRequestsPerInstallationPerHour, "maxRequestsPerInstallationPerHour", 1, 1000) ?? current.maxRequestsPerInstallationPerHour : current.maxRequestsPerInstallationPerHour,
      maxRequestsPerIpPerHour: data.maxRequestsPerIpPerHour !== undefined ? optionalInteger(data.maxRequestsPerIpPerHour, "maxRequestsPerIpPerHour", 1, 5000) ?? current.maxRequestsPerIpPerHour : current.maxRequestsPerIpPerHour,
      updatedAt: this.now().toISOString(),
      updatedBy: actor,
    };
    await this.storage.put(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/access-requests/_config.json`, next);
    await this.audit("access_request.config_updated", applicationId, environment, "access_request_config", environment, actor, { enabled: next.enabled });
    return next;
  }

  async submitAccessRequest(context: Record<string, unknown>, body: unknown, request?: Request): Promise<{ requestId: string; status: string; requestToken: string; createdAt: string; message: string }> {
    const ctx = parsePublicContext(context);
    const data = body === undefined || body === null ? {} : requireRecord(body, "Access request");
    const { app, policy } = await this.core.requireEnvironment(ctx.applicationId, ctx.environment);
    const config = await this.getAccessRequestConfig(ctx.applicationId, ctx.environment);
    if (!config.enabled) throw new ApiError(403, "access_requests_disabled", "Access requests are not enabled for this application.");
    const emergency = await loadEmergencyPolicy(this.storage, ctx.applicationId, ctx.environment);
    if (emergency?.suspendAccessRequests) throw new ApiError(423, "access_requests_suspended", "New access requests are temporarily suspended.");
    const maintenancePolicies = await loadMaintenancePolicies(this.storage, ctx.applicationId, ctx.environment);
    const maintenance = isMaintenanceActiveFor(maintenancePolicies, {
      environment: ctx.environment,
      platform: null,
      appVersion: ctx.appVersion,
      now: this.now(),
      profileIds: [],
      installationId: ctx.installationId,
    });
    if (maintenance.active) throw new ApiError(423, "maintenance", maintenance.message || "The application is in maintenance mode.");
    if (policy.mode === "emergency_lockdown" || policy.mode === "private") {
      throw new ApiError(403, "access_requests_disabled", "Access requests are not available for this application.");
    }
    const device = await this.core.devices.get(ctx.applicationId, ctx.environment, ctx.installationId);
    if (device?.revoked) throw new ApiError(403, "device_revoked", "This installation has been revoked.");

    const ip = request ? sourceLabel(request) : "local";
    const ipLimit = await this.core.rateLimits.consume(`access-request:ip:${ip}`, config.maxRequestsPerIpPerHour, 3600);
    if (!ipLimit.allowed) throw new ApiError(429, "rate_limited", `Too many access requests. Try again in ${ipLimit.retryAfterSeconds} seconds.`);
    const installationLimit = await this.core.rateLimits.consume(`access-request:installation:${ctx.installationId}`, config.maxRequestsPerInstallationPerHour, 3600);
    if (!installationLimit.allowed) throw new ApiError(429, "rate_limited", `Too many access requests. Try again in ${installationLimit.retryAfterSeconds} seconds.`);

    if (config.requireProofOfPossession) {
      if (!device?.publicKey) throw new ApiError(403, "proof_of_possession_required", "This application requires a registered device key before requesting access.");
    }

    // Collect only explicitly configured fields.
    const displayName = config.collectDisplayName ? optionalText(data.displayName, "displayName", 100) : null;
    const email = config.collectEmail ? optionalText(data.email, "email", 254) : null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError("email is not valid.");
    const reason = config.collectReason ? optionalText(data.reason, "reason", 1000) : null;
    const metadata: Record<string, string> = {};
    if (data.metadata !== undefined && data.metadata !== null) {
      const rawMeta = requireRecord(data.metadata, "metadata");
      for (const [key, value] of Object.entries(rawMeta)) {
        if (!config.metadataFields.includes(key)) throw new ValidationError(`metadata field '${key}' is not configured for collection.`);
        if (typeof value !== "string" || value.length > 500) throw new ValidationError(`metadata field '${key}' must be a string of at most 500 characters.`);
        metadata[key] = value;
      }
    }
    if (config.metadataFields.some((field) => !(field in metadata))) {
      // Missing optional metadata is acceptable; fields remain absent.
    }

    const now = this.now().toISOString();
    const id = randomId("ap_req", 10);
    const requestToken = randomToken(32);
    const record: AccessRequestRecord = {
      schemaVersion: 1,
      id,
      applicationId: ctx.applicationId,
      environment: ctx.environment,
      installationId: ctx.installationId,
      tokenHash: sha256Hex(requestToken),
      status: "pending",
      displayName,
      email,
      reason,
      metadata,
      appVersion: ctx.appVersion,
      buildNumber: ctx.buildNumber,
      platform: null,
      profileIds: [...config.defaultProfileIds],
      groupIds: [...config.defaultGroupIds],
      capabilityGrants: [...config.defaultCapabilityGrants],
      authorizationDurationSeconds: config.defaultAuthorizationDurationSeconds,
      adminNotes: [],
      decision: { decidedBy: null, decidedAt: null, approvalExpiresAt: null, denialReason: null },
      consumedAt: null,
      consumedSessionId: null,
      history: [{ at: now, actor: `installation:${ctx.installationId}`, action: "created" }],
      createdAt: now,
      updatedAt: now,
    };
    await this.store.create("access-requests", ctx.applicationId, id, record, ctx.environment);
    await this.audit("access_request.created", ctx.applicationId, ctx.environment, "access_request", id, `installation:${ctx.installationId}`, { appVersion: ctx.appVersion });
    await this.core.events.emit("access_request.created", { requestId: id, installationId: ctx.installationId, appVersion: ctx.appVersion }, { applicationId: ctx.applicationId, environment: ctx.environment });
    void app;
    return {
      requestId: id,
      status: "pending",
      requestToken,
      createdAt: now,
      message: "The access request was submitted. Keep the request token: it is required to check status and claim an approval. It is shown only once.",
    };
  }

  private async requireOwnedRequest(applicationId: string, environment: APEnvironment, requestId: string, requestToken: string, installationId: string): Promise<AccessRequestRecord> {
    const stored = await this.store.require<AccessRequestRecord>("access-requests", applicationId, requestId, environment);
    const record = stored.value;
    const tokenOk = constantTimeEqual(sha256Hex(requestToken), record.tokenHash);
    // Generic not-found for foreign installations prevents status enumeration.
    if (!tokenOk || record.installationId !== installationId) {
      throw new NotFoundError("The access request was not found.");
    }
    if (record.status === "pending" && record.decision.approvalExpiresAt && new Date(record.decision.approvalExpiresAt).getTime() <= this.now().getTime()) {
      const expired = await this.store.update<AccessRequestRecord>("access-requests", applicationId, requestId, (current) => ({ ...current, status: "expired" }), environment);
      return expired.value;
    }
    return record;
  }

  async getAccessRequestForInstallation(context: Record<string, unknown>, requestId: string, requestToken: string): Promise<{ requestId: string; status: string; message: string | null; approvalExpiresAt: string | null; createdAt: string }> {
    const ctx = parsePublicContext(context);
    if (!requestToken) throw new ValidationError("requestToken is required.");
    const record = await this.requireOwnedRequest(ctx.applicationId, ctx.environment, requestId, requestToken, ctx.installationId);
    const messages: Record<string, string> = {
      pending: "The access request is waiting for administrator review.",
      approved: "The access request was approved. Claim the authorization before the approval expires.",
      denied: record.decision.denialReason || "The access request was denied.",
      expired: "The access request or its approval has expired.",
      cancelled: "The access request was cancelled.",
      revoked: "The access request was revoked.",
      completed: "The access request was already used to establish an authorization.",
    };
    return {
      requestId: record.id,
      status: record.status,
      message: messages[record.status] ?? null,
      approvalExpiresAt: record.decision.approvalExpiresAt,
      createdAt: record.createdAt,
    };
  }

  async cancelAccessRequestByInstallation(context: Record<string, unknown>, requestId: string, requestToken: string): Promise<{ requestId: string; status: string }> {
    const ctx = parsePublicContext(context);
    const record = await this.requireOwnedRequest(ctx.applicationId, ctx.environment, requestId, requestToken, ctx.installationId);
    if (record.status !== "pending") throw new ConflictError("Only pending access requests can be cancelled.", "request_not_pending");
    const result = await this.store.update<AccessRequestRecord>(
      "access-requests",
      ctx.applicationId,
      requestId,
      (current, now) => ({
        ...current,
        status: "cancelled",
        history: [...current.history, { at: now, actor: `installation:${ctx.installationId}`, action: "cancelled" }],
        updatedAt: now,
      }),
      ctx.environment
    );
    return { requestId, status: result.value.status };
  }

  /** Establishes a signed authorization for an approved request without an access code. */
  async claimApprovedAccessRequest(context: Record<string, unknown>, requestId: string, requestToken: string): Promise<{
    authorizationToken: string;
    authorizationId: string;
    sessionId: string;
    expiresAt: string;
    policyToken: string;
    status: string;
  }> {
    const ctx = parsePublicContext(context);
    if (!requestToken) throw new ValidationError("requestToken is required.");
    const record = await this.requireOwnedRequest(ctx.applicationId, ctx.environment, requestId, requestToken, ctx.installationId);
    if (record.status !== "approved") throw new ConflictError("The access request is not approved.", "request_not_approved");
    if (record.decision.approvalExpiresAt && new Date(record.decision.approvalExpiresAt).getTime() <= this.now().getTime()) {
      await this.store.update<AccessRequestRecord>("access-requests", ctx.applicationId, requestId, (current) => ({ ...current, status: "expired" }), ctx.environment);
      throw new ConflictError("The approval has expired.", "approval_expired");
    }
    const { app, policy } = await this.core.requireEnvironment(ctx.applicationId, ctx.environment);
    const emergency = await loadEmergencyPolicy(this.storage, ctx.applicationId, ctx.environment);
    if (emergency?.revokeAuthorizations && emergency.revocationCutoffAt && new Date(record.decision.decidedAt ?? record.createdAt).getTime() < new Date(emergency.revocationCutoffAt).getTime()) {
      throw new ApiError(403, "authorization_revoked", "The approval was revoked by an emergency policy.");
    }
    const device = await this.core.devices.get(ctx.applicationId, ctx.environment, ctx.installationId);
    if (device?.revoked) throw new ApiError(403, "device_revoked", "This installation has been revoked.");
    if (policy.mode === "emergency_lockdown") throw new ApiError(423, "locked_down", "Access is temporarily locked down.");
    if (policy.mode === "maintenance") throw new ApiError(423, "maintenance", policy.maintenanceMessage || "The application is in maintenance mode.");
    const maintenancePolicies = await loadMaintenancePolicies(this.storage, ctx.applicationId, ctx.environment);
    const maintenance = isMaintenanceActiveFor(maintenancePolicies, {
      environment: ctx.environment,
      platform: device?.platform ?? null,
      appVersion: ctx.appVersion,
      now: this.now(),
      profileIds: record.profileIds,
      installationId: ctx.installationId,
    });
    if (maintenance.active) throw new ApiError(423, "maintenance", maintenance.message || "The application is in maintenance mode.");

    const now = this.now();
    const sessionId = randomId("ap_ses", 10);
    const authorizationId = randomId("ap_aut", 10);
    const durationSeconds = record.authorizationDurationSeconds ?? policy.sessionDurationSeconds;
    const session: SessionRecord = {
      schemaVersion: 1,
      id: sessionId,
      applicationId: ctx.applicationId,
      environment: ctx.environment,
      authorizationId,
      codeId: null,
      installationId: ctx.installationId,
      deviceBound: policy.deviceBindingRequired,
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + durationSeconds * 1000).toISOString(),
      lastVerifiedAt: now.toISOString(),
      revoked: false,
      revokedAt: null,
      revocationReason: null,
      policyRevision: policy.revision,
      authorizationGeneration: policy.authorizationGeneration,
      appVersion: ctx.appVersion,
      buildNumber: ctx.buildNumber,
      bundleIdentifier: ctx.bundleIdentifier,
      accountId: ctx.accountId,
      capabilityGrants: record.capabilityGrants,
      capabilityDenies: [],
      profileIds: record.profileIds,
      groupIds: record.groupIds,
      accessRequestId: record.id,
    };
    // Atomically consume the approval before creating the session record.
    await this.store.update<AccessRequestRecord>(
      "access-requests",
      ctx.applicationId,
      requestId,
      (current, stamp) => {
        if (current.status !== "approved") throw new ConflictError("The access request is no longer approved.", "request_not_approved");
        return {
          ...current,
          status: "completed",
          consumedAt: stamp,
          consumedSessionId: sessionId,
          history: [...current.history, { at: stamp, actor: `installation:${ctx.installationId}`, action: "claimed", detail: sessionId }],
          updatedAt: stamp,
        };
      },
      ctx.environment
    );
    await this.core.sessions.create(session);
    for (const groupId of record.groupIds) {
      try {
        await this.addGroupMember(ctx.applicationId, groupId, { memberId: ctx.installationId, memberType: "installation", environment: ctx.environment }, `access_request:${record.id}`);
      } catch {
        // The session entitlements already carry group membership; the record is additive.
      }
    }
    await this.core.devices.markAuthorized(ctx.applicationId, ctx.environment, ctx.installationId, null);
    await this.core.audit.safeRecord({
      actor: `installation:${ctx.installationId}`,
      action: "access_request.claimed",
      applicationId: ctx.applicationId,
      environment: ctx.environment,
      targetType: "access_request",
      targetId: record.id,
      details: { sessionId },
    });
    await this.core.events.emit("authorization.granted", { authorizationId, sessionId, installationId: ctx.installationId, accessRequestId: record.id }, { applicationId: ctx.applicationId, environment: ctx.environment });
    await this.core.events.emit("session.created", { sessionId, installationId: ctx.installationId, expiresAt: session.expiresAt }, { applicationId: ctx.applicationId, environment: ctx.environment });
    const effectivePolicy = { ...policy, provisioningEnabled: policy.provisioningEnabled && app.provisioningEnabled };
    const { signPolicyToken } = await import("./signing");
    return {
      authorizationToken: signAuthorizationToken(session, this.config, { now }),
      authorizationId,
      sessionId,
      expiresAt: session.expiresAt,
      policyToken: signPolicyToken(effectivePolicy, this.config, now),
      status: "authorized",
    };
  }

  async listAccessRequests(applicationId: string, environment: APEnvironment, query: { status?: string | null; search?: string | null; limit?: number; cursor?: string | null } = {}): Promise<{ items: AccessRequestRecord[]; nextCursor: string | null }> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<AccessRequestRecord>("access-requests", applicationId, environment);
    let items = records.map((record) => record.value).filter((record) => record.id !== "_config");
    if (query.status && query.status !== "all") items = items.filter((record) => record.status === query.status);
    if (query.search) {
      const needle = query.search.toLowerCase();
      items = items.filter((record) => `${record.id} ${record.installationId} ${record.displayName ?? ""} ${record.email ?? ""} ${record.reason ?? ""}`.toLowerCase().includes(needle));
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return this.store.paginateRecords(items, { limit: query.limit ?? 50, cursor: query.cursor ?? null });
  }

  async getAccessRequest(applicationId: string, environment: APEnvironment, requestId: string): Promise<AccessRequestRecord> {
    return (await this.store.require<AccessRequestRecord>("access-requests", applicationId, requestId, environment)).value;
  }

  async decideAccessRequest(applicationId: string, environment: APEnvironment, requestId: string, body: unknown, actor: string): Promise<AccessRequestRecord> {
    const data = requireRecord(body, "Access request decision");
    const action = data.action;
    if (action !== "approve" && action !== "deny" && action !== "revoke" && action !== "note") {
      throw new ValidationError("action must be approve, deny, revoke, or note.");
    }
    if ((action === "approve" || action === "deny" || action === "revoke") && (await this.core.security.policy()).sensitiveOperationConfirmation && data.confirm !== true) {
      throw new ValidationError("This sensitive administrator action requires confirmation (confirm: true).");
    }
    const config = await this.getAccessRequestConfig(applicationId, environment);
    const now = this.now().toISOString();
    const result = await this.store.update<AccessRequestRecord>(
      "access-requests",
      applicationId,
      requestId,
      (current, stamp) => {
        const history = [...current.history, { at: stamp, actor: `admin:${actor}`, action, detail: optionalText(data.note, "note", 500) ?? undefined }];
        if (action === "note") {
          const note = text(data.note, "note", 1, 1000);
          return { ...current, adminNotes: [...current.adminNotes, note], history, updatedAt: stamp };
        }
        if (current.status !== "pending" && action !== "revoke") {
          throw new ConflictError("Only pending access requests can be approved or denied.", "request_not_pending");
        }
        if (action === "revoke") {
          if (current.status !== "approved" && current.status !== "completed") throw new ConflictError("Only approved requests can be revoked.", "request_not_approved");
          return { ...current, status: "revoked", history, updatedAt: stamp };
        }
        if (action === "approve") {
          const profileIds = data.profileIds !== undefined ? identifierList(data.profileIds, "profileIds") : current.profileIds;
          const groupIds = data.groupIds !== undefined ? identifierList(data.groupIds, "groupIds") : current.groupIds;
          const capabilityGrants = data.capabilityGrants !== undefined ? identifierList(data.capabilityGrants, "capabilityGrants") : current.capabilityGrants;
          const authorizationDurationSeconds = data.authorizationDurationSeconds !== undefined ? optionalInteger(data.authorizationDurationSeconds, "authorizationDurationSeconds", 60, 315_360_000) : current.authorizationDurationSeconds;
          return {
            ...current,
            status: "approved",
            profileIds,
            groupIds,
            capabilityGrants,
            authorizationDurationSeconds,
            decision: {
              decidedBy: actor,
              decidedAt: stamp,
              approvalExpiresAt: new Date(this.now().getTime() + config.approvalExpirationSeconds * 1000).toISOString(),
              denialReason: null,
            },
            history,
            updatedAt: stamp,
          };
        }
        return {
          ...current,
          status: "denied",
          decision: {
            decidedBy: actor,
            decidedAt: stamp,
            approvalExpiresAt: null,
            denialReason: optionalText(data.reason, "reason", 500),
          },
          history,
          updatedAt: stamp,
        };
      },
      environment
    );
    const record = result.value;
    if (action === "approve" || action === "deny" || action === "revoke") {
      await this.audit(`access_request.${action === "approve" ? "approved" : action === "deny" ? "denied" : "revoked"}`, applicationId, environment, "access_request", requestId, actor, {
        profileIds: record.profileIds.length,
        groupIds: record.groupIds.length,
        capabilityGrants: record.capabilityGrants.length,
      });
      await this.core.events.emit(
        action === "approve" ? "access_request.approved" : action === "deny" ? "access_request.denied" : "authorization.revoked",
        { requestId, installationId: record.installationId, status: record.status },
        { applicationId, environment }
      );
    }
    void now;
    return record;
  }

  // MARK: - Maintenance

  async listMaintenancePolicies(applicationId: string, environment: APEnvironment): Promise<MaintenancePolicyRecord[]> {
    const records = await this.store.list<MaintenancePolicyRecord>("maintenance", applicationId, environment);
    return records
      .map((record) => record.value)
      .filter((record) => record && typeof record.id === "string" && Array.isArray(record.platforms) && record.id !== "emergency")
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async saveMaintenancePolicy(applicationId: string, environment: APEnvironment, policyId: string | null, body: unknown, actor: string): Promise<MaintenancePolicyRecord> {
    const data = requireRecord(body, "Maintenance policy");
    const app = await this.core.applications.require(applicationId);
    const environments = data.environments !== undefined ? environmentList(data.environments, "environments") : [environment];
    for (const env of environments) if (!app.environments.includes(env)) throw new ValidationError(`The application is not configured for ${env}.`);
    const platforms = identifierList(data.platforms, "platforms", 20).map((item) => item.toLowerCase());
    const channelKeys = identifierList(data.channelKeys, "channelKeys", 50);
    const versions = identifierList(data.versions, "versions", 50);
    const supportURL = optionalText(data.supportURL, "supportURL", 500);
    if (supportURL) {
      try {
        const url = new URL(supportURL);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("bad");
      } catch {
        throw new ValidationError("supportURL must be a valid http or https URL.");
      }
    }
    const startsAt = optionalDate(data.startsAt, "startsAt");
    const expectedEndAt = optionalDate(data.expectedEndAt, "expectedEndAt");
    if (startsAt && expectedEndAt && new Date(expectedEndAt).getTime() <= new Date(startsAt).getTime()) {
      throw new ValidationError("expectedEndAt must be after startsAt.");
    }
    const common = {
      name: text(data.name, "name", 1, 100),
      reason: optionalText(data.reason, "reason", 500) ?? "",
      message: optionalText(data.message, "message", 1000) ?? "",
      supportURL,
      platforms,
      channelKeys,
      versions,
      startsAt,
      expectedEndAt,
      restrictedAccess: data.restrictedAccess === true,
      allowedProfileIds: identifierList(data.allowedProfileIds, "allowedProfileIds"),
      allowedInstallationIds: identifierList(data.allowedInstallationIds, "allowedInstallationIds"),
      enabled: data.enabled !== undefined ? optionalBoolean(data.enabled, "enabled") ?? true : true,
    };
    let saved: MaintenancePolicyRecord | null = null;
    for (const env of environments) {
      const existing = policyId
        ? await this.store.get<MaintenancePolicyRecord>("maintenance", applicationId, policyId, env)
        : null;
      const now = this.now().toISOString();
      const id = policyId ?? randomId("ap_mnt", 8);
      const record: MaintenancePolicyRecord = {
        schemaVersion: 1,
        id,
        applicationId,
        environment: env,
        ...common,
        enabled: existing ? (data.enabled !== undefined ? common.enabled : existing.value.enabled) : common.enabled,
        createdAt: existing?.value.createdAt ?? now,
        updatedAt: now,
        updatedBy: actor,
      };
      await this.storage.put(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${env}/maintenance/${id}.json`, record);
      saved = record;
      await this.audit("maintenance.policy_saved", applicationId, env, "maintenance", id, actor, { name: record.name, enabled: record.enabled, restrictedAccess: record.restrictedAccess });
      if (record.enabled) {
        await this.core.events.emit("maintenance.started", { policyId: id, name: record.name, startsAt: record.startsAt, expectedEndAt: record.expectedEndAt }, { applicationId, environment: env });
      } else {
        await this.core.events.emit("maintenance.ended", { policyId: id, name: record.name }, { applicationId, environment: env });
      }
    }
    if (!saved) throw new StorageFailureError("Maintenance policy update did not complete.");
    return saved;
  }

  async deleteMaintenancePolicy(applicationId: string, environment: APEnvironment, policyId: string, actor: string): Promise<void> {
    await this.store.require<MaintenancePolicyRecord>("maintenance", applicationId, policyId, environment);
    await this.store.delete("maintenance", applicationId, policyId, environment);
    await this.audit("maintenance.policy_deleted", applicationId, environment, "maintenance", policyId, actor);
    await this.core.events.emit("maintenance.ended", { policyId }, { applicationId, environment });
  }

  async maintenanceState(applicationId: string, environment: APEnvironment, context: { installationId?: string; platform?: string | null; appVersion?: string; profileIds?: string[] } = {}): Promise<ReturnType<typeof evaluateMaintenance> & { emergency: EmergencyPolicyRecord | null }> {
    const policies = await this.loadMaintenanceList(applicationId, environment);
    const state = evaluateMaintenance(policies, {
      environment,
      platform: context.platform ?? null,
      appVersion: context.appVersion ?? "0.0.0",
      now: this.now(),
      channelKey: null,
      profileIds: context.profileIds ?? [],
      installationId: context.installationId ?? "anonymous",
    });
    return { ...state, emergency: await loadEmergencyPolicy(this.storage, applicationId, environment) };
  }

  private async loadMaintenanceList(applicationId: string, environment: APEnvironment): Promise<MaintenancePolicyRecord[]> {
    const records = await this.store.list<MaintenancePolicyRecord>("maintenance", applicationId, environment);
    return records.map((record) => record.value).filter((record) => record && typeof record.id === "string" && record.id !== "emergency" && Array.isArray(record.platforms));
  }

  async setEmergencyPolicy(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<{ emergency: EmergencyPolicyRecord; revokedSessions: number }> {
    const data = requireRecord(body, "Emergency policy");
    const policy = await this.core.security.policy();
    if (policy.sensitiveOperationConfirmation && data.confirm !== true) {
      throw new ValidationError("Emergency controls require explicit confirmation (confirm: true).");
    }
    const suspendRedemptions = data.suspendRedemptions === true;
    const suspendAccessRequests = data.suspendAccessRequests === true;
    const revokeAuthorizations = data.revokeAuthorizations === true;
    const reason = optionalText(data.reason, "reason", 500) ?? "";
    const now = this.now();
    let revokedSessions = 0;
    if (revokeAuthorizations) {
      await this.core.policies.update(applicationId, environment, { invalidateAllSessions: true }, actor);
      revokedSessions = await this.core.sessions.revokeAllActive(applicationId, environment, "emergency_revoked");
      await this.core.events.emit("authorization.revoked", { reason: "emergency_revoked", revokedSessions }, { applicationId, environment });
    }
    const record: EmergencyPolicyRecord = {
      schemaVersion: 1,
      applicationId,
      environment,
      suspendRedemptions,
      suspendAccessRequests,
      revokeAuthorizations,
      revocationCutoffAt: revokeAuthorizations ? now.toISOString() : null,
      reason,
      updatedAt: now.toISOString(),
      updatedBy: actor,
    };
    await this.storage.put(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/maintenance/emergency.json`, record);
    await this.audit("maintenance.emergency_updated", applicationId, environment, "emergency", environment, actor, {
      suspendRedemptions,
      suspendAccessRequests,
      revokeAuthorizations,
      revokedSessions,
    });
    await this.securityRecord({
      type: "revoked_authorization_attempt",
      severity: revokeAuthorizations ? "high" : "medium",
      applicationId,
      environment,
      actor: `admin:${actor}`,
      message: "Emergency access controls were updated by an administrator.",
      metadata: { suspendRedemptions, suspendAccessRequests, revokeAuthorizations, revokedSessions },
    });
    return { emergency: record, revokedSessions };
  }

  async clearEmergencyPolicy(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<EmergencyPolicyRecord> {
    const data = body === undefined || body === null ? {} : requireRecord(body, "Clear emergency");
    if (data.confirm !== true) throw new ValidationError("Clearing emergency controls requires explicit confirmation (confirm: true).");
    const now = this.now().toISOString();
    const record: EmergencyPolicyRecord = {
      schemaVersion: 1,
      applicationId,
      environment,
      suspendRedemptions: false,
      suspendAccessRequests: false,
      revokeAuthorizations: false,
      revocationCutoffAt: null,
      reason: optionalText(data.reason, "reason", 500) ?? "",
      updatedAt: now,
      updatedBy: actor,
    };
    await this.storage.put(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/maintenance/emergency.json`, record);
    await this.audit("maintenance.emergency_cleared", applicationId, environment, "emergency", environment, actor, {});
    return record;
  }

  // MARK: - Announcements

  async listAnnouncements(applicationId: string, environment: APEnvironment): Promise<AnnouncementRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.store.list<AnnouncementRecord>("announcements", applicationId, environment);
    return records.map((record) => record.value).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async saveAnnouncement(applicationId: string, environment: APEnvironment, announcementId: string | null, body: unknown, actor: string): Promise<AnnouncementRecord> {
    const data = requireRecord(body, "Announcement");
    await this.core.applications.requireActive(applicationId);
    const title = text(data.title, "title", 1, 160);
    const message = text(data.message, "message", 1, 2000);
    const priority = typeof data.priority === "string" ? data.priority : "normal";
    if (!["low", "normal", "high", "critical"].includes(priority)) throw new ValidationError("priority must be low, normal, high, or critical.");
    const kind = typeof data.kind === "string" ? data.kind : "general";
    if (!["general", "maintenance", "release", "security", "developer"].includes(kind)) throw new ValidationError("kind is invalid.");
    const activationAt = optionalDate(data.activationAt, "activationAt");
    const expiresAt = optionalDate(data.expiresAt, "expiresAt");
    if (activationAt && expiresAt && new Date(expiresAt).getTime() <= new Date(activationAt).getTime()) {
      throw new ValidationError("expiresAt must be after activationAt.");
    }
    let action: AnnouncementRecord["action"] = null;
    if (data.action !== undefined && data.action !== null) {
      const raw = requireRecord(data.action, "action");
      const label = text(raw.label, "action.label", 1, 60);
      const urlString = text(raw.url, "action.url", 1, 500);
      let parsed: URL;
      try {
        parsed = new URL(urlString);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("bad");
      } catch {
        throw new ValidationError("action.url must be a valid http or https URL.");
      }
      action = { label, url: parsed.toString() };
    }
    const platforms = identifierList(data.platforms, "platforms", 20).map((item) => item.toLowerCase());
    const groupIds = identifierList(data.groupIds, "groupIds");
    const channelKeys = identifierList(data.channelKeys, "channelKeys", 50);
    const dismissalPolicy = data.dismissalPolicy ?? "dismissible";
    if (dismissalPolicy !== "dismissible" && dismissalPolicy !== "sticky") throw new ValidationError("dismissalPolicy must be dismissible or sticky.");
    const dismissDurationSeconds = optionalInteger(data.dismissDurationSeconds, "dismissDurationSeconds", 60, 31_536_000);
    const archived = data.archived === true;
    const now = this.now().toISOString();
    const existing = announcementId ? await this.store.get<AnnouncementRecord>("announcements", applicationId, announcementId, environment) : null;
    const id = announcementId ?? randomId("ap_ann", 8);
    const record: AnnouncementRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      environment,
      title,
      message,
      priority: priority as AnnouncementRecord["priority"],
      kind: kind as AnnouncementRecord["kind"],
      activationAt,
      expiresAt,
      platforms,
      groupIds,
      channelKeys,
      action,
      dismissalPolicy,
      dismissDurationSeconds,
      archived,
      createdAt: existing?.value.createdAt ?? now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.storage.put(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/announcements/${id}.json`, record);
    await this.audit("announcement.saved", applicationId, environment, "announcement", id, actor, { archived, priority });
    return record;
  }

  async deleteAnnouncement(applicationId: string, environment: APEnvironment, announcementId: string, actor: string): Promise<void> {
    await this.store.require<AnnouncementRecord>("announcements", applicationId, announcementId, environment);
    await this.store.delete("announcements", applicationId, announcementId, environment);
    await this.audit("announcement.deleted", applicationId, environment, "announcement", announcementId, actor);
  }

  async activeAnnouncements(applicationId: string, environment: APEnvironment, context: { platform?: string | null; groupIds?: string[]; channelKey?: string | null } = {}): Promise<AnnouncementRecord[]> {
    const { evaluateAnnouncements } = await import("./policy-engine");
    const announcements = await this.listAnnouncements(applicationId, environment);
    return evaluateAnnouncements(announcements, {
      environment,
      platform: context.platform ?? null,
      groupIds: context.groupIds ?? [],
      channelKey: context.channelKey ?? null,
      now: this.now(),
    });
  }

  // MARK: - Schedules

  async listSchedules(applicationId: string, environment: APEnvironment): Promise<ScheduleRecord[]> {
    const records = await this.store.list<ScheduleRecord>("schedules", applicationId, environment);
    return records.map((record) => record.value).sort((a, b) => a.runAt.localeCompare(b.runAt));
  }

  async saveSchedule(applicationId: string, environment: APEnvironment, scheduleId: string | null, body: unknown, actor: string): Promise<ScheduleRecord> {
    const data = requireRecord(body, "Schedule");
    const operationTypes = [
      "code.activate",
      "code.expire",
      "policy.activate",
      "maintenance.window",
      "feature.activate",
      "configuration.publish",
      "rollout.change",
      "announcement.activate",
      "capability.grant.expire",
    ];
    if (typeof data.operationType !== "string" || !operationTypes.includes(data.operationType)) {
      throw new ValidationError("Unsupported operationType.");
    }
    const runAt = optionalDate(data.runAt, "runAt");
    if (!runAt) throw new ValidationError("runAt is required.");
    if (data.payload !== undefined && (typeof data.payload !== "object" || data.payload === null || Array.isArray(data.payload))) {
      throw new ValidationError("payload must be a JSON object.");
    }
    const now = this.now().toISOString();
    const existing = scheduleId ? await this.store.get<ScheduleRecord>("schedules", applicationId, scheduleId, environment) : null;
    const id = scheduleId ?? randomId("ap_sch", 8);
    const temporal = ["code.activate", "code.expire", "policy.activate", "maintenance.window", "feature.activate", "configuration.publish", "announcement.activate", "rollout.change"].includes(data.operationType);
    const record: ScheduleRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      environment,
      name: text(data.name, "name", 1, 100),
      operationType: data.operationType as ScheduleRecord["operationType"],
      targetId: optionalText(data.targetId, "targetId", 128),
      runAt,
      payload: (data.payload as Record<string, unknown>) ?? {},
      requiresWorker: data.requiresWorker !== undefined ? data.requiresWorker === true : !temporal,
      status: data.status === "cancelled" ? "cancelled" : existing?.value.status === "executed" ? "executed" : "pending",
      executedAt: existing?.value.executedAt ?? null,
      result: existing?.value.result ?? null,
      createdAt: existing?.value.createdAt ?? now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.storage.put(`applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/schedules/${id}.json`, record);
    await this.audit("schedule.saved", applicationId, environment, "schedule", id, actor, { operationType: record.operationType, runAt });
    return record;
  }

  async deleteSchedule(applicationId: string, environment: APEnvironment, scheduleId: string, actor: string): Promise<void> {
    await this.store.require<ScheduleRecord>("schedules", applicationId, scheduleId, environment);
    await this.store.delete("schedules", applicationId, scheduleId, environment);
    await this.audit("schedule.deleted", applicationId, environment, "schedule", scheduleId, actor);
  }

  /**
   * Executes due operations that require active processing. Time-window based
   * state (code activation, announcement windows, maintenance windows, flag
   * activation and expiry) is evaluated from timestamps without this worker.
   */
  async runDueSchedules(actor: string, options: { applicationId?: string | null; environment?: APEnvironment | null } = {}): Promise<{
    checkedAt: string;
    processed: { id: string; operationType: string; status: string; result: string }[];
  }> {
    const now = this.now();
    const apps = options.applicationId
      ? [await this.core.applications.require(options.applicationId)]
      : await this.core.applications.list();
    const processed: { id: string; operationType: string; status: string; result: string }[] = [];
    for (const app of apps) {
      for (const environment of app.environments) {
        if (options.environment && options.environment !== environment) continue;
        const schedules = await this.listSchedules(app.id, environment);
        for (const schedule of schedules) {
          if (schedule.status !== "pending") continue;
          if (new Date(schedule.runAt).getTime() > now.getTime()) continue;
          let status: "executed" | "failed" = "executed";
          let result = "Executed.";
          try {
            result = await this.executeSchedule(app.id, environment, schedule, actor);
          } catch (error) {
            status = "failed";
            result = error instanceof Error ? error.message.slice(0, 300) : "Execution failed.";
          }
          await this.storage.updateJson<ScheduleRecord>(
            `applications/${assertSafeSegment(app.id, "application identifier")}/environments/${environment}/schedules/${schedule.id}.json`,
            (current, stamp) => (current ? { ...current, status, executedAt: stamp, result, updatedAt: stamp } : current)
          );
          processed.push({ id: schedule.id, operationType: schedule.operationType, status, result });
        }
      }
    }
    if (processed.length > 0) {
      await this.audit("scheduler.run", options.applicationId ?? null, options.environment ?? null, "scheduler", null, actor, { processed: processed.length });
    }
    return { checkedAt: now.toISOString(), processed };
  }

  private async executeSchedule(applicationId: string, environment: APEnvironment, schedule: ScheduleRecord, actor: string): Promise<string> {
    const prefix = `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}`;
    switch (schedule.operationType) {
      case "code.activate":
      case "code.expire": {
        if (!schedule.targetId) throw new Error("targetId (code ID) is required.");
        const found = await this.core.codes.findById(applicationId, environment, schedule.targetId);
        await this.storage.updateJson<CodeRecord>(this.storage.relative(found.pathname), (current, stamp) => {
          if (!current) return null;
          if (schedule.operationType === "code.activate") {
            return { ...current, activationAt: stamp, updatedAt: stamp };
          }
          return { ...current, expiresAt: stamp, updatedAt: stamp };
        });
        return "Code schedule applied.";
      }
      case "policy.activate": {
        const patch = schedule.payload ?? {};
        await this.core.policies.update(applicationId, environment, patch, actor);
        await this.core.events.emit("policy.activated", { scheduleId: schedule.id, fields: Object.keys(patch) }, { applicationId, environment });
        return "Policy updated.";
      }
      case "maintenance.window": {
        const mode = schedule.payload.mode === "end" ? "end" : "start";
        const policyId = schedule.targetId;
        if (!policyId) throw new Error("targetId (maintenance policy ID) is required.");
        const existing = await this.store.get<MaintenancePolicyRecord>("maintenance", applicationId, policyId, environment);
        if (mode === "start") {
          if (!existing) throw new Error("Maintenance policy not found.");
          await this.storage.updateJson<MaintenancePolicyRecord>(`${prefix}/maintenance/${policyId}.json`, (current, stamp) =>
            current ? { ...current, enabled: true, startsAt: current.startsAt ?? stamp, updatedAt: stamp, updatedBy: actor } : current
          );
          await this.core.events.emit("maintenance.started", { policyId, scheduled: true }, { applicationId, environment });
          return "Maintenance window enabled.";
        }
        if (existing) {
          await this.storage.updateJson<MaintenancePolicyRecord>(`${prefix}/maintenance/${policyId}.json`, (current, stamp) =>
            current ? { ...current, enabled: false, expectedEndAt: stamp, updatedAt: stamp, updatedBy: actor } : current
          );
        }
        await this.core.events.emit("maintenance.ended", { policyId, scheduled: true }, { applicationId, environment });
        return "Maintenance window ended.";
      }
      case "feature.activate": {
        if (!schedule.targetId) throw new Error("targetId (feature flag ID) is required.");
        const enabled = schedule.payload.enabled !== false;
        await this.storage.updateJson<import("./advanced-models").FeatureFlagRecord>(`${prefix}/feature-flags/${schedule.targetId}.json`, (current, stamp) =>
          current ? { ...current, enabled, activationAt: enabled ? (current.activationAt ?? stamp) : current.activationAt, updatedAt: stamp, updatedBy: actor, revision: current.revision + 1 } : current
        );
        await this.core.events.emit(enabled ? "feature.enabled" : "feature.disabled", { flagId: schedule.targetId, scheduled: true }, { applicationId, environment });
        return `Feature flag ${enabled ? "enabled" : "disabled"}.`;
      }
      case "configuration.publish": {
        const advanced = this as unknown as { publishConfiguration?: (appId: string, env: APEnvironment, body: unknown, actor: string) => Promise<unknown> };
        if (typeof advanced.publishConfiguration === "function") {
          await advanced.publishConfiguration(applicationId, environment, { note: "Scheduled publication" }, actor);
          return "Configuration published.";
        }
        throw new Error("Configuration publication is not available in this scheduler context.");
      }
      case "announcement.activate": {
        if (!schedule.targetId) throw new Error("targetId (announcement ID) is required.");
        await this.storage.updateJson<AnnouncementRecord>(`${prefix}/announcements/${schedule.targetId}.json`, (current, stamp) =>
          current ? { ...current, archived: false, activationAt: stamp, updatedAt: stamp, updatedBy: actor } : current
        );
        return "Announcement activated.";
      }
      case "rollout.change": {
        if (!schedule.targetId) throw new Error("targetId (rollout ID) is required.");
        const percentage = optionalInteger(schedule.payload.percentage, "payload.percentage", 0, 100);
        if (percentage === null) throw new Error("payload.percentage is required.");
        const now = this.now().toISOString();
        await this.storage.updateJson<import("./advanced-models").RolloutRecord>(`${prefix}/rollouts/${schedule.targetId}.json`, (current, stamp) =>
          current ? { ...current, scheduledChanges: [...current.scheduledChanges, { at: now, percentage }], updatedAt: stamp, updatedBy: actor } : current
        );
        return `Rollout change recorded (${percentage}%).`;
      }
      case "capability.grant.expire": {
        const grantId = schedule.targetId;
        if (!grantId) throw new Error("targetId (grant ID) is required.");
        await this.revokeCapabilityGrant(applicationId, grantId, actor).catch((error) => {
          if (error instanceof NotFoundError) return;
          throw error;
        });
        return "Capability grant expired.";
      }
      default:
        throw new Error("Unsupported schedule operation.");
    }
  }

  // MARK: - Misc

  async verifyProfileAssignmentForCode(applicationId: string, environment: APEnvironment, code: CodeRecord): Promise<{ profileIds: string[]; excluded: string[] }> {
    const profiles = await this.store.list<ProvisioningProfileRecord>("profiles", applicationId);
    const excluded: string[] = [];
    const resolution = resolveProfiles(profiles.map((record) => record.value), code.profileIds ?? [], {
      environment,
      now: this.now(),
      appVersion: "0.0.0",
      buildNumber: "0",
      excludedProfileIds: excluded,
    });
    return { profileIds: resolution.applicable.map((profile) => profile.id), excluded };
  }

  entitlementsFromCode(code: CodeRecord): ReturnType<typeof entitlementsFromCode> {
    return entitlementsFromCode(code);
  }

  entitlementsFromSession(session: SessionRecord | null): ReturnType<typeof entitlementsFromSession> {
    return entitlementsFromSession(session);
  }

  async activeSessionFor(applicationId: string, environment: APEnvironment, installationId: string): Promise<SessionRecord | null> {
    return findActiveSession(this.storage, applicationId, environment, installationId, this.now());
  }
}

export { optionalBoolean as parseOptionalBoolean, optionalDate as parseOptionalDate, optionalInteger as parseOptionalInteger, optionalText as parseOptionalText, environmentList as parseEnvironmentList };
export type { SecurityEventRecord };
