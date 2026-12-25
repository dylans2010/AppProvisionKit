import type { APEnvironment } from "../../types/contracts";
import { ConflictError, NotFoundError } from "./errors";
import type { CodeRecord, SessionRecord, DeviceRecord } from "./models";
import type {
  AccessGroupMembershipRecord,
  AccessGroupRecord,
  CapabilityGrantRecord,
  EmergencyPolicyRecord,
  MaintenancePolicyRecord,
  ProvisioningProfileAssignmentRecord,
  ProvisioningProfileRecord,
  RolloutRecord,
} from "./advanced-models";
import {
  activeGroupIds,
  evaluateCapabilities,
  evaluateMaintenance,
  resolveProfiles,
  type EvaluationContext,
  type RolloutLookup,
} from "./policy-engine";
import { assertSafeSegment, type BlobStorageManager } from "./storage";
import { sha256Hex } from "./crypto";

export interface SessionEntitlements {
  capabilityGrants: string[];
  capabilityDenies: string[];
  profileIds: string[];
  groupIds: string[];
}

export interface AdvancedContextInput {
  installationId: string;
  platform?: string | null;
  appVersion?: string | null;
  buildNumber?: string | null;
  accountId?: string | null;
  channelKey?: string | null;
}

function uniqueSorted(values: (string | undefined | null)[]): string[] {
  return Array.from(new Set(values.filter((value): value is string => typeof value === "string" && value.length > 0))).sort();
}

export function entitlementsFromSession(session: SessionRecord | null): SessionEntitlements {
  return {
    capabilityGrants: uniqueSorted(session?.capabilityGrants ?? []),
    capabilityDenies: uniqueSorted(session?.capabilityDenies ?? []),
    profileIds: uniqueSorted(session?.profileIds ?? []),
    groupIds: uniqueSorted(session?.groupIds ?? []),
  };
}

export function entitlementsFromCode(code: CodeRecord): SessionEntitlements {
  return {
    capabilityGrants: uniqueSorted(code.capabilityGrants ?? []),
    capabilityDenies: uniqueSorted(code.capabilityDenies ?? []),
    profileIds: uniqueSorted(code.profileIds ?? []),
    groupIds: uniqueSorted(code.groupIds ?? []),
  };
}

/** Finds the newest non-revoked, non-expired session for an installation. */
export async function findActiveSession(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment,
  installationId: string,
  now: Date
): Promise<SessionRecord | null> {
  const records = await storage.listJson<SessionRecord>(
    `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/sessions/`
  );
  const candidates = records
    .map((record) => record.value)
    .filter(
      (session) =>
        session.installationId === installationId &&
        !session.revoked &&
        new Date(session.expiresAt).getTime() > now.getTime()
    )
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  return candidates[0] ?? null;
}

/**
 * Deterministic code upgrade merge:
 * - additive (default): capability grants, groups and profiles are unioned with the
 *   installation's existing active authorization,
 * - replace: capability grants and profiles are replaced by the new code's values
 *   (existing profiles listed in `replaceProfileIds` are kept),
 * - reject: redeeming a second code while an active authorization exists is rejected.
 * Explicit deny lists are always unioned; denies keep precedence during evaluation.
 */
export async function mergeEntitlements(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment,
  installationId: string,
  code: CodeRecord,
  existingSession: SessionRecord | null
): Promise<SessionEntitlements> {
  const incoming = entitlementsFromCode(code);
  const existing = entitlementsFromSession(existingSession);
  const policy = code.upgradePolicy ?? { mode: "additive" as const };
  if (existingSession && policy.mode === "reject") {
    throw new ConflictError("This access code cannot be combined with an existing authorization.", "code_upgrade_rejected");
  }
  const denies = uniqueSorted([...existing.capabilityDenies, ...incoming.capabilityDenies]);
  if (!existingSession) {
    return { ...incoming, capabilityDenies: denies };
  }
  if (policy.mode === "replace") {
    const keep = new Set(policy.replaceProfileIds ?? []);
    const profiles = uniqueSorted([...incoming.profileIds, ...existing.profileIds.filter((id) => keep.has(id))]);
    return {
      capabilityGrants: incoming.capabilityGrants,
      capabilityDenies: denies,
      profileIds: profiles,
      groupIds: uniqueSorted([...existing.groupIds, ...incoming.groupIds]),
    };
  }
  return {
    capabilityGrants: uniqueSorted([...existing.capabilityGrants, ...incoming.capabilityGrants]),
    capabilityDenies: denies,
    profileIds: uniqueSorted([...existing.profileIds, ...incoming.profileIds]),
    groupIds: uniqueSorted([...existing.groupIds, ...incoming.groupIds]),
  };
}

