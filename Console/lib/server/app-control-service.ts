import crypto from "node:crypto";
import type { APEnvironment } from "../../types/contracts";
import type { ServerConfig } from "../env";
import { randomId, sha256Hex, signJws } from "./crypto";
import { ConflictError, NotFoundError, StorageFailureError, ValidationError } from "./errors";
import type {
  AnnouncementRecord,
  ConfigurationDocumentRecord,
  ConfigurationRevisionRecord,
  ConfigurationSchemaEntry,
  ConfigurationTargetedOverride,
  EventRecord,
  FeatureFlagRecord,
  FeatureTargetingRules,
  ReleaseChannelRecord,
  ReleaseMetadataRecord,
  RolloutRecord,
  SecurityEventRecord,
  UpdatePolicyRecord,
  UpdateRequirementRecord,
} from "./advanced-models";
import {
  buildEffectiveState,
  entitlementsFromSession,
  loadEmergencyPolicy,
  loadMaintenancePolicies,
  loadRollouts,
  type SessionEntitlements,
} from "./entitlements";
import {
  compareVersions,
  effectiveRolloutPercentage,
  evaluateAnnouncements,
  evaluateFlag,
  evaluateMaintenance,
  evaluateUpdateRequirement,
  isAssignedToRollout,
  isValueOfType,
  parseVersion,
  resolveConfigurationValues,
  resolveReleaseChannel,
  rolloutStateAt,
  validateConfiguration,
  type EvaluationContext,
  type RolloutLookup,
} from "./policy-engine";
import { signPolicyToken, verifyAuthorizationToken } from "./signing";
import type { ApplicationRecord, PolicyRecord, SessionRecord } from "./models";
import { assertSafeSegment, type BlobStorageManager } from "./storage";
import type { ProvisioningService } from "./service";
import type { AdvancedService } from "./advanced-service";
import { identifierList, optionalBoolean, optionalDate, optionalInteger, optionalText, text } from "./advanced-service";

const FLAG_KEY = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const CONFIG_INDEX_PATH = (appId: string, env: string) => `applications/${appId}/environments/${env}/configuration/index.json`;
const CONFIG_DOCUMENT_PATH = (appId: string, env: string) => `applications/${appId}/environments/${env}/configuration/document.json`;
const CONFIG_REVISION_PATH = (appId: string, env: string, revision: number) => `applications/${appId}/environments/${env}/configuration/revisions/${revision}.json`;

function optionalNumber(value: unknown, label: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new ValidationError(`${label} must be a number between ${min} and ${max}.`);
  return parsed;
}

function optionalVersion(value: unknown, label: string): string | null {
  const parsed = optionalText(value, label, 64);
  if (parsed && !parseVersion(parsed)) throw new ValidationError(`${label} must be a dotted numeric version.`);
  return parsed;
}

function parseTargeting(value: unknown, label: string): FeatureTargetingRules {
  if (value === undefined || value === null) return {};
  const data = value as Record<string, unknown>;
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ValidationError(`${label} must be an object.`);
  const rules: FeatureTargetingRules = {};
  if (data.environments !== undefined) {
    if (!Array.isArray(data.environments)) throw new ValidationError(`${label}.environments must be an array.`);
    rules.environments = data.environments.filter((item): item is APEnvironment => item === "development" || item === "beta" || item === "production");
  }
  if (data.platforms !== undefined) rules.platforms = identifierList(data.platforms, `${label}.platforms`, 20).map((item) => item.toLowerCase());
  if (data.groupIds !== undefined) rules.groupIds = identifierList(data.groupIds, `${label}.groupIds`);
  if (data.capabilityIds !== undefined) rules.capabilityIds = identifierList(data.capabilityIds, `${label}.capabilityIds`);
  if (data.profileIds !== undefined) rules.profileIds = identifierList(data.profileIds, `${label}.profileIds`);
  if (data.channelIds !== undefined) rules.channelIds = identifierList(data.channelIds, `${label}.channelIds`, 50);
  if (data.installationIds !== undefined) {
    if (!Array.isArray(data.installationIds) || data.installationIds.length > 500) throw new ValidationError(`${label}.installationIds must be an array of at most 500 identifiers.`);
    rules.installationIds = Array.from(new Set(data.installationIds.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9_-]{3,100}$/.test(item))));
  }
  if (data.minimumAppVersion !== undefined) rules.minimumAppVersion = optionalVersion(data.minimumAppVersion, `${label}.minimumAppVersion`);
  if (data.maximumAppVersion !== undefined) rules.maximumAppVersion = optionalVersion(data.maximumAppVersion, `${label}.maximumAppVersion`);
  if (data.minimumBuildNumber !== undefined) rules.minimumBuildNumber = optionalVersion(data.minimumBuildNumber, `${label}.minimumBuildNumber`);
  if (data.percentage !== undefined) rules.percentage = optionalNumber(data.percentage, `${label}.percentage`, 0, 100);
  if (data.rolloutId !== undefined) rules.rolloutId = optionalText(data.rolloutId, `${label}.rolloutId`, 128);
  return rules;
}

export interface SnapshotPayload {
  typ: "ap-snapshot";
  applicationID: string;
  environment: string;
  issuedAt: number;
  expiresAt: number;
  snapshotRevision: string;
  public: Record<string, unknown>;
  authorized: Record<string, unknown> | null;
}

export class AppControlService {
  constructor(
    readonly storage: BlobStorageManager,
    readonly config: ServerConfig,
    readonly core: ProvisioningService,
    readonly advanced: AdvancedService,
    readonly now: () => Date = () => new Date()
  ) {}

  private appSegment(applicationId: string): string {
    return assertSafeSegment(applicationId, "application identifier");
  }

  private envBase(applicationId: string, environment: APEnvironment): string {
    return `applications/${this.appSegment(applicationId)}/environments/${environment}`;
  }

  // MARK: - Feature flags