async function loadGroups(storage: BlobStorageManager, applicationId: string): Promise<AccessGroupRecord[]> {
  const records = await storage.listJson<AccessGroupRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/groups/`);
  return records.map((record) => record.value);
}

async function loadProfiles(storage: BlobStorageManager, applicationId: string): Promise<ProvisioningProfileRecord[]> {
  const records = await storage.listJson<ProvisioningProfileRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/profiles/`);
  return records.map((record) => record.value);
}

async function loadMemberships(storage: BlobStorageManager, applicationId: string, environment: APEnvironment, installationId: string): Promise<AccessGroupMembershipRecord[]> {
  const records = await storage.listJson<AccessGroupMembershipRecord>(
    `applications/${assertSafeSegment(applicationId, "application identifier")}/group-memberships/`
  );
  return records.map((record) => record.value).filter((membership) => membership.memberId === installationId && membership.environment === environment);
}

async function loadGrants(storage: BlobStorageManager, applicationId: string): Promise<CapabilityGrantRecord[]> {
  const records = await storage.listJson<CapabilityGrantRecord>(`applications/${assertSafeSegment(applicationId, "application identifier")}/capability-grants/`);
  return records.map((record) => record.value);
}

async function loadProfileAssignments(storage: BlobStorageManager, applicationId: string): Promise<ProvisioningProfileAssignmentRecord[]> {
  const records = await storage.listJson<ProvisioningProfileAssignmentRecord>(
    `applications/${assertSafeSegment(applicationId, "application identifier")}/profile-assignments/`
  );
  return records.map((record) => record.value);
}

export async function loadRollouts(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment
): Promise<RolloutLookup> {
  const records = await storage.listJson<RolloutRecord>(
    `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/rollouts/`
  );
  const byId = new Map(records.map((record) => [record.value.id, record.value]));
  return (id: string) => byId.get(id) ?? null;
}

export interface EffectiveInstallationState {
  context: EvaluationContext;
  entitlements: SessionEntitlements;
  groupIds: string[];
  profileIds: string[];
  capabilities: Record<string, import("./policy-engine").CapabilityEvaluation>;
  capabilityIds: string[];
  profiles: ProvisioningProfileRecord[];
  profileEffective: import("./policy-engine").ProfileResolution["effective"];
  groups: AccessGroupRecord[];
  grants: CapabilityGrantRecord[];
  memberships: AccessGroupMembershipRecord[];
}

/**
 * Builds the authoritative evaluation context for an installation. Group
 * memberships come only from server-side records and signed session
 * entitlements; client-supplied group data is never used.
 */
export async function buildEffectiveState(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment,
  input: AdvancedContextInput & { entitlements?: SessionEntitlements | null; now: Date }
): Promise<EffectiveInstallationState> {
  const entitlements = input.entitlements ?? { capabilityGrants: [], capabilityDenies: [], profileIds: [], groupIds: [] };
  const [groups, profiles, memberships, grants, assignments] = await Promise.all([
    loadGroups(storage, applicationId),
    loadProfiles(storage, applicationId),
    loadMemberships(storage, applicationId, environment, input.installationId),
    loadGrants(storage, applicationId),
    loadProfileAssignments(storage, applicationId),
  ]);
  const activeMemberships = memberships.filter((membership) => membership.status === "active" && (!membership.expiresAt || new Date(membership.expiresAt).getTime() > input.now.getTime()));
  const envGroups = groups.filter((group) => !group.archived && group.environments.includes(environment));
  const memberGroupIds = activeGroupIds(envGroups, memberships, input.now);
  const groupIds = uniqueSorted([...memberGroupIds, ...entitlements.groupIds]).filter((id) => envGroups.some((group) => group.id === id));

  // Installation-level profile assignments (server-side authoritative records).
  const assignedInstallationProfiles = assignments
    .filter(
      (assignment) =>
        assignment.targetType === "installation" &&
        assignment.targetId === input.installationId &&
        (assignment.environment === null || assignment.environment === environment)
    )
    .map((assignment) => assignment.profileId);
  const profileIds = uniqueSorted([...entitlements.profileIds, ...assignedInstallationProfiles]);

  const excludedProfileIds: string[] = [];
  const profileResolution = resolveProfiles(profiles, profileIds, {
    environment,
    now: input.now,
    appVersion: input.appVersion ?? "0.0.0",
    buildNumber: input.buildNumber ?? "0",
    excludedProfileIds,
  });
  const activeProfileIds = profileResolution.applicable.map((profile) => profile.id);

  const combinedProfileIds = uniqueSorted([...activeProfileIds, ...profileResolution.effective.groupIds]);
  const combinedGroupIds = uniqueSorted([...groupIds, ...profileResolution.effective.groupIds]);

  // Build the grant list relevant to this installation.
  const relevant: CapabilityGrantRecord[] = [];
  for (const grant of grants) {
    if (grant.applicationId && grant.applicationId !== applicationId) continue;
    if (grant.environment && grant.environment !== environment) continue;
    if (grant.denied) {
      const target = grant.targetId;
      const applies =
        target === "*" ||
        target === input.installationId ||
        combinedGroupIds.includes(target) ||
        combinedProfileIds.includes(target);
      if (applies) relevant.push(grant);
      continue;
    }
    switch (grant.source) {
      case "direct":
        if (grant.targetId === input.installationId) relevant.push(grant);
        break;
      case "group":
        if (combinedGroupIds.includes(grant.targetId)) relevant.push(grant);
        break;
      case "profile":
        if (combinedProfileIds.includes(grant.targetId)) relevant.push(grant);
        break;
      case "code":
      case "request":
        // Code/request grants are carried in the signed session entitlements; a
        // stored grant record for the same target is also honored.
        if (entitlements.capabilityGrants.includes(grant.targetId) || targetMatchesEntitlement(grant, entitlements)) relevant.push(grant);
        break;
    }
  }

  // Profile and group capability grants flow through evaluateCapabilities.
  const capabilities = evaluateCapabilities({
    grants: relevant,
    profiles,
    groups: envGroups,
    groupIds: combinedGroupIds,
    profileIds: activeProfileIds,
    environment,
    now: input.now,
  });
  // Explicit denies from the code/session entitlement list.
  for (const deniedId of entitlements.capabilityDenies) {
    const existing = capabilities[deniedId];
    capabilities[deniedId] = {
      capabilityId: deniedId,
      status: "denied",
      sources: Array.from(new Set([...(existing?.sources ?? []), "session:deny"])),
      expiresAt: existing?.expiresAt ?? null,
      reason: "explicit_deny",
    };
  }
  // Direct code/request capability entitlements that are not denied or expired.
  for (const capabilityId of entitlements.capabilityGrants) {
    const existing = capabilities[capabilityId];
    if (existing && (existing.status === "denied" || existing.status === "expired")) continue;
    if (existing?.status === "granted") {
      if (!existing.sources.includes("session:grant")) existing.sources.push("session:grant");
      continue;
    }
    capabilities[capabilityId] = {
      capabilityId,
      status: "granted",
      sources: ["session:grant"],
      expiresAt: null,
      reason: null,
    };
  }
  const capabilityIds = Object.values(capabilities)
    .filter((entry) => entry.status === "granted")
    .map((entry) => entry.capabilityId)
    .sort();

  const channelKey = input.channelKey ?? null;
  const context: EvaluationContext = {
    applicationId,
    environment,
    installationId: input.installationId,
    platform: input.platform ?? null,
    appVersion: input.appVersion ?? "0.0.0",
    buildNumber: input.buildNumber ?? "0",
    accountId: input.accountId ?? null,
    groupIds: combinedGroupIds,
    capabilityIds,
    profileIds: activeProfileIds,
    channelKey,
    now: input.now,
  };

  return {
    context,
    entitlements,
    groupIds: combinedGroupIds,
    profileIds: activeProfileIds,
    capabilities,
    capabilityIds,
    profiles,
    profileEffective: profileResolution.effective,
    groups: envGroups,
    grants: relevant,
    memberships: activeMemberships,
  };
}

function targetMatchesEntitlement(grant: CapabilityGrantRecord, entitlements: SessionEntitlements): boolean {
  return grant.source === "code" && entitlements.capabilityGrants.includes(grant.targetId);
}