  async listFeatureFlags(applicationId: string, environment: APEnvironment): Promise<FeatureFlagRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.storage.listJson<FeatureFlagRecord>(`${this.envBase(applicationId, environment)}/feature-flags/`);
    return records.map((record) => record.value).sort((a, b) => a.key.localeCompare(b.key));
  }

  async getFeatureFlag(applicationId: string, environment: APEnvironment, flagId: string): Promise<FeatureFlagRecord> {
    const record = await this.storage.readJson<FeatureFlagRecord>(`${this.envBase(applicationId, environment)}/feature-flags/${assertSafeSegment(flagId, "flag id")}.json`);
    if (!record) throw new NotFoundError("The feature flag was not found.");
    return record.value;
  }

  private parseFlagRules(value: unknown, type: FeatureFlagRecord["type"]): FeatureFlagRecord["rules"] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 100) throw new ValidationError("rules must be an array of at most 100 entries.");
    const rules: FeatureFlagRecord["rules"] = [];
    for (const entry of value) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new ValidationError("Each rule must be an object.");
      const raw = entry as Record<string, unknown>;
      if (!isValueOfType(type, raw.value)) throw new ValidationError(`Rule value must match the flag type (${type}).`);
      rules.push({
        id: typeof raw.id === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(raw.id) ? raw.id : randomId("rule", 4),
        description: optionalText(raw.description, "rule.description", 300) ?? "",
        priority: optionalInteger(raw.priority, "rule.priority", -1000, 1000) ?? 0,
        conditions: parseTargeting(raw.conditions, "rule.conditions"),
        value: raw.value,
      });
    }
    return rules;
  }

  async createFeatureFlag(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<FeatureFlagRecord> {
    await this.core.applications.requireActive(applicationId);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Feature flag must be a JSON object.");
    const data = body as Record<string, unknown>;
    const key = text(data.key, "key", 3, 64).toLowerCase();
    if (!FLAG_KEY.test(key)) throw new ValidationError("Flag keys use lowercase letters, digits, dots, underscores and hyphens.");
    const existing = await this.listFeatureFlags(applicationId, environment);
    if (existing.some((flag) => flag.key === key)) throw new ConflictError("A feature flag with this key already exists in this environment.", "duplicate_flag");
    const types = ["boolean", "string", "integer", "number", "json"];
    const type = (data.type ?? "boolean") as FeatureFlagRecord["type"];
    if (!types.includes(type)) throw new ValidationError("type must be boolean, string, integer, number, or json.");
    if (!isValueOfType(type, data.defaultValue)) throw new ValidationError(`defaultValue must match the flag type (${type}).`);
    if (data.defaultValue !== undefined && data.type === undefined && typeof data.defaultValue !== "boolean" && typeof data.defaultValue !== "string" && typeof data.defaultValue !== "number") {
      throw new ValidationError("Malformed default value.");
    }
    const now = this.now().toISOString();
    const id = randomId("ap_flag", 8);
    const record: FeatureFlagRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      key,
      name: optionalText(data.name, "name", 100) ?? key,
      description: optionalText(data.description, "description", 1000) ?? "",
      type,
      defaultValue: data.defaultValue,
      rules: this.parseFlagRules(data.rules, type),
      rollout: parseTargeting(data.rollout, "rollout"),
      enabled: optionalBoolean(data.enabled, "enabled") ?? true,
      archived: false,
      activationAt: optionalDate(data.activationAt, "activationAt"),
      expiresAt: optionalDate(data.expiresAt, "expiresAt"),
      revision: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    if (record.activationAt && record.expiresAt && new Date(record.expiresAt).getTime() <= new Date(record.activationAt).getTime()) {
      throw new ValidationError("expiresAt must be after activationAt.");
    }
    await this.storage.createJson(`${this.envBase(applicationId, environment)}/feature-flags/${id}.json`, record);
    await this.advanced.audit("feature.created", applicationId, environment, "feature_flag", id, actor, { key, type });
    await this.core.events.emit("feature.created", { flagId: id, key, type }, { applicationId, environment });
    return record;
  }

  async updateFeatureFlag(applicationId: string, environment: APEnvironment, flagId: string, patch: unknown, actor: string): Promise<FeatureFlagRecord> {
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new ValidationError("Feature flag update must be a JSON object.");
    const data = patch as Record<string, unknown>;
    if (data.key !== undefined || data.type !== undefined) throw new ValidationError("The flag key and type cannot be changed. Create a new flag instead.");
    const path = `${this.envBase(applicationId, environment)}/feature-flags/${assertSafeSegment(flagId, "flag id")}.json`;
    const result = await this.storage.updateJson<FeatureFlagRecord>(path, (current, stamp) => {
      if (!current) throw new NotFoundError("The feature flag was not found.");
      if (data.defaultValue !== undefined && !isValueOfType(current.type, data.defaultValue)) {
        throw new ValidationError(`defaultValue must match the flag type (${current.type}).`);
      }
      const activationAt = data.activationAt !== undefined ? optionalDate(data.activationAt, "activationAt") : current.activationAt;
      const expiresAt = data.expiresAt !== undefined ? optionalDate(data.expiresAt, "expiresAt") : current.expiresAt;
      if (activationAt && expiresAt && new Date(expiresAt).getTime() <= new Date(activationAt).getTime()) {
        throw new ValidationError("expiresAt must be after activationAt.");
      }
      return {
        ...current,
        name: data.name !== undefined ? optionalText(data.name, "name", 100) ?? current.name : current.name,
        description: data.description !== undefined ? optionalText(data.description, "description", 1000) ?? "" : current.description,
        defaultValue: data.defaultValue !== undefined ? data.defaultValue : current.defaultValue,
        rules: data.rules !== undefined ? this.parseFlagRules(data.rules, current.type) : current.rules,
        rollout: data.rollout !== undefined ? parseTargeting(data.rollout, "rollout") : current.rollout,
        enabled: data.enabled !== undefined ? optionalBoolean(data.enabled, "enabled") ?? current.enabled : current.enabled,
        archived: data.archived !== undefined ? optionalBoolean(data.archived, "archived") ?? current.archived : current.archived,
        activationAt,
        expiresAt,
        revision: current.revision + 1,
        updatedAt: stamp,
        updatedBy: actor,
      };
    });
    if (!result) throw new StorageFailureError("Feature flag update did not complete.");
    await this.advanced.audit("feature.updated", applicationId, environment, "feature_flag", flagId, actor, { revision: result.value.revision, enabled: result.value.enabled });
    await this.core.events.emit("feature.updated", { flagId, key: result.value.key, revision: result.value.revision, enabled: result.value.enabled }, { applicationId, environment });
    return result.value;
  }

  async featureFlagAction(applicationId: string, environment: APEnvironment, flagId: string, action: string, actor: string): Promise<FeatureFlagRecord> {
    if (action !== "enable" && action !== "disable" && action !== "archive") throw new ValidationError("Unsupported feature flag action.");
    const path = `${this.envBase(applicationId, environment)}/feature-flags/${assertSafeSegment(flagId, "flag id")}.json`;
    const enabled = action === "enable";
    const result = await this.storage.updateJson<FeatureFlagRecord>(path, (current, stamp) => {
      if (!current) throw new NotFoundError("The feature flag was not found.");
      return {
        ...current,
        enabled: action === "archive" ? false : enabled,
        archived: action === "archive" ? true : current.archived,
        updatedAt: stamp,
        updatedBy: actor,
        revision: current.revision + 1,
      };
    });
    if (!result) throw new StorageFailureError("Feature flag action did not complete.");
    await this.advanced.audit(`feature.${action === "archive" ? "archived" : enabled ? "enabled" : "disabled"}`, applicationId, environment, "feature_flag", flagId, actor, { key: result.value.key });
    if (action !== "archive") {
      await this.core.events.emit(enabled ? "feature.enabled" : "feature.disabled", { flagId, key: result.value.key }, { applicationId, environment });
    }
    return result.value;
  }

  async duplicateFeatureFlag(applicationId: string, environment: APEnvironment, flagId: string, body: unknown, actor: string): Promise<FeatureFlagRecord> {
    const source = await this.getFeatureFlag(applicationId, environment, flagId);
    const data = body === undefined || body === null ? {} : (body as Record<string, unknown>);
    const key = typeof data.key === "string" ? data.key.trim().toLowerCase() : `${source.key}.copy`;
    const created = await this.createFeatureFlag(
      applicationId,
      environment,
      { ...source, id: undefined, key, rules: source.rules.map((rule) => ({ ...rule, id: randomId("rule", 4) })), enabled: false, revision: undefined },
      actor
    );
    return created;
  }

  async featureHistory(applicationId: string, environment: APEnvironment, flagId: string): Promise<{ items: import("../../types/contracts").AuditView[]; nextCursor: string | null }> {
    const records = await this.storage.listJson<import("./models").AuditRecord>("audit/");
    const items = records
      .map((record) => record.value)
      .filter((record) => record.applicationId === applicationId && record.environment === environment && record.targetId === flagId && record.action.startsWith("feature."))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 100);
    return { items, nextCursor: null };
  }

  private async loadRolloutsFor(applicationId: string, environment: APEnvironment): Promise<RolloutLookup> {
    return loadRollouts(this.storage, applicationId, environment);
  }

  async previewFeatureFlags(applicationId: string, environment: APEnvironment, query: Record<string, unknown>): Promise<{ context: Record<string, unknown>; flags: { key: string; value: unknown; type: string; source: string; reason: string | null }[] }> {
    const { app } = await this.core.requireEnvironment(applicationId, environment);
    void app;
    const installationId = typeof query.installationId === "string" ? query.installationId : "preview-installation";
    const platform = typeof query.platform === "string" ? query.platform : null;
    const appVersion = typeof query.appVersion === "string" ? query.appVersion : "1.0.0";
    const buildNumber = typeof query.buildNumber === "string" ? query.buildNumber : "1";
    const session = await this.advanced.activeSessionFor(applicationId, environment, installationId);
    const state = await buildEffectiveState(this.storage, applicationId, environment, {
      installationId,
      platform,
      appVersion,
      buildNumber,
      accountId: typeof query.accountId === "string" ? query.accountId : null,
      channelKey: typeof query.channel === "string" ? query.channel : null,
      entitlements: entitlementsFromSession(session),
      now: this.now(),
    });
    const flags = await this.listFeatureFlags(applicationId, environment);
    const rollouts = await this.loadRolloutsFor(applicationId, environment);
    const channel = typeof query.channel === "string" ? (await this.ensureBuiltInChannels(applicationId, "system")).find((item) => item.key === query.channel) : null;
    const evaluated = flags
      .filter((flag) => !flag.archived)
      .map((flag) => {
        const result = evaluateFlag(flag, state.context, { callerDefault: flag.defaultValue, channelOverrides: channel?.featureFlagOverrides, rollouts });
        return { key: flag.key, value: result.value, type: flag.type, source: result.source, reason: result.reason };
      });
    return {
      context: {
        installationId,
        platform,
        appVersion,
        buildNumber,
        groupIds: state.groupIds,
        profileIds: state.profileIds,
        activeCapabilities: state.capabilityIds,
      },
      flags: evaluated,
    };
  }

  // MARK: - Remote configuration

  private emptyConfigDocument(applicationId: string, environment: APEnvironment): ConfigurationDocumentRecord {
    return {
      schemaVersion: 1,
      applicationId,
      environment,
      draft: null,
      draftRevision: 0,
      updatedAt: this.now().toISOString(),
    };
  }

  private async loadConfigDocument(applicationId: string, environment: APEnvironment): Promise<ConfigurationDocumentRecord> {
    const stored = await this.storage.readJson<ConfigurationDocumentRecord>(CONFIG_DOCUMENT_PATH(applicationId, environment));
    return stored?.value ?? this.emptyConfigDocument(applicationId, environment);
  }

  private parseSchema(value: unknown): ConfigurationSchemaEntry[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 200) throw new ValidationError("schema must be an array of at most 200 entries.");
    const allowed = ["boolean", "integer", "number", "string", "url", "array", "dictionary", "json"];
    const keys = new Set<string>();
    const result: ConfigurationSchemaEntry[] = [];
    for (const entry of value) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new ValidationError("Each schema entry must be an object.");
      const raw = entry as Record<string, unknown>;
      const key = text(raw.key, "schema.key", 1, 100);
      if (keys.has(key)) throw new ValidationError(`Schema key ${key} is defined more than once.`);
      keys.add(key);
      if (typeof raw.type !== "string" || !allowed.includes(raw.type)) throw new ValidationError(`schema entry ${key} has an unsupported type.`);
      if (raw.enumValues !== undefined && (!Array.isArray(raw.enumValues) || raw.enumValues.some((item) => typeof item !== "string"))) {
        throw new ValidationError(`schema entry ${key} enumValues must be strings.`);
      }
      result.push({
        key,
        type: raw.type as ConfigurationSchemaEntry["type"],
        description: optionalText(raw.description, `schema.${key}.description`, 300) ?? "",
        required: raw.required === true,
        defaultValue: raw.defaultValue,
        enumValues: Array.isArray(raw.enumValues) ? (raw.enumValues as string[]) : undefined,
        minimum: optionalNumber(raw.minimum, `schema.${key}.minimum`, -1e12, 1e12),
        maximum: optionalNumber(raw.maximum, `schema.${key}.maximum`, -1e12, 1e12),
        maxLength: optionalInteger(raw.maxLength, `schema.${key}.maxLength`, 1, 1_000_000),
      });
    }
    return result;
  }

  private parseConfigValues(value: unknown, label: string): Record<string, unknown> {
    if (value === undefined || value === null) return {};
    if (typeof value !== "object" || Array.isArray(value)) throw new ValidationError(`${label} must be a JSON object.`);
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 300) throw new ValidationError(`${label} supports at most 300 keys.`);
    return Object.fromEntries(entries);
  }

  private parseOverrides(value: unknown): ConfigurationTargetedOverride[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 100) throw new ValidationError("overrides must be an array of at most 100 entries.");
    const result: ConfigurationTargetedOverride[] = [];
    for (const entry of value) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new ValidationError("Each override must be an object.");
      const raw = entry as Record<string, unknown>;
      result.push({
        id: typeof raw.id === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(raw.id) ? raw.id : randomId("ovr", 4),
        description: optionalText(raw.description, "override.description", 300) ?? "",
        priority: optionalInteger(raw.priority, "override.priority", -1000, 1000) ?? 0,
        conditions: parseTargeting(raw.conditions, "override.conditions"),
        values: this.parseConfigValues(raw.values, "override.values"),
      });
    }
    return result;
  }

  private async loadConfigIndex(applicationId: string, environment: APEnvironment): Promise<{
    schemaVersion: 1;
    latestRevision: number;
    latestPublishedRevision: number | null;
    revisions: { revision: number; status: string; publishedAt: string; publishAt: string | null; note: string; publishedBy: string; rollbackOf: number | null }[];
  }> {
    const stored = await this.storage.readJson<{
      schemaVersion: 1;
      latestRevision: number;
      latestPublishedRevision: number | null;
      revisions: { revision: number; status: string; publishedAt: string; publishAt: string | null; note: string; publishedBy: string; rollbackOf: number | null }[];
    }>(CONFIG_INDEX_PATH(applicationId, environment));
    return stored?.value ?? { schemaVersion: 1, latestRevision: 0, latestPublishedRevision: null, revisions: [] };
  }

  private async effectiveConfigRevision(applicationId: string, environment: APEnvironment, now: Date): Promise<ConfigurationRevisionRecord | null> {
    const index = await this.loadConfigIndex(applicationId, environment);
    const candidates = index.revisions
      .filter((entry) => {
        const at = entry.publishAt ? new Date(entry.publishAt).getTime() : new Date(entry.publishedAt).getTime();
        return at <= now.getTime();
      })
      .sort((a, b) => b.revision - a.revision);
    for (const candidate of candidates) {
      const stored = await this.storage.readJson<ConfigurationRevisionRecord>(CONFIG_REVISION_PATH(applicationId, environment, candidate.revision));
      if (stored) return stored.value;
    }
    return null;
  }

  async getConfiguration(applicationId: string, environment: APEnvironment): Promise<Record<string, unknown>> {
    await this.core.applications.require(applicationId);
    const [document, index, effective] = await Promise.all([
      this.loadConfigDocument(applicationId, environment),
      this.loadConfigIndex(applicationId, environment),
      this.effectiveConfigRevision(applicationId, environment, this.now()),
    ]);
    return {
      applicationId,
      environment,
      document,
      effectiveRevision: effective,
      latestRevision: index.latestRevision,
      latestPublishedRevision: index.latestPublishedRevision,
      revisions: [...index.revisions].sort((a, b) => b.revision - a.revision),
    };
  }

  async saveConfigurationDraft(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<ConfigurationDocumentRecord> {
    await this.core.applications.requireActive(applicationId);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Configuration draft must be a JSON object.");
    const data = body as Record<string, unknown>;
    const values = this.parseConfigValues(data.values, "values");
    const schema = this.parseSchema(data.schema);
    const overrides = this.parseOverrides(data.overrides);
    // Structural and secret checks apply even to drafts. Completeness is checked on publish.
    const validation = validateConfiguration(values, schema, overrides);
    const blocking = validation.errors.filter((error) => /duplicate|credentials|secrets|private key|schema type|more than once/i.test(error.message));
    if (blocking.length > 0) throw new ValidationError(blocking.map((error) => `${error.key}: ${error.message}`).join(" "));
    const result = await this.storage.updateJson<ConfigurationDocumentRecord>(CONFIG_DOCUMENT_PATH(applicationId, environment), (current, stamp) => {
      const base = current ?? this.emptyConfigDocument(applicationId, environment);
      return {
        ...base,
        draft: {
          values,
          schema,
          overrides,
          updatedAt: stamp,
          updatedBy: actor,
        },
        draftRevision: base.draftRevision + 1,
        updatedAt: stamp,
      };
    });
    if (!result) throw new StorageFailureError("Configuration draft update did not complete.");
    await this.advanced.audit("configuration.draft_saved", applicationId, environment, "configuration", environment, actor, { draftRevision: result.value.draftRevision });
    return result.value;
  }

  async validateConfigurationDraft(applicationId: string, environment: APEnvironment): Promise<{ valid: boolean; errors: { key: string; message: string }[]; draftRevision: number }> {
    const document = await this.loadConfigDocument(applicationId, environment);
    if (!document.draft) return { valid: false, errors: [{ key: "*", message: "There is no draft configuration to validate." }], draftRevision: document.draftRevision };
    const validation = validateConfiguration(document.draft.values, document.draft.schema, document.draft.overrides);
    return { ...validation, draftRevision: document.draftRevision };
  }

  async publishConfiguration(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<ConfigurationRevisionRecord> {
    await this.core.applications.requireActive(applicationId);
    const data = body === undefined || body === null ? {} : (body as Record<string, unknown>);
    const document = await this.loadConfigDocument(applicationId, environment);
    if (!document.draft) throw new ConflictError("There is no draft configuration to publish.", "no_draft");
    const validation = validateConfiguration(document.draft.values, document.draft.schema, document.draft.overrides);
    if (!validation.valid) {
      throw new ValidationError(`Configuration validation failed: ${validation.errors.map((error) => `${error.key} ${error.message}`).join("; ")}`);
    }
    const publishAt = optionalDate(data.publishAt, "publishAt");
    const now = this.now();
    if (publishAt && new Date(publishAt).getTime() <= now.getTime()) throw new ValidationError("publishAt must be in the future for staged publication.");
    const index = await this.loadConfigIndex(applicationId, environment);
    const revisionNumber = index.latestRevision + 1;
    const revision: ConfigurationRevisionRecord = {
      schemaVersion: 1,
      applicationId,
      environment,
      revision: revisionNumber,
      status: publishAt ? "scheduled" : "published",
      values: document.draft.values,
      schema: document.draft.schema,
      overrides: document.draft.overrides,
      publishAt: publishAt ?? null,
      publishedAt: now.toISOString(),
      publishedBy: actor,
      note: optionalText(data.note, "note", 500) ?? "",
      rollbackOf: null,
    };
    await this.storage.createJson(CONFIG_REVISION_PATH(applicationId, environment, revisionNumber), revision);
    await this.storage.put(CONFIG_INDEX_PATH(applicationId, environment), {
      schemaVersion: 1,
      latestRevision: revisionNumber,
      latestPublishedRevision: publishAt ? index.latestPublishedRevision : revisionNumber,
      revisions: [
        ...index.revisions,
        {
          revision: revisionNumber,
          status: revision.status,
          publishedAt: revision.publishedAt,
          publishAt: revision.publishAt,
          note: revision.note,
          publishedBy: revision.publishedBy,
          rollbackOf: null,
        },
      ],
    });
    await this.storage.updateJson<ConfigurationDocumentRecord>(CONFIG_DOCUMENT_PATH(applicationId, environment), (current) => {
      const base = current ?? document;
      return { ...base, draft: null, updatedAt: now.toISOString() };
    });
    await this.advanced.audit("configuration.published", applicationId, environment, "configuration", String(revisionNumber), actor, { revision: revisionNumber, staged: Boolean(publishAt), publishAt: publishAt ?? "" });
    await this.core.events.emit("configuration.published", { revision: revisionNumber, staged: Boolean(publishAt), publishAt: publishAt ?? null }, { applicationId, environment });
    return revision;
  }

  async listConfigurationRevisions(applicationId: string, environment: APEnvironment): Promise<{ items: Record<string, unknown>[]; nextCursor: string | null }> {
    const index = await this.loadConfigIndex(applicationId, environment);
    return { items: [...index.revisions].sort((a, b) => b.revision - a.revision), nextCursor: null };
  }

  async getConfigurationRevision(applicationId: string, environment: APEnvironment, revision: number): Promise<ConfigurationRevisionRecord> {
    const stored = await this.storage.readJson<ConfigurationRevisionRecord>(CONFIG_REVISION_PATH(applicationId, environment, revision));
    if (!stored) throw new NotFoundError("The configuration revision was not found.");
    return stored.value;
  }

  async compareConfigurationRevisions(applicationId: string, environment: APEnvironment, left: number, right: number): Promise<{ left: number; right: number; added: string[]; removed: string[]; changed: { key: string; before: unknown; after: unknown }[] }> {
    const a = await this.getConfigurationRevision(applicationId, environment, left);
    const b = await this.getConfigurationRevision(applicationId, environment, right);
    const leftKeys = new Set(Object.keys(a.values));
    const rightKeys = new Set(Object.keys(b.values));
    const added = Array.from(rightKeys).filter((key) => !leftKeys.has(key)).sort();
    const removed = Array.from(leftKeys).filter((key) => !rightKeys.has(key)).sort();
    const changed: { key: string; before: unknown; after: unknown }[] = [];
    for (const key of Array.from(leftKeys).filter((item) => rightKeys.has(item)).sort()) {
      if (JSON.stringify(a.values[key]) !== JSON.stringify(b.values[key])) changed.push({ key, before: a.values[key], after: b.values[key] });
    }
    return { left, right, added, removed, changed };
  }

  async rollbackConfiguration(applicationId: string, environment: APEnvironment, toRevision: number, body: unknown, actor: string): Promise<ConfigurationRevisionRecord> {
    const data = body === undefined || body === null ? {} : (body as Record<string, unknown>);
    if (data.confirm !== true) throw new ValidationError("Configuration rollback requires explicit confirmation (confirm: true).");
    const target = await this.getConfigurationRevision(applicationId, environment, toRevision);
    const validation = validateConfiguration(target.values, target.schema, target.overrides);
    if (!validation.valid) throw new ValidationError("The selected revision does not pass current validation and cannot be restored.");
    const index = await this.loadConfigIndex(applicationId, environment);
    const revisionNumber = index.latestRevision + 1;
    const now = this.now().toISOString();
    const revision: ConfigurationRevisionRecord = {
      schemaVersion: 1,
      applicationId,
      environment,
      revision: revisionNumber,
      status: "rolled_back",
      values: target.values,
      schema: target.schema,
      overrides: target.overrides,
      publishAt: null,
      publishedAt: now,
      publishedBy: actor,
      note: optionalText(data.note, "note", 500) ?? `Rolled back to revision ${toRevision}`,
      rollbackOf: toRevision,
    };
    await this.storage.createJson(CONFIG_REVISION_PATH(applicationId, environment, revisionNumber), revision);
    await this.storage.put(CONFIG_INDEX_PATH(applicationId, environment), {
      schemaVersion: 1,
      latestRevision: revisionNumber,
      latestPublishedRevision: revisionNumber,
      revisions: [
        ...index.revisions,
        { revision: revisionNumber, status: revision.status, publishedAt: now, publishAt: null, note: revision.note, publishedBy: actor, rollbackOf: toRevision },
      ],
    });
    await this.advanced.audit("configuration.rolled_back", applicationId, environment, "configuration", String(revisionNumber), actor, { rollbackOf: toRevision, revision: revisionNumber });
    await this.core.events.emit("configuration.rolled_back", { revision: revisionNumber, rollbackOf: toRevision }, { applicationId, environment });
    return revision;
  }

  async exportConfiguration(applicationId: string, environment: APEnvironment): Promise<Record<string, unknown>> {
    const [document, effective] = await Promise.all([this.loadConfigDocument(applicationId, environment), this.effectiveConfigRevision(applicationId, environment, this.now())]);
    return { exportedAt: this.now().toISOString(), applicationId, environment, draft: document.draft, effective };
  }

  async importConfiguration(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<ConfigurationDocumentRecord> {
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Import payload must be a JSON object.");
    const data = body as Record<string, unknown>;
    const source = data.draft !== undefined ? data.draft : data;
    if (typeof source !== "object" || source === null) throw new ValidationError("Import payload must contain configuration values.");
    return this.saveConfigurationDraft(applicationId, environment, source, actor);
  }

  // MARK: - Release channels

  async ensureBuiltInChannels(applicationId: string, actor: string): Promise<ReleaseChannelRecord[]> {
    const prefix = `applications/${this.appSegment(applicationId)}/releases/`;
    const records = await this.storage.listJson<ReleaseChannelRecord>(prefix);
    let channels = records.map((record) => record.value);
    if (channels.length === 0) {
      const now = this.now().toISOString();
      const builtIns: { key: "production" | "beta" | "nightly" | "internal" | "development"; name: string; description: string }[] = [
        { key: "production", name: "Production", description: "Stable production channel." },
        { key: "beta", name: "Beta", description: "Public beta channel." },
        { key: "nightly", name: "Nightly", description: "Nightly builds." },
        { key: "internal", name: "Internal", description: "Internal team channel." },
        { key: "development", name: "Development", description: "Local development channel." },
      ];
      for (const item of builtIns) {
        const record: ReleaseChannelRecord = {
          schemaVersion: 1,
          id: `ch_${item.key}`,
          applicationId,
          key: item.key,
          name: item.name,
          description: item.description,
          builtIn: item.key,
          enabled: true,
          minimumSupportedVersion: null,
          minimumBuildNumber: null,
          recommendedVersion: null,
          requiredCapabilityIds: [],
          requiredProfileIds: [],
          groupIds: [],
          featureFlagOverrides: {},
          configurationOverrides: {},
          platformSettings: {},
          archived: false,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
        };
        try {
          await this.storage.createJson(`${prefix}${record.id}.json`, record);
          channels.push(record);
        } catch {
          // Another request created the built-in channel concurrently.
        }
      }
      channels = (await this.storage.listJson<ReleaseChannelRecord>(prefix)).map((record) => record.value);
    }
    return channels.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listChannels(applicationId: string): Promise<ReleaseChannelRecord[]> {
    await this.core.applications.require(applicationId);
    return this.ensureBuiltInChannels(applicationId, "system");
  }

  private parseChannelOverrides(value: unknown, label: string): Record<string, unknown> {
    if (value === undefined || value === null) return {};
    if (typeof value !== "object" || Array.isArray(value)) throw new ValidationError(`${label} must be an object.`);
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 200) throw new ValidationError(`${label} supports at most 200 entries.`);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of entries) {
      if (/(secret|password|token|private[_-]?key|credential|authorization)/i.test(key)) {
        throw new ValidationError(`${label} must not contain credentials, tokens, or secrets.`);
      }
      if (typeof entry === "string" && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(entry)) {
        throw new ValidationError(`${label} must not contain private key material.`);
      }
      result[key] = entry;
    }
    return result;
  }

  async createChannel(applicationId: string, body: unknown, actor: string): Promise<ReleaseChannelRecord> {
    await this.core.applications.requireActive(applicationId);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Channel must be a JSON object.");
    const data = body as Record<string, unknown>;
    const key = text(data.key, "key", 2, 40).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(key)) throw new ValidationError("Channel key must use lowercase letters, digits, underscores or hyphens.");
    const channels = await this.listChannels(applicationId);
    if (channels.some((channel) => channel.key === key)) throw new ConflictError("A release channel with this key already exists.", "duplicate_channel");
    const platformSettingsRaw = data.platformSettings === undefined ? {} : data.platformSettings;
    if (typeof platformSettingsRaw !== "object" || platformSettingsRaw === null || Array.isArray(platformSettingsRaw)) throw new ValidationError("platformSettings must be an object.");
    const platformSettings: Record<string, Record<string, unknown>> = {};
    for (const [platform, settings] of Object.entries(platformSettingsRaw as Record<string, unknown>)) {
      if (!/^[a-z0-9_-]{2,32}$/i.test(platform) || typeof settings !== "object" || settings === null || Array.isArray(settings)) {
        throw new ValidationError("platformSettings entries must map platform names to objects.");
      }
      platformSettings[platform.toLowerCase()] = this.parseChannelOverrides(settings, `platformSettings.${platform}`);
    }
    const now = this.now().toISOString();
    const id = randomId("ap_ch", 8);
    const record: ReleaseChannelRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      key,
      name: text(data.name, "name", 1, 80),
      description: optionalText(data.description, "description", 1000) ?? "",
      builtIn: null,
      enabled: data.enabled !== false,
      minimumSupportedVersion: optionalVersion(data.minimumSupportedVersion, "minimumSupportedVersion"),
      minimumBuildNumber: optionalVersion(data.minimumBuildNumber, "minimumBuildNumber"),
      recommendedVersion: optionalVersion(data.recommendedVersion, "recommendedVersion"),
      requiredCapabilityIds: identifierList(data.requiredCapabilityIds, "requiredCapabilityIds"),
      requiredProfileIds: identifierList(data.requiredProfileIds, "requiredProfileIds"),
      groupIds: identifierList(data.groupIds, "groupIds"),
      featureFlagOverrides: this.parseChannelOverrides(data.featureFlagOverrides, "featureFlagOverrides"),
      configurationOverrides: this.parseChannelOverrides(data.configurationOverrides, "configurationOverrides"),
      platformSettings,
      archived: false,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.storage.createJson(`applications/${this.appSegment(applicationId)}/releases/${id}.json`, record);
    await this.advanced.audit("release_channel.created", applicationId, null, "release_channel", id, actor, { key });
    return record;
  }

  private async loadChannel(applicationId: string, channelId: string): Promise<ReleaseChannelRecord> {
    const stored = await this.storage.readJson<ReleaseChannelRecord>(`applications/${this.appSegment(applicationId)}/releases/${assertSafeSegment(channelId, "channel id")}.json`);
    if (!stored) throw new NotFoundError("The release channel was not found.");
    return stored.value;
  }

  async updateChannel(applicationId: string, channelId: string, patch: unknown, actor: string): Promise<ReleaseChannelRecord> {
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new ValidationError("Channel update must be a JSON object.");
    const data = patch as Record<string, unknown>;
    if (data.key !== undefined) throw new ValidationError("Channel keys cannot be changed.");
    const path = `applications/${this.appSegment(applicationId)}/releases/${assertSafeSegment(channelId, "channel id")}.json`;
    const result = await this.storage.updateJson<ReleaseChannelRecord>(path, (current, stamp) => {
      if (!current) throw new NotFoundError("The release channel was not found.");
      let platformSettings = current.platformSettings;
      if (data.platformSettings !== undefined) {
        if (typeof data.platformSettings !== "object" || data.platformSettings === null || Array.isArray(data.platformSettings)) throw new ValidationError("platformSettings must be an object.");
        platformSettings = {};
        for (const [platform, settings] of Object.entries(data.platformSettings as Record<string, unknown>)) {
          if (!/^[a-z0-9_-]{2,32}$/i.test(platform) || typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new ValidationError("platformSettings entries must map platform names to objects.");
          platformSettings[platform.toLowerCase()] = this.parseChannelOverrides(settings, `platformSettings.${platform}`);
        }
      }
      return {
        ...current,
        name: data.name !== undefined ? text(data.name, "name", 1, 80) : current.name,
        description: data.description !== undefined ? optionalText(data.description, "description", 1000) ?? "" : current.description,
        enabled: data.enabled !== undefined ? optionalBoolean(data.enabled, "enabled") ?? current.enabled : current.enabled,
        archived: data.archived !== undefined ? optionalBoolean(data.archived, "archived") ?? current.archived : current.archived,
        minimumSupportedVersion: data.minimumSupportedVersion !== undefined ? optionalVersion(data.minimumSupportedVersion, "minimumSupportedVersion") : current.minimumSupportedVersion,
        minimumBuildNumber: data.minimumBuildNumber !== undefined ? optionalVersion(data.minimumBuildNumber, "minimumBuildNumber") : current.minimumBuildNumber,
        recommendedVersion: data.recommendedVersion !== undefined ? optionalVersion(data.recommendedVersion, "recommendedVersion") : current.recommendedVersion,
        requiredCapabilityIds: data.requiredCapabilityIds !== undefined ? identifierList(data.requiredCapabilityIds, "requiredCapabilityIds") : current.requiredCapabilityIds,
        requiredProfileIds: data.requiredProfileIds !== undefined ? identifierList(data.requiredProfileIds, "requiredProfileIds") : current.requiredProfileIds,
        groupIds: data.groupIds !== undefined ? identifierList(data.groupIds, "groupIds") : current.groupIds,
        featureFlagOverrides: data.featureFlagOverrides !== undefined ? this.parseChannelOverrides(data.featureFlagOverrides, "featureFlagOverrides") : current.featureFlagOverrides,
        configurationOverrides: data.configurationOverrides !== undefined ? this.parseChannelOverrides(data.configurationOverrides, "configurationOverrides") : current.configurationOverrides,
        platformSettings,
        updatedAt: stamp,
        updatedBy: actor,
      };
    });
    if (!result) throw new StorageFailureError("Channel update did not complete.");
    await this.advanced.audit("release_channel.updated", applicationId, null, "release_channel", channelId, actor, { key: result.value.key, enabled: result.value.enabled });
    return result.value;
  }

  async registerRelease(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<ReleaseMetadataRecord> {
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Release metadata must be a JSON object.");
    const data = body as Record<string, unknown>;
    const version = text(data.version, "version", 1, 64);
    if (!parseVersion(version)) throw new ValidationError("version must be a dotted numeric version such as 2.1.0.");
    const buildNumber = text(data.buildNumber ?? "1", "buildNumber", 1, 64);
    const updateURL = optionalText(data.updateURL, "updateURL", 500);
    if (updateURL) {
      try {
        const url = new URL(updateURL);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("bad");
      } catch {
        throw new ValidationError("updateURL must be a valid http or https URL.");
      }
    }
    const now = this.now().toISOString();
    const id = randomId("ap_rel", 8);
    const record: ReleaseMetadataRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      environment,
      version,
      buildNumber,
      channelKeys: identifierList(data.channelKeys, "channelKeys", 50).map((key) => key.toLowerCase()),
      releaseNotes: optionalText(data.releaseNotes, "releaseNotes", 4000) ?? "",
      updateURL,
      publishedAt: now,
      publishedBy: actor,
    };
    await this.storage.createJson(`${this.envBase(applicationId, environment)}/release-metadata/${id}.json`, record);
    await this.advanced.audit("release.registered", applicationId, environment, "release", id, actor, { version, buildNumber });
    return record;
  }

  async listReleases(applicationId: string, environment: APEnvironment): Promise<ReleaseMetadataRecord[]> {
    const records = await this.storage.listJson<ReleaseMetadataRecord>(`${this.envBase(applicationId, environment)}/release-metadata/`);
    return records.map((record) => record.value).sort((a, b) => compareVersions(b.version, a.version) || b.publishedAt.localeCompare(a.publishedAt));
  }

  async promoteChannel(applicationId: string, body: unknown, actor: string): Promise<{ from: string; to: string; promotedFeatureFlags: string[]; promotedConfiguration: string[]; skipped: string[] }> {
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Promotion request must be a JSON object.");
    const data = body as Record<string, unknown>;
    const sourceKey = text(data.from, "from", 1, 40).toLowerCase();
    const targetKey = text(data.to, "to", 1, 40).toLowerCase();
    if (sourceKey === targetKey) throw new ValidationError("Promotion source and target channels must differ.");
    const channels = await this.listChannels(applicationId);
    const source = channels.find((channel) => channel.key === sourceKey);
    const target = channels.find((channel) => channel.key === targetKey);
    if (!source || !target) throw new NotFoundError("The source or target channel was not found.");
    if (data.confirm !== true) throw new ValidationError("Channel promotion requires explicit confirmation (confirm: true).");
    const promotedFeatureFlags: string[] = [];
    const promotedConfiguration: string[] = [];
    const skipped: string[] = [];
    const featureOverrides: Record<string, unknown> = { ...target.featureFlagOverrides };
    const flags = await this.listFeatureFlags(applicationId, data.environment === "development" || data.environment === "beta" || data.environment === "production" ? data.environment : "production");
    for (const [key, value] of Object.entries(source.featureFlagOverrides)) {
      const flag = flags.find((item) => item.key === key);
      if (!flag || !isValueOfType(flag.type, value)) {
        skipped.push(`feature:${key}`);
        continue;
      }
      featureOverrides[key] = value;
      promotedFeatureFlags.push(key);
    }
    const configurationOverrides: Record<string, unknown> = { ...target.configurationOverrides };
    for (const [key, value] of Object.entries(source.configurationOverrides)) {
      if (/(secret|password|token|private[_-]?key|credential|authorization)/i.test(key)) {
        skipped.push(`configuration:${key}`);
        continue;
      }
      if (typeof value === "string" && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) {
        skipped.push(`configuration:${key}`);
        continue;
      }
      configurationOverrides[key] = value;
      promotedConfiguration.push(key);
    }
    const path = `applications/${this.appSegment(applicationId)}/releases/${assertSafeSegment(target.id, "channel id")}.json`;
    await this.storage.updateJson<ReleaseChannelRecord>(path, (current, stamp) =>
      current
        ? { ...current, featureFlagOverrides: featureOverrides, configurationOverrides, updatedAt: stamp, updatedBy: actor }
        : current
    );
    await this.advanced.audit("release_channel.promoted", applicationId, null, "release_channel", target.id, actor, { from: sourceKey, to: targetKey, features: promotedFeatureFlags.length, configuration: promotedConfiguration.length, skipped: skipped.length });
    return { from: sourceKey, to: targetKey, promotedFeatureFlags, promotedConfiguration, skipped };
  }

  // MARK: - Update policies

  private defaultUpdatePolicy(applicationId: string, environment: APEnvironment): UpdatePolicyRecord {
    return {
      schemaVersion: 1,
      applicationId,
      environment,
      minimumSupportedVersion: null,
      minimumBuildNumber: null,
      recommendedVersion: null,
      latestVersion: null,
      latestBuildNumber: null,
      releaseNotes: "",
      updateURL: null,
      channelPolicies: {},
      platformPolicies: {},
      forceUpdateBelowVersion: null,
      updatedAt: this.now().toISOString(),
      updatedBy: "system",
    };
  }

  async getUpdatePolicy(applicationId: string, environment: APEnvironment): Promise<UpdatePolicyRecord> {
    await this.core.applications.require(applicationId);
    const stored = await this.storage.readJson<UpdatePolicyRecord>(`${this.envBase(applicationId, environment)}/update-policy/policy.json`);
    return stored?.value ?? this.defaultUpdatePolicy(applicationId, environment);
  }

  async updateUpdatePolicy(applicationId: string, environment: APEnvironment, patch: unknown, actor: string): Promise<UpdatePolicyRecord> {
    await this.core.applications.requireActive(applicationId);
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new ValidationError("Update policy must be a JSON object.");
    const data = patch as Record<string, unknown>;
    const current = await this.getUpdatePolicy(applicationId, environment);
    const url = data.updateURL !== undefined ? optionalText(data.updateURL, "updateURL", 500) : current.updateURL;
    if (url) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("bad");
      } catch {
        throw new ValidationError("updateURL must be a valid http or https URL.");
      }
    }
    const parseMap = <T extends Record<string, unknown>>(value: unknown, label: string, keys: (entry: Record<string, unknown>, key: string) => T): Record<string, T> => {
      if (value === undefined) return {};
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ValidationError(`${label} must be an object.`);
      const result: Record<string, T> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (!/^[a-z0-9._-]{2,40}$/i.test(key)) throw new ValidationError(`${label} keys are invalid.`);
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new ValidationError(`${label}.${key} must be an object.`);
        result[key.toLowerCase()] = keys(entry as Record<string, unknown>, `${label}.${key}`);
      }
      return result;
    };
    const next: UpdatePolicyRecord = {
      ...current,
      minimumSupportedVersion: data.minimumSupportedVersion !== undefined ? optionalVersion(data.minimumSupportedVersion, "minimumSupportedVersion") : current.minimumSupportedVersion,
      minimumBuildNumber: data.minimumBuildNumber !== undefined ? optionalVersion(data.minimumBuildNumber, "minimumBuildNumber") : current.minimumBuildNumber,
      recommendedVersion: data.recommendedVersion !== undefined ? optionalVersion(data.recommendedVersion, "recommendedVersion") : current.recommendedVersion,
      latestVersion: data.latestVersion !== undefined ? optionalVersion(data.latestVersion, "latestVersion") : current.latestVersion,
      latestBuildNumber: data.latestBuildNumber !== undefined ? optionalVersion(data.latestBuildNumber, "latestBuildNumber") : current.latestBuildNumber,
      releaseNotes: data.releaseNotes !== undefined ? optionalText(data.releaseNotes, "releaseNotes", 4000) ?? "" : current.releaseNotes,
      updateURL: url,
      forceUpdateBelowVersion: data.forceUpdateBelowVersion !== undefined ? optionalVersion(data.forceUpdateBelowVersion, "forceUpdateBelowVersion") : current.forceUpdateBelowVersion,
      channelPolicies:
        data.channelPolicies !== undefined
          ? parseMap(data.channelPolicies, "channelPolicies", (entry, label) => ({
              minimumSupportedVersion: optionalVersion(entry.minimumSupportedVersion, `${label}.minimumSupportedVersion`),
              recommendedVersion: optionalVersion(entry.recommendedVersion, `${label}.recommendedVersion`),
              latestVersion: optionalVersion(entry.latestVersion, `${label}.latestVersion`),
            }))
          : current.channelPolicies,
      platformPolicies:
        data.platformPolicies !== undefined
          ? parseMap(data.platformPolicies, "platformPolicies", (entry, label) => ({
              minimumSupportedVersion: optionalVersion(entry.minimumSupportedVersion, `${label}.minimumSupportedVersion`),
              minimumBuildNumber: optionalVersion(entry.minimumBuildNumber, `${label}.minimumBuildNumber`),
              latestVersion: optionalVersion(entry.latestVersion, `${label}.latestVersion`),
              updateURL: optionalText(entry.updateURL, `${label}.updateURL`, 500),
            }))
          : current.platformPolicies,
      updatedAt: this.now().toISOString(),
      updatedBy: actor,
    };
    if (next.minimumSupportedVersion && next.latestVersion && compareVersions(next.minimumSupportedVersion, next.latestVersion) > 0) {
      throw new ValidationError("latestVersion must not be lower than minimumSupportedVersion.");
    }
    if (next.minimumSupportedVersion && next.recommendedVersion && compareVersions(next.recommendedVersion, next.minimumSupportedVersion) < 0) {
      throw new ValidationError("recommendedVersion must not be lower than minimumSupportedVersion.");
    }
    await this.storage.put(`${this.envBase(applicationId, environment)}/update-policy/policy.json`, next);
    await this.advanced.audit("update_policy.updated", applicationId, environment, "update_policy", environment, actor, {
      minimumSupportedVersion: next.minimumSupportedVersion ?? "",
      latestVersion: next.latestVersion ?? "",
    });
    return next;
  }

  async evaluateUpdate(applicationId: string, environment: APEnvironment, context: { appVersion: string; buildNumber: string; platform?: string | null; channelKey?: string | null }): Promise<UpdateRequirementRecord> {
    const policy = await this.getUpdatePolicy(applicationId, environment);
    return evaluateUpdateRequirement(policy, {
      appVersion: context.appVersion,
      buildNumber: context.buildNumber,
      platform: context.platform ?? null,
      channelKey: context.channelKey ?? null,
    });
  }

  // MARK: - Rollouts

  async listRollouts(applicationId: string, environment: APEnvironment): Promise<RolloutRecord[]> {
    await this.core.applications.require(applicationId);
    const records = await this.storage.listJson<RolloutRecord>(`${this.envBase(applicationId, environment)}/rollouts/`);
    return records.map((record) => record.value).sort((a, b) => a.name.localeCompare(b.name));
  }

  private parseRolloutChanges(value: unknown): RolloutRecord["scheduledChanges"] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 50) throw new ValidationError("scheduledChanges must be an array of at most 50 entries.");
    return value
      .map((entry) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new ValidationError("Each scheduled change must be an object.");
        const raw = entry as Record<string, unknown>;
        const at = optionalDate(raw.at, "scheduledChanges.at");
        if (!at) throw new ValidationError("scheduledChanges.at is required.");
        const percentage = optionalNumber(raw.percentage, "scheduledChanges.percentage", 0, 100);
        if (percentage === null) throw new ValidationError("scheduledChanges.percentage is required.");
        return { at, percentage };
      })
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  async createRollout(applicationId: string, environment: APEnvironment, body: unknown, actor: string): Promise<RolloutRecord> {
    await this.core.applications.requireActive(applicationId);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ValidationError("Rollout must be a JSON object.");
    const data = body as Record<string, unknown>;
    const targetType = data.targetType ?? "feature";
    if (targetType !== "feature" && targetType !== "configuration" && targetType !== "release") throw new ValidationError("targetType must be feature, configuration, or release.");
    const percentage = optionalNumber(data.percentage ?? 0, "percentage", 0, 100) ?? 0;
    const now = this.now().toISOString();
    const id = randomId("ap_roll", 8);
    const record: RolloutRecord = {
      schemaVersion: 1,
      id,
      applicationId,
      environment,
      name: text(data.name, "name", 1, 100),
      description: optionalText(data.description, "description", 1000) ?? "",
      targetType: targetType as RolloutRecord["targetType"],
      targetKey: optionalText(data.targetKey, "targetKey", 128) ?? "",
      status: "active",
      percentage,
      seed: optionalText(data.seed, "seed", 128) ?? randomId("seed", 8),
      allowlistInstallations: identifierList(data.allowlistInstallations, "allowlistInstallations", 500),
      groupIds: identifierList(data.groupIds, "groupIds"),
      capabilityIds: identifierList(data.capabilityIds, "capabilityIds"),
      platforms: identifierList(data.platforms, "platforms", 20).map((item) => item.toLowerCase()),
      minimumAppVersion: optionalVersion(data.minimumAppVersion, "minimumAppVersion"),
      maximumAppVersion: optionalVersion(data.maximumAppVersion, "maximumAppVersion"),
      startAt: optionalDate(data.startAt, "startAt"),
      endAt: optionalDate(data.endAt, "endAt"),
      scheduledChanges: this.parseRolloutChanges(data.scheduledChanges),
      preserveAssignments: data.preserveAssignments !== false,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.storage.createJson(`${this.envBase(applicationId, environment)}/rollouts/${id}.json`, record);
    await this.advanced.audit("rollout.created", applicationId, environment, "rollout", id, actor, { name: record.name, percentage });
    await this.core.events.emit("rollout.started", { rolloutId: id, percentage, targetType, targetKey: record.targetKey }, { applicationId, environment });
    return record;
  }

  async updateRollout(applicationId: string, environment: APEnvironment, rolloutId: string, patch: unknown, actor: string): Promise<RolloutRecord> {
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new ValidationError("Rollout update must be a JSON object.");
    const data = patch as Record<string, unknown>;
    const path = `${this.envBase(applicationId, environment)}/rollouts/${assertSafeSegment(rolloutId, "rollout id")}.json`;
    const result = await this.storage.updateJson<RolloutRecord>(path, (current, stamp) => {
      if (!current) throw new NotFoundError("The rollout was not found.");
      if (data.seed !== undefined) throw new ValidationError("The rollout seed cannot be changed; create a new rollout to re-bucket installations.");
      return {
        ...current,
        name: data.name !== undefined ? text(data.name, "name", 1, 100) : current.name,
        description: data.description !== undefined ? optionalText(data.description, "description", 1000) ?? "" : current.description,
        targetKey: data.targetKey !== undefined ? optionalText(data.targetKey, "targetKey", 128) ?? "" : current.targetKey,
        percentage: data.percentage !== undefined ? optionalNumber(data.percentage, "percentage", 0, 100) ?? current.percentage : current.percentage,
        allowlistInstallations: data.allowlistInstallations !== undefined ? identifierList(data.allowlistInstallations, "allowlistInstallations", 500) : current.allowlistInstallations,
        groupIds: data.groupIds !== undefined ? identifierList(data.groupIds, "groupIds") : current.groupIds,
        capabilityIds: data.capabilityIds !== undefined ? identifierList(data.capabilityIds, "capabilityIds") : current.capabilityIds,
        platforms: data.platforms !== undefined ? identifierList(data.platforms, "platforms", 20).map((item) => item.toLowerCase()) : current.platforms,
        minimumAppVersion: data.minimumAppVersion !== undefined ? optionalVersion(data.minimumAppVersion, "minimumAppVersion") : current.minimumAppVersion,
        maximumAppVersion: data.maximumAppVersion !== undefined ? optionalVersion(data.maximumAppVersion, "maximumAppVersion") : current.maximumAppVersion,
        startAt: data.startAt !== undefined ? optionalDate(data.startAt, "startAt") : current.startAt,
        endAt: data.endAt !== undefined ? optionalDate(data.endAt, "endAt") : current.endAt,
        scheduledChanges: data.scheduledChanges !== undefined ? this.parseRolloutChanges(data.scheduledChanges) : current.scheduledChanges,
        updatedAt: stamp,
        updatedBy: actor,
      };
    });
    if (!result) throw new StorageFailureError("Rollout update did not complete.");
    await this.advanced.audit("rollout.updated", applicationId, environment, "rollout", rolloutId, actor, { percentage: result.value.percentage });
    await this.core.events.emit("rollout.updated", { rolloutId, percentage: result.value.percentage }, { applicationId, environment });
    return result.value;
  }

  async rolloutAction(applicationId: string, environment: APEnvironment, rolloutId: string, action: string, actor: string): Promise<RolloutRecord> {
    if (!["suspend", "resume", "cancel", "complete"].includes(action)) throw new ValidationError("Unsupported rollout action.");
    if (action === "cancel" && (await this.core.security.policy()).sensitiveOperationConfirmation) {
      // Cancellation is reversible only by creating a new rollout; it is a sensitive action.
    }
    const path = `${this.envBase(applicationId, environment)}/rollouts/${assertSafeSegment(rolloutId, "rollout id")}.json`;
    const status: RolloutRecord["status"] = action === "suspend" ? "suspended" : action === "resume" ? "active" : action === "cancel" ? "cancelled" : "completed";
    const result = await this.storage.updateJson<RolloutRecord>(path, (current, stamp) => {
      if (!current) throw new NotFoundError("The rollout was not found.");
      return { ...current, status, percentage: action === "complete" ? 100 : current.percentage, updatedAt: stamp, updatedBy: actor };
    });
    if (!result) throw new StorageFailureError("Rollout action did not complete.");
    await this.advanced.audit(`rollout.${action}`, applicationId, environment, "rollout", rolloutId, actor, { status });
    await this.core.events.emit(action === "complete" ? "rollout.completed" : "rollout.updated", { rolloutId, status }, { applicationId, environment });
    return result.value;
  }

  private async recordRolloutObservation(applicationId: string, environment: APEnvironment, rolloutId: string, installationId: string, featureKey: string): Promise<void> {
    const id = sha256Hex(installationId).slice(0, 32);
    const path = `${this.envBase(applicationId, environment)}/rollout-observations/${assertSafeSegment(rolloutId, "rollout id")}/${id}.json`;
    try {
      await this.storage.updateJson<{ rolloutId: string; observedAt: string; featureKey: string }>(path, (_current, stamp) => ({
        rolloutId,
        observedAt: stamp,
        featureKey,
      }));
    } catch {
      // Observation is advisory; never fail a snapshot request because of it.
    }
  }

  async rolloutAdoption(applicationId: string, environment: APEnvironment, rolloutId: string): Promise<{ observedInstallations: number; note: string }> {
    const prefix = `applications/${this.appSegment(applicationId)}/environments/${environment}/rollout-observations/${assertSafeSegment(rolloutId, "rollout id")}/`;
    const records = await this.storage.listJson<{ rolloutId: string }>(prefix);
    return {
      observedInstallations: records.length,
      note: "Observed snapshot evaluations recorded server-side. This is not verified usage analytics.",
    };
  }

  // MARK: - Snapshot

  private async evaluateFlagsForContext(
    applicationId: string,
    environment: APEnvironment,
    context: EvaluationContext,
    flags: FeatureFlagRecord[],
    channel: ReleaseChannelRecord | null,
    rollouts: RolloutLookup
  ): Promise<{ values: Record<string, { value: unknown; type: string; revision: number; source: string; reason: string | null }>; rolloutRefs: { rolloutId: string; featureKey: string }[] }> {
    const values: Record<string, { value: unknown; type: string; revision: number; source: string; reason: string | null }> = {};
    const rolloutRefs: { rolloutId: string; featureKey: string }[] = [];
    for (const flag of flags) {
      if (flag.archived) continue;
      const evaluated = evaluateFlag(flag, context, { callerDefault: flag.defaultValue, channelOverrides: channel?.featureFlagOverrides, rollouts });
      values[flag.key] = { value: evaluated.value, type: flag.type, revision: evaluated.revision ?? flag.revision, source: evaluated.source, reason: evaluated.reason };
      if (evaluated.source === "rule" || evaluated.source === "flag_default") {
        const referenced = new Set<string>();
        if (flag.rollout.rolloutId) referenced.add(flag.rollout.rolloutId);
        for (const rule of flag.rules) if (rule.conditions.rolloutId) referenced.add(rule.conditions.rolloutId);
        for (const rolloutId of referenced) rolloutRefs.push({ rolloutId, featureKey: flag.key });
      }
    }
    return { values, rolloutRefs };
  }

  private async configurationForContext(
    applicationId: string,
    environment: APEnvironment,
    context: EvaluationContext,
    rollouts: RolloutLookup
  ): Promise<{ revision: number | null; values: Record<string, unknown> }> {
    const revision = await this.effectiveConfigRevision(applicationId, environment, context.now);
    if (!revision) return { revision: null, values: {} };
    const resolved = resolveConfigurationValues(revision, revision.schema, revision.overrides, context, { rollouts });
    return { revision: revision.revision, values: resolved.values };
  }

  private async publicContext(
    application: ApplicationRecord,
    environment: APEnvironment,
    installationId: string,
    platform: string | null,
    appVersion: string,
    buildNumber: string,
    accountId: string | null,
    now: Date
  ): Promise<EvaluationContext> {
    void application;
    void environment;
    return {
      applicationId: application.id,
      environment,
      installationId,
      platform,
      appVersion,
      buildNumber,
      accountId,
      groupIds: [],
      capabilityIds: [],
      profileIds: [],
      channelKey: null,
      now,
    };
  }

  /**
   * Builds the consolidated, signed application snapshot. The public section is
   * safe for unauthenticated clients; the authorized section is present only
   * when a valid signed authorization token for this installation is supplied.
   */
  async buildSignedSnapshot(
    query: Record<string, unknown>,
    authorizationToken?: string | null
  ): Promise<{ token: string; payload: SnapshotPayload }> {
    const applicationId = text(query.applicationId, "applicationId", 1, 128);
    const environmentValue = query.environment;
    if (environmentValue !== "development" && environmentValue !== "beta" && environmentValue !== "production") {
      throw new ValidationError("environment must be development, beta, or production.");
    }
    const environment = environmentValue;
    const installationId = text(query.installationId, "installationId", 8, 100);
    if (!/^[A-Za-z0-9_-]+$/.test(installationId)) throw new ValidationError("installationId is not valid.");
    const platform = optionalText(query.platform, "platform", 64);
    const appVersion = optionalText(query.appVersion, "appVersion", 64) ?? "1.0.0";
    const buildNumber = optionalText(query.buildNumber, "buildNumber", 64) ?? "1";
    const accountId = optionalText(query.accountId, "accountId", 128);
    const requestedChannelKey = optionalText(query.channel, "channel", 40)?.toLowerCase() ?? null;
    const { app, policy } = await this.core.requireEnvironment(applicationId, environment);
    const now = this.now();
    const effectivePolicy: PolicyRecord = { ...policy, provisioningEnabled: policy.provisioningEnabled && app.provisioningEnabled };

    // Authorization verification (never trust client-supplied authorization data).
    let authorized: Record<string, unknown> | null = null;
    let authorizationError: string | null = null;
    let session: SessionRecord | null = null;
    let entitlements: SessionEntitlements = { capabilityGrants: [], capabilityDenies: [], profileIds: [], groupIds: [] };
    let state: Awaited<ReturnType<typeof buildEffectiveState>> | null = null;
    const emergency = await loadEmergencyPolicy(this.storage, applicationId, environment);
    const maintenancePolicies = await loadMaintenancePolicies(this.storage, applicationId, environment);
    const device = await this.core.devices.get(applicationId, environment, installationId);

    if (authorizationToken) {
      try {
        const claims = verifyAuthorizationToken(authorizationToken, this.config);
        if (claims.applicationID !== applicationId || claims.environment !== environment) {
          authorizationError = "invalid_application_scope";
        } else {
          const storedSession = await this.core.sessions.get(applicationId, environment, claims.sessionID);
          if (!storedSession) authorizationError = "revoked";
          else if (storedSession.installationId !== installationId || (storedSession.deviceBound && claims.installationID !== installationId)) authorizationError = "device_mismatch";
          else if (storedSession.revoked) authorizationError = "revoked";
          else if (new Date(storedSession.expiresAt).getTime() <= now.getTime()) authorizationError = "expired";
          else if (device?.revoked) authorizationError = "device_revoked";
          else if (emergency?.revocationCutoffAt && new Date(storedSession.issuedAt).getTime() < new Date(emergency.revocationCutoffAt).getTime()) authorizationError = "revoked";
          else if (storedSession.authorizationGeneration !== policy.authorizationGeneration) authorizationError = "policy_changed";
          else session = storedSession;
        }
      } catch {
        authorizationError = "invalid_token";
      }
    }

    const channels = await this.listChannels(applicationId);
    const rollouts = await this.loadRolloutsFor(applicationId, environment);
    const flags = await this.listFeatureFlags(applicationId, environment).catch(() => [] as FeatureFlagRecord[]);
    const announcements = await this.storage
      .listJson<AnnouncementRecord>(`${this.envBase(applicationId, environment)}/announcements/`)
      .then((records) => records.map((record) => record.value))
      .catch(() => [] as AnnouncementRecord[]);
    const updatePolicy = await this.getUpdatePolicy(applicationId, environment).catch(() => null);

    // Public evaluation: anonymous context, no group/capability/profile entitlements.
    const publicContext = await this.publicContext(app, environment, installationId, platform ?? device?.platform ?? null, appVersion, buildNumber, accountId, now);
    const publicChannelResolution = resolveReleaseChannel(channels, {
      environment,
      now,
      appVersion,
      buildNumber,
      capabilityIds: [],
      profileIds: [],
      groupIds: [],
      requestedChannelKey,
    });
    const publicChannel = publicChannelResolution.eligible ? publicChannelResolution.channel : channels.find((channel) => channel.key === "production" && channel.enabled && !channel.archived) ?? null;
    const publicContextWithChannel: EvaluationContext = { ...publicContext, channelKey: publicChannel?.key ?? null };
    const publicFlags = await this.evaluateFlagsForContext(applicationId, environment, publicContextWithChannel, flags, publicChannel, rollouts);
    const publicConfig = await this.configurationForContext(applicationId, environment, publicContextWithChannel, rollouts);
    const publicMaintenance = evaluateMaintenance(maintenancePolicies, {
      environment,
      platform: publicContext.platform,
      appVersion,
      channelKey: publicChannel?.key ?? null,
      now,
      profileIds: [],
      installationId,
    });

    const publicPayload: Record<string, unknown> = {
      application: { id: app.id, name: app.name, bundleIdentifier: app.bundleIdentifier },
      environment,
      serverTime: now.toISOString(),
      policy: {
        mode: effectivePolicy.mode,
        revision: policy.revision,
        authorizationGeneration: policy.authorizationGeneration,
        provisioningEnabled: effectivePolicy.provisioningEnabled,
        customMessage: effectivePolicy.customMessage || null,
        maintenanceMessage: effectivePolicy.maintenanceMessage || null,
        minimumAppVersion: effectivePolicy.minimumAppVersion,
        minimumBuildNumber: effectivePolicy.minimumBuildNumber,
      },
      policyToken: signPolicyToken(effectivePolicy, this.config, now),
      capabilitiesKnown: await this.advanced.listCapabilities(applicationId).then((items) => items.filter((item) => !item.archived).map((item) => item.key)).catch(() => []),
      maintenance: {
        active: publicMaintenance.active,
        message: publicMaintenance.message,
        reason: publicMaintenance.reason,
        supportURL: publicMaintenance.supportURL,
        expectedEndAt: publicMaintenance.expectedEndAt,
        restrictedAccess: publicMaintenance.restrictedAccess,
        emergency: emergency
          ? { suspendRedemptions: emergency.suspendRedemptions, suspendAccessRequests: emergency.suspendAccessRequests, revokeAuthorizations: emergency.revokeAuthorizations }
          : null,
      },
      announcements: evaluateAnnouncements(announcements, {
        environment,
        platform: publicContext.platform,
        groupIds: [],
        channelKey: publicChannel?.key ?? null,
        now,
      }).map((record) => ({
        id: record.id,
        title: record.title,
        message: record.message,
        priority: record.priority,
        kind: record.kind,
        activationAt: record.activationAt,
        expiresAt: record.expiresAt,
        action: record.action,
        dismissalPolicy: record.dismissalPolicy,
        dismissDurationSeconds: record.dismissDurationSeconds,
      })),
      release: {
        channelKey: publicChannel?.key ?? null,
        channelName: publicChannel?.name ?? null,
        eligible: publicChannelResolution.eligible,
        reason: publicChannelResolution.reason,
        minimumSupportedVersion: publicChannel?.minimumSupportedVersion ?? null,
        minimumBuildNumber: publicChannel?.minimumBuildNumber ?? null,
        recommendedVersion: publicChannel?.recommendedVersion ?? null,
      },
      update: evaluateUpdateRequirement(updatePolicy, { appVersion, buildNumber, platform: publicContext.platform, channelKey: publicChannel?.key ?? null }),
      features: publicFlags.values,
      configuration: publicConfig,
      authorizationError,
    };

    // Authorized evaluation.
    if (session) {
      entitlements = entitlementsFromSession(session);
      state = await buildEffectiveState(this.storage, applicationId, environment, {
        installationId,
        platform: platform ?? device?.platform ?? null,
        appVersion,
        buildNumber,
        accountId: accountId ?? session.accountId,
        channelKey: requestedChannelKey,
        entitlements,
        now,
      });
      const channelResolution = resolveReleaseChannel(channels, {
        environment,
        now,
        appVersion,
        buildNumber,
        capabilityIds: state.capabilityIds,
        profileIds: state.profileIds,
        groupIds: state.groupIds,
        requestedChannelKey,
      });
      const channel = channelResolution.eligible ? channelResolution.channel : defaultProductionChannel(channels);
      const context: EvaluationContext = { ...state.context, channelKey: channel?.key ?? null, accountId: accountId ?? session.accountId };
      const authorizedFlags = await this.evaluateFlagsForContext(applicationId, environment, context, flags, channel, rollouts);
      const authorizedConfig = await this.configurationForContext(applicationId, environment, context, rollouts);
      const maintenance = evaluateMaintenance(maintenancePolicies, {
        environment,
        platform: context.platform,
        appVersion,
        channelKey: channel?.key ?? null,
        now,
        profileIds: state.profileIds,
        installationId,
      });
      const announcementList = evaluateAnnouncements(announcements, {
        environment,
        platform: context.platform,
        groupIds: state.groupIds,
        channelKey: channel?.key ?? null,
        now,
      }).map((record) => ({
        id: record.id,
        title: record.title,
        message: record.message,
        priority: record.priority,
        kind: record.kind,
        activationAt: record.activationAt,
        expiresAt: record.expiresAt,
        action: record.action,
        dismissalPolicy: record.dismissalPolicy,
        dismissDurationSeconds: record.dismissDurationSeconds,
      }));
      authorized = {
        authorization: {
          authorizationID: session.authorizationId,
          sessionID: session.id,
          installationID: session.installationId,
          expiresAt: session.expiresAt,
          deviceBound: session.deviceBound,
        },
        capabilities: state.capabilities,
        activeCapabilities: state.capabilityIds,
        profiles: state.profiles
          .filter((profile) => state?.profileIds.includes(profile.id))
          .map((profile) => ({ id: profile.id, name: profile.name, precedence: profile.precedence, revision: profile.revision })),
        groups: state.groups.filter((group) => state?.groupIds.includes(group.id)).map((group) => ({ id: group.id, name: group.name })),
        features: authorizedFlags.values,
        configuration: authorizedConfig,
        release: {
          channelKey: channel?.key ?? null,
          channelName: channel?.name ?? null,
          eligible: channelResolution.eligible,
          reason: channelResolution.reason,
          minimumSupportedVersion: channel?.minimumSupportedVersion ?? null,
          minimumBuildNumber: channel?.minimumBuildNumber ?? null,
          recommendedVersion: channel?.recommendedVersion ?? null,
        },
        update: evaluateUpdateRequirement(updatePolicy, { appVersion, buildNumber, platform: context.platform, channelKey: channel?.key ?? null }),
        maintenance: {
          active: maintenance.active,
          message: maintenance.message,
          reason: maintenance.reason,
          supportURL: maintenance.supportURL,
          expectedEndAt: maintenance.expectedEndAt,
          restrictedAccess: maintenance.restrictedAccess,
        },
        announcements: announcementList,
      };
      // Record observed adoption for rollouts referenced by evaluated flags.
      for (const reference of authorizedFlags.rolloutRefs) {
        const rollout = rollouts(reference.rolloutId);
        if (rollout && isAssignedToRollout(rollout, context, rollouts)) {
          await this.recordRolloutObservation(applicationId, environment, rollout.id, installationId, reference.featureKey);
        }
      }
    }

    const issuedAt = Math.floor(now.getTime() / 1000);
    const expiresAt = issuedAt + 300;
    const revisionSeed = JSON.stringify({ publicPayload, authorized, policyRevision: policy.revision });
    const snapshotRevision = crypto.createHash("sha256").update(revisionSeed).digest("hex").slice(0, 32);
    const payload: SnapshotPayload = {
      typ: "ap-snapshot",
      applicationID: applicationId,
      environment,
      issuedAt,
      expiresAt,
      snapshotRevision,
      public: publicPayload,
      authorized,
    };
    const token = signJws({ alg: "ES256", kid: this.config.signingKeyId, typ: "JWT" }, payload as unknown as Record<string, unknown>, this.config.signingPrivateKey);
    return { token, payload };
  }

  // MARK: - Rollout compatibility helper (kept for tests)

  rolloutAssigned(rollout: RolloutRecord, context: EvaluationContext, rollouts?: RolloutLookup): boolean {
    return isAssignedToRollout(rollout, context, rollouts);
  }

  // MARK: - Security Center

  async securityEvents(query: { applicationId?: string | null; environment?: string | null; severity?: string | null; type?: string | null; installationId?: string | null; search?: string | null; limit?: number; cursor?: string | null }): Promise<{ items: SecurityEventRecord[]; nextCursor: string | null }> {
    return this.core.security.list(query);
  }

  async securityOverview(applicationId: string, environment: APEnvironment): Promise<Record<string, unknown>> {
    const now = this.now();
    const since = now.getTime() - 24 * 60 * 60 * 1000;
    const events = await this.storage.listJson<SecurityEventRecord>(`${this.envBase(applicationId, environment)}/security/events/`).catch(() => []);
    const recent = events.map((record) => record.value).filter((event) => new Date(event.timestamp).getTime() >= since);
    const bySeverity: Record<string, number> = { info: 0, low: 0, medium: 0, high: 0, critical: 0 };
    for (const event of recent) bySeverity[event.severity] = (bySeverity[event.severity] ?? 0) + 1;
    const auditRecords = await this.storage.listJson<import("./models").AuditRecord>("audit/").catch(() => []);
    const authActivity = auditRecords
      .map((record) => record.value)
      .filter((record) => record.action.startsWith("admin."))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 20);
    const policy = await this.core.security.policy();
    const integrity = await this.storageIntegrity();
    return {
      generatedAt: now.toISOString(),
      windowStart: new Date(since).toISOString(),
      eventCount24h: recent.length,
      bySeverity,
      events: recent.sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 50),
      policy,
      signingKeys: this.signingKeyStatus(),
      storageIntegrity: integrity,
      authActivity,
      applicationId,
      environment,
      riskDisclaimer: "Risk scores use deterministic rules over persisted events. They do not guarantee fraud detection.",
      sustainedEvents: recent.filter((event) => event.severity === "high" || event.severity === "critical").length,
    };
  }

  signingKeyStatus(): { activeKeyId: string; tokenFormat: string; keys: { keyId: string; role: "active" | "previous"; fingerprint: string }[] } {
    const publicKeys = [
      { keyId: this.config.signingKeyId, role: "active" as const, material: this.config.signingPublicKey },
      ...this.config.additionalPublicKeys.map((key) => ({ keyId: key.keyId, role: "previous" as const, material: key.publicKeyBase64 })),
    ];
    return {
      activeKeyId: this.config.signingKeyId,
      tokenFormat: "JWS-ES256",
      keys: publicKeys.map((key) => ({ keyId: key.keyId, role: key.role, fingerprint: sha256Hex(key.material).slice(0, 16) })),
    };
  }

  async storageIntegrity(): Promise<Record<string, unknown>> {
    const health = await this.core.healthManager.health();
    const marker = await this.storage.readJson<{ version: number; updatedAt: string }>("system/migrations/v1.json").catch(() => null);
    const failures = await this.storage
      .listJson<SecurityEventRecord>("security/events/")
      .then((records) => records.filter((record) => record.value.type === "storage_failure").length)
      .catch(() => 0);
    return {
      configured: health.configured,
      reachable: health.reachable,
      latencyMs: health.latencyMs,
      namespace: health.namespace,
      checkedAt: health.checkedAt,
      error: health.error,
      schemaMigration: marker?.value ?? null,
      storageFailureEvents: failures,
    };
  }
}

function defaultProductionChannel(channels: ReleaseChannelRecord[]): ReleaseChannelRecord | null {
  return channels.find((channel) => channel.key === "production" && channel.enabled && !channel.archived) ?? channels.find((channel) => channel.enabled && !channel.archived) ?? null;
}

export { rolloutStateAt, effectiveRolloutPercentage, optionalText as parseText, sha256Hex };
export type { EventRecord };