/** Validates code dependencies against authoritative server state. */
export async function checkCodeDependencies(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment,
  installationId: string,
  code: CodeRecord,
  existingSession: SessionRecord | null,
  now: Date,
  context: { appVersion?: string | null; buildNumber?: string | null; platform?: string | null }
): Promise<{ ok: boolean; failedDependency: { type: string; targetId?: string | null } | null }> {
  const dependencies = code.dependencies ?? [];
  if (dependencies.length === 0) return { ok: true, failedDependency: null };
  const state = await buildEffectiveState(storage, applicationId, environment, {
    installationId,
    platform: context.platform ?? null,
    appVersion: context.appVersion ?? existingSession?.appVersion ?? "0.0.0",
    buildNumber: context.buildNumber ?? existingSession?.buildNumber ?? "0",
    entitlements: entitlementsFromSession(existingSession),
    now,
  });
  for (const dependency of dependencies) {
    switch (dependency.type) {
      case "existing_authorization":
        if (!existingSession) return { ok: false, failedDependency: dependency };
        break;
      case "existing_capability":
        if (!dependency.targetId || state.capabilities[dependency.targetId]?.status !== "granted") {
          return { ok: false, failedDependency: dependency };
        }
        break;
      case "existing_group":
        if (!dependency.targetId || !state.groupIds.includes(dependency.targetId)) {
          return { ok: false, failedDependency: dependency };
        }
        break;
      case "existing_profile":
        if (!dependency.targetId || !state.profileIds.includes(dependency.targetId)) {
          return { ok: false, failedDependency: dependency };
        }
        break;
      default:
        return { ok: false, failedDependency: dependency };
    }
  }
  return { ok: true, failedDependency: null };
}

/** Persists server-side group memberships granted by an access code. */
export async function ensureCodeGroupMemberships(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment,
  installationId: string,
  groupIds: string[],
  now: Date,
  actor = "code"
): Promise<void> {
  for (const groupId of groupIds) {
    const id = `mem_${sha256Hex(`${applicationId}:${environment}:${groupId}:${installationId}`).slice(0, 24)}`;
    const path = `applications/${assertSafeSegment(applicationId, "application identifier")}/group-memberships/${id}.json`;
    try {
      await storage.updateJson<AccessGroupMembershipRecord>(path, (current, stamp) => {
        if (current) {
          if (current.status === "active") return null;
          return { ...current, status: "active", removedAt: null, removedBy: null, expiresAt: null };
        }
        return {
          schemaVersion: 1,
          id,
          applicationId,
          groupId,
          memberType: "installation",
          memberId: installationId,
          environment,
          status: "active",
          expiresAt: null,
          addedAt: stamp,
          addedBy: actor,
          removedAt: null,
          removedBy: null,
          source: "code",
        };
      });
    } catch {
      // Group membership persistence is best effort after the session is established.
    }
    void now;
  }
}

/** Loads the emergency policy for an environment, if one exists. */
export async function loadEmergencyPolicy(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment
): Promise<EmergencyPolicyRecord | null> {
  try {
    const record = await storage.readJson<EmergencyPolicyRecord>(
      `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/maintenance/emergency.json`
    );
    return record?.value ?? null;
  } catch {
    return null;
  }
}

/** Loads maintenance policies for an environment. */
export async function loadMaintenancePolicies(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment
): Promise<MaintenancePolicyRecord[]> {
  const records = await storage.listJson<MaintenancePolicyRecord>(
    `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/maintenance/`
  );
  return records
    .map((record) => record.value)
    .filter((policy) => policy && typeof policy.id === "string" && Array.isArray(policy.platforms));
}

export function isMaintenanceActiveFor(
  policies: MaintenancePolicyRecord[],
  state: { environment: string; platform?: string | null; appVersion?: string; channelKey?: string | null; now: Date; profileIds: string[]; installationId: string }
): ReturnType<typeof evaluateMaintenance> {
  return evaluateMaintenance(policies, {
    environment: state.environment,
    platform: state.platform ?? null,
    appVersion: state.appVersion ?? "0.0.0",
    channelKey: state.channelKey ?? null,
    now: state.now,
    profileIds: state.profileIds,
    installationId: state.installationId,
  });
}

export async function requireDeviceForEnvironment(
  storage: BlobStorageManager,
  applicationId: string,
  environment: APEnvironment,
  installationId: string
): Promise<DeviceRecord | null> {
  const record = await storage.readJson<DeviceRecord>(
    `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${environment}/devices/${installationId}.json`
  );
  return record?.value ?? null;
}

export { NotFoundError };
