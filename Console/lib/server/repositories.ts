import crypto from "node:crypto";
import type {
  APEnvironment,
  AuditView,
  CodeCreateOptions,
  CodeEffectiveStatus,
  CodeView,
  DeviceView,
  GeneratorOptions,
  Paged,
  PolicyView,
  SessionView,
} from "../../types/contracts";
import { ENVIRONMENTS } from "../../types/contracts";
import { buildAlphabet, formatCode, validateCustomCode, validateGeneratorOptions } from "../code-format";
import {
  codeLookupHash,
  constantTimeEqual,
  hashAccessCode,
  normalizeCode,
  randomId,
  randomToken,
  sha256Hex,
  verifyAccessCode,
} from "./crypto";
import {
  AlreadyExistsError,
  ConflictError,
  NotFoundError,
  StorageFailureError,
  ValidationError,
} from "./errors";
import type {
  AdminSessionRecord,
  ApplicationRecord,
  AuditRecord,
  CodeRecord,
  DeviceRecord,
  PolicyRecord,
  RateLimitRecord,
  SessionRecord,
} from "./models";
import { isEnvironment, isPolicyMode } from "./signing";
import { assertSafeSegment, paginate, type BlobStorageManager, type StoredRecord } from "./storage";

// MARK: - Validation helpers

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ValidationError(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

export { requireRecord };

function optionalString(value: unknown, label: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ValidationError(`${label} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new ValidationError(`${label} must be at most ${maxLength} characters.`);
  return trimmed.length > 0 ? trimmed : null;
}

function optionalIsoDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ValidationError(`${label} must be an ISO date string.`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ValidationError(`${label} must be a valid ISO date.`);
  return date.toISOString();
}

function optionalPositiveInteger(value: unknown, label: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`${label} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function optionalBoolean(value: unknown, label: string): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") throw new ValidationError(`${label} must be a boolean.`);
  return value;
}

const VERSION_PATTERN = /^[0-9]+(\.[0-9]+)*$/;

// MARK: - Applications

export class ApplicationRepository {
  constructor(private readonly storage: BlobStorageManager, private readonly policies: PolicyRepository) {}

  async list(): Promise<ApplicationRecord[]> {
    const records = await this.storage.listJson<ApplicationRecord>("applications/");
    return records
      .filter((record) => record.pathname.endsWith("/metadata.json"))
      .map((record) => record.value)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(applicationId: string): Promise<ApplicationRecord | null> {
    const id = assertSafeSegment(applicationId, "application identifier");
    const record = await this.storage.readJson<ApplicationRecord>(`applications/${id}/metadata.json`);
    return record?.value ?? null;
  }

  async require(applicationId: string): Promise<ApplicationRecord> {
    const app = await this.get(applicationId);
    if (!app) throw new NotFoundError("The application was not found.");
    return app;
  }

  async requireActive(applicationId: string): Promise<ApplicationRecord> {
    const app = await this.require(applicationId);
    if (app.archived) throw new ConflictError("The application is archived.", "application_archived");
    return app;
  }

  async create(
    input: { name: unknown; bundleIdentifier: unknown; environments?: unknown; provisioningEnabled?: unknown },
    actor: string
  ): Promise<ApplicationRecord> {
    const data = requireRecord(input, "Application");
    const name = optionalString(data.name, "name", 80);
    if (!name) throw new ValidationError("Application name is required.");
    const bundleIdentifier = optionalString(data.bundleIdentifier, "bundleIdentifier", 200);
    if (!bundleIdentifier || !/^[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(bundleIdentifier)) {
      throw new ValidationError("bundleIdentifier must be a valid reverse-DNS identifier, for example com.example.app.");
    }
    let environments: APEnvironment[] = [...ENVIRONMENTS];
    if (data.environments !== undefined) {
      if (!Array.isArray(data.environments) || data.environments.length === 0) {
        throw new ValidationError("environments must be a non-empty array.");
      }
      const parsed: APEnvironment[] = [];
      for (const item of data.environments) {
        if (!isEnvironment(item)) throw new ValidationError("Unknown environment value.");
        if (!parsed.includes(item)) parsed.push(item);
      }
      environments = parsed;
    }
    const provisioningEnabled = data.provisioningEnabled === undefined ? true : optionalBoolean(data.provisioningEnabled, "provisioningEnabled");
    if (provisioningEnabled === null) throw new ValidationError("provisioningEnabled must be a boolean.");

    const now = new Date().toISOString();
    const id = randomId("ap_app", 8);
    const app: ApplicationRecord = {
      schemaVersion: 1,
      id,
      name,
      bundleIdentifier,
      environments,
      provisioningEnabled,
      archived: false,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const createdPolicyPaths: string[] = [];
    try {
      for (const environment of environments) {
        await this.policies.createDefault(id, environment, actor);
        createdPolicyPaths.push(`applications/${id}/environments/${environment}/policy.json`);
      }
      await this.storage.createJson(`applications/${id}/metadata.json`, app);
    } catch (error) {
      for (const path of createdPolicyPaths) {
        try {
          await this.storage.delete(path);
        } catch {
          // Best-effort rollback of policy defaults.
        }
      }
      if (error instanceof AlreadyExistsError) {
        throw new ConflictError("Could not allocate a unique application identifier; try again.");
      }
      throw error;
    }
    return app;
  }

  async update(applicationId: string, patch: unknown): Promise<ApplicationRecord> {
    const id = assertSafeSegment(applicationId, "application identifier");
    const data = requireRecord(patch, "Application update");
    const existing = await this.require(id);

    const updates: Partial<ApplicationRecord> = {};
    if (data.name !== undefined) {
      const name = optionalString(data.name, "name", 80);
      if (!name) throw new ValidationError("Application name must not be empty.");
      updates.name = name;
    }
    if (data.bundleIdentifier !== undefined) {
      const bundleIdentifier = optionalString(data.bundleIdentifier, "bundleIdentifier", 200);
      if (!bundleIdentifier || !/^[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(bundleIdentifier)) {
        throw new ValidationError("bundleIdentifier must be a valid reverse-DNS identifier.");
      }
      updates.bundleIdentifier = bundleIdentifier;
    }
    if (data.provisioningEnabled !== undefined) {
      const flag = optionalBoolean(data.provisioningEnabled, "provisioningEnabled");
      if (flag === null) throw new ValidationError("provisioningEnabled must be a boolean.");
      updates.provisioningEnabled = flag;
    }
    if (data.archived !== undefined) {
      const archived = optionalBoolean(data.archived, "archived");
      if (archived === null) throw new ValidationError("archived must be a boolean.");
      updates.archived = archived;
      updates.archivedAt = archived ? new Date().toISOString() : null;
    }
    let newEnvironments: APEnvironment[] | null = null;
    if (data.environments !== undefined) {
      if (!Array.isArray(data.environments) || data.environments.length === 0) {
        throw new ValidationError("environments must be a non-empty array.");
      }
      const parsed: APEnvironment[] = [];
      for (const item of data.environments) {
        if (!isEnvironment(item)) throw new ValidationError("Unknown environment value.");
        if (!parsed.includes(item)) parsed.push(item);
      }
      newEnvironments = parsed;
      updates.environments = parsed;
    }

    const result = await this.storage.updateJson<ApplicationRecord>(`applications/${id}/metadata.json`, (current, now) => {
      if (!current) throw new NotFoundError("The application was not found.");
      return {
        ...current,
        ...updates,
        environments: newEnvironments ?? current.environments,
        updatedAt: now,
      };
    });
    if (!result) throw new StorageFailureError("Application update did not complete.");
    if (newEnvironments) {
      for (const environment of newEnvironments) {
        if (!existing.environments.includes(environment)) {
          await this.policies.createDefault(id, environment, "system");
        }
      }
    }
    return result.value;
  }
}

// MARK: - Policies

const DEFAULT_POLICY_VALUES: Omit<PolicyRecord, "applicationId" | "environment" | "updatedAt" | "updatedBy"> = {
  schemaVersion: 1,
  mode: "access_code_required",
  provisioningEnabled: true,
  keepAuthorizedUsersAuthorized: true,
  allowNewAuthorizations: true,
  requireSessionRevalidation: false,
  minimumAppVersion: null,
  minimumBuildNumber: null,
  maximumOfflineAuthorizationDurationSeconds: 86_400,
  allowOfflineAuthorization: true,
  sessionDurationSeconds: 2_592_000,
  revalidationIntervalSeconds: 3_600,
  deviceBindingRequired: true,
  allowedAccountIds: [],
  customMessage: "",
  maintenanceMessage: "",
  revision: 1,
  authorizationGeneration: 1,
};

export class PolicyRepository {
  constructor(private readonly storage: BlobStorageManager) {}

  private path(applicationId: string, environment: APEnvironment): string {
    return `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${assertSafeSegment(environment, "environment")}/policy.json`;
  }

  async createDefault(applicationId: string, environment: APEnvironment, actor: string): Promise<PolicyRecord> {
    const path = this.path(applicationId, environment);
    try {
      const record: PolicyRecord = {
        ...DEFAULT_POLICY_VALUES,
        applicationId,
        environment,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
      const created = await this.storage.createJson(path, record);
      return created.value;
    } catch (error) {
      if (error instanceof AlreadyExistsError) {
        const existing = await this.get(applicationId, environment);
        if (existing) return existing;
      }
      throw error;
    }
  }

  async get(applicationId: string, environment: string): Promise<PolicyRecord | null> {
    if (!isEnvironment(environment)) return null;
    const record = await this.storage.readJson<PolicyRecord>(this.path(applicationId, environment));
    return record?.value ?? null;
  }

  async require(applicationId: string, environment: string): Promise<PolicyRecord> {
    if (!isEnvironment(environment)) throw new NotFoundError("The environment was not found.");
    const policy = await this.get(applicationId, environment);
    if (!policy) throw new NotFoundError("The policy for this environment was not found.");
    return policy;
  }

  async update(
    applicationId: string,
    environment: APEnvironment,
    patch: unknown,
    actor: string,
    options: { invalidateSessions?: boolean } = {}
  ): Promise<PolicyRecord> {
    const data = requireRecord(patch, "Policy update");
    const path = this.path(applicationId, environment);

    const updates: Partial<PolicyRecord> = {};
    if (data.mode !== undefined) {
      if (!isPolicyMode(data.mode)) throw new ValidationError("Unknown policy mode.");
      updates.mode = data.mode;
    }
    const booleanFields: (keyof PolicyRecord)[] = [
      "provisioningEnabled",
      "keepAuthorizedUsersAuthorized",
      "allowNewAuthorizations",
      "requireSessionRevalidation",
      "allowOfflineAuthorization",
      "deviceBindingRequired",
    ];
    for (const field of booleanFields) {
      if (data[field] !== undefined) {
        const value = data[field];
        if (typeof value !== "boolean") throw new ValidationError(`${field} must be a boolean.`);
        (updates as Record<string, unknown>)[field] = value;
      }
    }
    if (data.minimumAppVersion !== undefined) {
      const value = optionalString(data.minimumAppVersion, "minimumAppVersion", 32);
      if (value && !VERSION_PATTERN.test(value)) {
        throw new ValidationError("minimumAppVersion must be a dotted numeric version such as 1.2.0.");
      }
      updates.minimumAppVersion = value;
    }
    if (data.minimumBuildNumber !== undefined) {
      const value = optionalString(data.minimumBuildNumber, "minimumBuildNumber", 32);
      if (value && !VERSION_PATTERN.test(value)) {
        throw new ValidationError("minimumBuildNumber must be numeric such as 42.");
      }
      updates.minimumBuildNumber = value;
    }
    if (data.maximumOfflineAuthorizationDurationSeconds !== undefined) {
      const value = optionalPositiveInteger(data.maximumOfflineAuthorizationDurationSeconds, "maximumOfflineAuthorizationDurationSeconds", 0, 2_592_000);
      if (value === null) throw new ValidationError("maximumOfflineAuthorizationDurationSeconds is required.");
      updates.maximumOfflineAuthorizationDurationSeconds = value;
    }
    if (data.sessionDurationSeconds !== undefined) {
      const value = optionalPositiveInteger(data.sessionDurationSeconds, "sessionDurationSeconds", 60, 315_360_000);
      if (value === null) throw new ValidationError("sessionDurationSeconds is required.");
      updates.sessionDurationSeconds = value;
    }
    if (data.revalidationIntervalSeconds !== undefined) {
      const value = optionalPositiveInteger(data.revalidationIntervalSeconds, "revalidationIntervalSeconds", 1, 31_536_000);
      if (value === null) throw new ValidationError("revalidationIntervalSeconds is required.");
      updates.revalidationIntervalSeconds = value;
    }
    if (data.allowedAccountIds !== undefined) {
      if (!Array.isArray(data.allowedAccountIds) || data.allowedAccountIds.length > 500) {
        throw new ValidationError("allowedAccountIds must be an array of at most 500 account identifiers.");
      }
      const accounts: string[] = [];
      for (const item of data.allowedAccountIds) {
        if (typeof item !== "string" || item.trim().length === 0 || item.trim().length > 128) {
          throw new ValidationError("Each account identifier must be a non-empty string of at most 128 characters.");
        }
        accounts.push(item.trim());
      }
      updates.allowedAccountIds = Array.from(new Set(accounts));
    }
    if (data.customMessage !== undefined) {
      updates.customMessage = optionalString(data.customMessage, "customMessage", 500) ?? "";
    }
    if (data.maintenanceMessage !== undefined) {
      updates.maintenanceMessage = optionalString(data.maintenanceMessage, "maintenanceMessage", 500) ?? "";
    }
    const invalidateFlag = data.invalidateAllSessions === true || options.invalidateSessions === true;

    const result = await this.storage.updateJson<PolicyRecord>(path, (current, now) => {
      if (!current) throw new NotFoundError("The policy for this environment was not found.");
      return {
        ...current,
        ...updates,
        revision: current.revision + 1,
        authorizationGeneration: current.authorizationGeneration + (invalidateFlag ? 1 : 0),
        updatedAt: now,
        updatedBy: actor,
      };
    });
    if (!result) throw new StorageFailureError("Policy update did not complete.");
    return result.value;
  }

  toView(policy: PolicyRecord): PolicyView {
    return { ...policy };
  }
}

// MARK: - Access codes

export function codeHint(code: string): string {
  if (code.length <= 4) return "••••";
  return `${code.slice(0, 2)}…${code.slice(-2)}`;
}

export function effectiveCodeStatus(record: CodeRecord, now: Date = new Date()): CodeEffectiveStatus {
  if (record.status === "revoked") return "revoked";
  if (record.status === "disabled") return "disabled";
  if (record.expiresAt && new Date(record.expiresAt).getTime() <= now.getTime()) return "expired";
  if (record.activationAt && new Date(record.activationAt).getTime() > now.getTime()) return "scheduled";
  return "active";
}

export function toCodeView(record: CodeRecord, now: Date = new Date()): CodeView {
  return {
    id: record.id,
    applicationId: record.applicationId,
    environment: record.environment,
    label: record.label,
    notes: record.notes,
    prefix: record.prefix,
    suffix: record.suffix,
    hint: record.hint,
    source: record.source,
    caseSensitive: record.caseSensitive,
    status: record.status,
    effectiveStatus: effectiveCodeStatus(record, now),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    createdBy: record.createdBy,
    activationAt: record.activationAt,
    expiresAt: record.expiresAt,
    maxRedemptions: record.maxRedemptions,
    redemptionCount: record.redemptionCount,
    deviceBindingRequired: record.deviceBindingRequired,
    authorizationDurationSeconds: record.authorizationDurationSeconds,
    revokedAt: record.revokedAt,
    revokedBy: record.revokedBy,
    disabledAt: record.disabledAt,
    profileIds: record.profileIds ?? [],
    capabilityGrants: record.capabilityGrants ?? [],
    capabilityDenies: record.capabilityDenies ?? [],
    groupIds: record.groupIds ?? [],
    templateId: record.templateId ?? null,
    campaignId: record.campaignId ?? null,
    scope: record.scope ?? null,
    dependencies: record.dependencies ?? [],
    upgradePolicy: record.upgradePolicy ?? null,
    rotation: record.rotation ?? null,
  };
}

export interface CodeCreateMetadata {
  label: string;
  notes: string;
  activationAt: string | null;
  expiresAt: string | null;
  maxRedemptions: number | null;
  deviceBindingRequired: boolean | null;
  authorizationDurationSeconds: number | null;
  profileIds: string[];
  capabilityGrants: string[];
  capabilityDenies: string[];
  groupIds: string[];
  templateId: string | null;
  campaignId: string | null;
  scope: { applicationIds: string[]; environments: APEnvironment[] } | null;
  dependencies: { type: string; targetId?: string | null }[];
  upgradePolicy: { mode: "additive" | "replace" | "reject"; replaceProfileIds?: string[] } | null;
}

function optionalIdentifierArray(value: unknown, label: string, maxItems = 100, maxLength = 128): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new ValidationError(`${label} must be an array of at most ${maxItems} identifiers.`);
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0 || item.trim().length > maxLength) {
      throw new ValidationError(`Each entry in ${label} must be a non-empty string of at most ${maxLength} characters.`);
    }
    if (!/^[A-Za-z0-9_.:-]+$/.test(item.trim())) {
      throw new ValidationError(`Each entry in ${label} must use letters, digits, dots, underscores, colons or hyphens.`);
    }
    result.push(item.trim());
  }
  return Array.from(new Set(result));
}

function parseCodeDependencies(value: unknown) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) throw new ValidationError("dependencies must be an array of at most 20 entries.");
  const allowed = new Set(["existing_authorization", "existing_capability", "existing_group", "existing_profile"]);
  const result: { type: string; targetId?: string | null }[] = [];
  for (const entry of value) {
    const record = requireRecord(entry, "Code dependency");
    if (typeof record.type !== "string" || !allowed.has(record.type)) {
      throw new ValidationError("Unsupported code dependency type.");
    }
    const targetId = optionalString(record.targetId, "dependency targetId", 128);
    if (record.type !== "existing_authorization" && !targetId) {
      throw new ValidationError("This dependency requires a targetId.");
    }
    result.push({ type: record.type, targetId });
  }
  return result;
}

function parseCodeUpgradePolicy(value: unknown): { mode: "additive" | "replace" | "reject"; replaceProfileIds?: string[] } | null {
  if (value === undefined || value === null) return null;
  const record = requireRecord(value, "Code upgrade policy");
  if (record.mode !== "additive" && record.mode !== "replace" && record.mode !== "reject") {
    throw new ValidationError("upgradePolicy.mode must be additive, replace, or reject.");
  }
  const policy: { mode: "additive" | "replace" | "reject"; replaceProfileIds?: string[] } = { mode: record.mode };
  if (record.replaceProfileIds !== undefined) {
    policy.replaceProfileIds = optionalIdentifierArray(record.replaceProfileIds, "replaceProfileIds");
  }
  return policy;
}

function parseCodeScope(value: unknown): { applicationIds: string[]; environments: APEnvironment[] } | null {
  if (value === undefined || value === null) return null;
  const record = requireRecord(value, "Code scope");
  const applicationIds = optionalIdentifierArray(record.applicationIds, "scope.applicationIds", 50);
  if (applicationIds.length === 0) throw new ValidationError("scope.applicationIds must contain at least one application identifier.");
  if (!Array.isArray(record.environments) || record.environments.length === 0) {
    throw new ValidationError("scope.environments must be a non-empty array.");
  }
  const environments: APEnvironment[] = [];
  for (const item of record.environments) {
    if (!isEnvironment(item)) throw new ValidationError("Unknown environment in scope.environments.");
    if (!environments.includes(item)) environments.push(item);
  }
  return { applicationIds, environments };
}

export function parseCodeCreateOptions(input: unknown): CodeCreateMetadata {
  const data = input === undefined || input === null ? {} : requireRecord(input, "Code options");
  const options = data as CodeCreateOptions & Record<string, unknown>;
  const metadata: CodeCreateMetadata = {
    label: optionalString(options.label, "label", 100) ?? "",
    notes: optionalString(options.notes, "notes", 1000) ?? "",
    activationAt: optionalIsoDate(options.activationAt, "activationAt"),
    expiresAt: optionalIsoDate(options.expiresAt, "expiresAt"),
    maxRedemptions: optionalPositiveInteger(options.maxRedemptions, "maxRedemptions", 1, 1_000_000),
    deviceBindingRequired: optionalBoolean(options.deviceBindingRequired, "deviceBindingRequired"),
    authorizationDurationSeconds: optionalPositiveInteger(options.authorizationDurationSeconds, "authorizationDurationSeconds", 60, 315_360_000),
    profileIds: optionalIdentifierArray(options.profileIds, "profileIds"),
    capabilityGrants: optionalIdentifierArray(options.capabilityGrants, "capabilityGrants", 100, 128),
    capabilityDenies: optionalIdentifierArray(options.capabilityDenies, "capabilityDenies", 100, 128),
    groupIds: optionalIdentifierArray(options.groupIds, "groupIds"),
    templateId: optionalString(options.templateId, "templateId", 128),
    campaignId: optionalString(options.campaignId, "campaignId", 128),
    scope: parseCodeScope(options.scope),
    dependencies: parseCodeDependencies(options.dependencies),
    upgradePolicy: parseCodeUpgradePolicy(options.upgradePolicy),
  };
  if (metadata.activationAt && metadata.expiresAt && new Date(metadata.expiresAt).getTime() <= new Date(metadata.activationAt).getTime()) {
    throw new ValidationError("expiresAt must be after activationAt.");
  }
  return metadata;
}

export class AccessCodeRepository {
  constructor(private readonly storage: BlobStorageManager, private readonly codeHashSecret: string) {}

  private codesPrefix(applicationId: string, environment: APEnvironment): string {
    return `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${assertSafeSegment(environment, "environment")}/codes/`;
  }

  private recordPath(applicationId: string, environment: APEnvironment, lookupHash: string): string {
    return `${this.codesPrefix(applicationId, environment)}${lookupHash}.json`;
  }

  private buildRecord(
    applicationId: string,
    environment: APEnvironment,
    code: string,
    metadata: CodeCreateMetadata,
    options: {
      source: "generated" | "custom";
      caseSensitive: boolean;
      prefix: string;
      suffix: string;
      actor: string;
      now: string;
    }
  ): CodeRecord {
    const normalized = normalizeCode(code, options.caseSensitive);
    const digest = hashAccessCode(normalized);
    return {
      schemaVersion: 1,
      id: randomId("ap_code", 10),
      applicationId,
      environment,
      label: metadata.label,
      notes: metadata.notes,
      prefix: options.prefix,
      suffix: options.suffix,
      hint: codeHint(normalized),
      source: options.source,
      caseSensitive: options.caseSensitive,
      status: "active",
      createdAt: options.now,
      updatedAt: options.now,
      createdBy: options.actor,
      activationAt: metadata.activationAt,
      expiresAt: metadata.expiresAt,
      maxRedemptions: metadata.maxRedemptions,
      redemptionCount: 0,
      redeemedBy: [],
      deviceBindingRequired: metadata.deviceBindingRequired,
      authorizationDurationSeconds: metadata.authorizationDurationSeconds,
      revokedAt: null,
      revokedBy: null,
      disabledAt: null,
      digest,
      idempotency: {},
      profileIds: metadata.profileIds,
      capabilityGrants: metadata.capabilityGrants,
      capabilityDenies: metadata.capabilityDenies,
      groupIds: metadata.groupIds,
      templateId: metadata.templateId,
      campaignId: metadata.campaignId,
      scope: metadata.scope,
      dependencies: metadata.dependencies,
      upgradePolicy: metadata.upgradePolicy,
      rotation: null,
    };
  }

  /** Creates one custom code. Rejects duplicates within the application and environment scope. */
  async createCustom(
    applicationId: string,
    environment: APEnvironment,
    input: unknown,
    actor: string
  ): Promise<{ record: CodeRecord; plaintext: string }> {
    const data = requireRecord(input, "Custom code");
    const rawCode = optionalString(data.code, "code", 256);
    if (!rawCode) throw new ValidationError("code is required.");
    const caseSensitive = data.caseSensitive === true;
    const codeErrors = validateCustomCode(rawCode, { caseSensitive });
    if (codeErrors.length > 0) throw new ValidationError(codeErrors.join(" "));
    const metadata = parseCodeCreateOptions(data);
    const normalized = normalizeCode(rawCode, caseSensitive);
    const lookupHash = codeLookupHash(this.codeHashSecret, applicationId, environment, normalized);
    const path = this.recordPath(applicationId, environment, lookupHash);
    const now = new Date().toISOString();
    try {
      const created = await this.storage.createJson<CodeRecord>(
        path,
        this.buildRecord(applicationId, environment, normalized, metadata, {
          source: "custom",
          caseSensitive,
          prefix: "",
          suffix: "",
          actor,
          now,
        })
      );
      return { record: created.value, plaintext: normalized };
    } catch (error) {
      if (error instanceof AlreadyExistsError) {
        throw new ConflictError("A code with this value already exists in this application and environment.", "duplicate_code");
      }
      throw error;
    }
  }

  /** Generates cryptographically random codes with the configured format. */
  async createGenerated(
    applicationId: string,
    environment: APEnvironment,
    optionsInput: unknown,
    metadata: CodeCreateMetadata,
    countInput: unknown,
    actor: string
  ): Promise<{ records: CodeRecord[]; plaintexts: string[] }> {
    const options = requireRecord(optionsInput, "Generator options") as unknown as GeneratorOptions;
    const count = optionalPositiveInteger(countInput ?? 1, "count", 1, 200) ?? 1;
    const normalizedOptions: GeneratorOptions = {
      prefix: typeof options.prefix === "string" ? options.prefix : "",
      suffix: typeof options.suffix === "string" ? options.suffix : "",
      randomLength: typeof options.randomLength === "number" ? options.randomLength : Number.parseInt(String(options.randomLength ?? "0"), 10),
      uppercase: options.uppercase === true,
      lowercase: options.lowercase === true,
      numbers: options.numbers === true,
      symbols: options.symbols === true,
      customAlphabet: typeof options.customAlphabet === "string" ? options.customAlphabet : "",
      separator: typeof options.separator === "string" ? options.separator : "",
      groupSize: typeof options.groupSize === "number" ? options.groupSize : Number.parseInt(String(options.groupSize ?? "0"), 10),
      caseSensitive: options.caseSensitive === true,
      excludeAmbiguous: options.excludeAmbiguous === true,
    };
    const validation = validateGeneratorOptions(normalizedOptions);
    if (validation.errors.length > 0) throw new ValidationError(validation.errors.join(" "));
    if (!Number.isInteger(normalizedOptions.groupSize)) throw new ValidationError("groupSize must be an integer.");

    const alphabet = buildAlphabet(normalizedOptions);
    const records: CodeRecord[] = [];
    const plaintexts: string[] = [];
    const now = new Date().toISOString();

    for (let index = 0; index < count; index += 1) {
      let created = false;
      for (let attempt = 0; attempt < 6 && !created; attempt += 1) {
        let randomPart = "";
        for (let position = 0; position < normalizedOptions.randomLength; position += 1) {
          randomPart += alphabet[crypto.randomInt(0, alphabet.length)];
        }
        const code = formatCode(randomPart, normalizedOptions);
        if (code.length > 256) throw new ValidationError("Generated code exceeds the maximum length of 256 characters.");
        const normalized = normalizeCode(code, normalizedOptions.caseSensitive);
        const lookupHash = codeLookupHash(this.codeHashSecret, applicationId, environment, normalized);
        const path = this.recordPath(applicationId, environment, lookupHash);
        const record = this.buildRecord(applicationId, environment, code, metadata, {
          source: "generated",
          caseSensitive: normalizedOptions.caseSensitive,
          prefix: normalizedOptions.prefix,
          suffix: normalizedOptions.suffix,
          actor,
          now,
        });
        try {
          await this.storage.createJson(path, record);
          records.push(record);
          plaintexts.push(normalized);
          created = true;
        } catch (error) {
          if (error instanceof AlreadyExistsError) continue;
          throw error;
        }
      }
      if (!created) {
        throw new ConflictError("Could not generate a unique code; increase the random character count.");
      }
    }
    return { records, plaintexts };
  }

  async list(applicationId: string, environment: APEnvironment): Promise<CodeRecord[]> {
    const records = await this.storage.listJson<CodeRecord>(this.codesPrefix(applicationId, environment));
    return records.map((record) => record.value).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async findById(applicationId: string, environment: APEnvironment, codeId: string): Promise<StoredRecord<CodeRecord>> {
    const records = await this.storage.listJson<CodeRecord>(this.codesPrefix(applicationId, environment));
    const found = records.find((record) => record.value.id === codeId);
    if (!found) throw new NotFoundError("The access code was not found.");
    return found;
  }

  /**
   * Finds a code record by its plaintext value using a keyed lookup hash, then verifies
   * the salted scrypt digest in constant time.
   */
  async findByCode(applicationId: string, environment: APEnvironment, rawCode: string): Promise<StoredRecord<CodeRecord> | null> {
    const exact = rawCode.trim();
    const upper = exact.toUpperCase();
    const candidates = exact === upper ? [exact] : [upper, exact];
    for (const candidate of candidates) {
      const lookupHash = codeLookupHash(this.codeHashSecret, applicationId, environment, candidate);
      const stored = await this.storage.readJson<CodeRecord>(this.recordPath(applicationId, environment, lookupHash));
      if (!stored) continue;
      const normalized = normalizeCode(exact, stored.value.caseSensitive);
      if (stored.value.digest && stored.value.digest.algorithm === "scrypt") {
        if (verifyAccessCode(normalized, stored.value.digest)) return stored;
      }
    }
    return null;
  }

  async update(
    applicationId: string,
    environment: APEnvironment,
    codeId: string,
    patch: unknown,
    _actor: string
  ): Promise<CodeRecord> {
    const data = requireRecord(patch, "Code update");
    const found = await this.findById(applicationId, environment, codeId);
    const relativePath = this.storage.relative(found.pathname);

    const metadata: Partial<CodeRecord> = {};
    if (data.label !== undefined) metadata.label = optionalString(data.label, "label", 100) ?? "";
    if (data.notes !== undefined) metadata.notes = optionalString(data.notes, "notes", 1000) ?? "";
    if (data.activationAt !== undefined) metadata.activationAt = optionalIsoDate(data.activationAt, "activationAt");
    if (data.expiresAt !== undefined) metadata.expiresAt = optionalIsoDate(data.expiresAt, "expiresAt");
    if (data.maxRedemptions !== undefined) {
      metadata.maxRedemptions = optionalPositiveInteger(data.maxRedemptions, "maxRedemptions", 1, 1_000_000);
    }
    if (data.deviceBindingRequired !== undefined) {
      metadata.deviceBindingRequired = optionalBoolean(data.deviceBindingRequired, "deviceBindingRequired");
    }
    if (data.authorizationDurationSeconds !== undefined) {
      metadata.authorizationDurationSeconds = optionalPositiveInteger(data.authorizationDurationSeconds, "authorizationDurationSeconds", 60, 315_360_000);
    }
    let disableAction: boolean | null = null;
    if (data.disabled !== undefined) {
      if (typeof data.disabled !== "boolean") throw new ValidationError("disabled must be a boolean.");
      disableAction = data.disabled;
    }

    const result = await this.storage.updateJson<CodeRecord>(relativePath, (current, now) => {
      if (!current) throw new NotFoundError("The access code was not found.");
      if (current.status === "revoked") {
        throw new ConflictError("Revoked access codes cannot be modified.", "code_revoked");
      }
      const next: CodeRecord = { ...current, ...metadata, updatedAt: now };
      if (metadata.maxRedemptions !== undefined && metadata.maxRedemptions !== null && metadata.maxRedemptions < current.redemptionCount) {
        throw new ValidationError("maxRedemptions cannot be lower than the current redemption count.");
      }
      if (next.activationAt && next.expiresAt && new Date(next.expiresAt).getTime() <= new Date(next.activationAt).getTime()) {
        throw new ValidationError("expiresAt must be after activationAt.");
      }
      if (disableAction === true) {
        next.status = "disabled";
        next.disabledAt = now;
      } else if (disableAction === false) {
        if (next.expiresAt && new Date(next.expiresAt).getTime() <= new Date(now).getTime()) {
          throw new ConflictError("Expired access codes cannot be reactivated.", "code_expired");
        }
        next.status = "active";
        next.disabledAt = null;
      }
      return next;
    });
    if (!result) throw new StorageFailureError("Code update did not complete.");
    return result.value;
  }

  /** Permanently revokes a code. Revocation prevents all future redemptions. */
  async revoke(
    applicationId: string,
    environment: APEnvironment,
    codeId: string,
    actor: string,
    invalidateSessions = false
  ): Promise<{ record: CodeRecord; alreadyRevoked: boolean }> {
    const found = await this.findById(applicationId, environment, codeId);
    const relativePath = this.storage.relative(found.pathname);
    let alreadyRevoked = false;
    const result = await this.storage.updateJson<CodeRecord>(relativePath, (current, now) => {
      if (!current) throw new NotFoundError("The access code was not found.");
      if (current.status === "revoked") {
        alreadyRevoked = true;
        return current;
      }
      return {
        ...current,
        status: "revoked",
        revokedAt: now,
        revokedBy: actor,
        revocationInvalidatesSessions: invalidateSessions,
        updatedAt: now,
      };
    });
    if (!result) throw new StorageFailureError("Code revocation did not complete.");
    return { record: result.value, alreadyRevoked };
  }

  /**
   * Atomically claims one redemption of a code, including idempotency lookup.
   * Returns one of: idempotent (existing session to re-sign), claimed, or rejected.
   */
  async claimRedemption(
    applicationId: string,
    environment: APEnvironment,
    stored: StoredRecord<CodeRecord>,
    input: {
      installationId: string;
      policyDeviceBindingRequired: boolean;
      policyRevision: number;
      allowExistingInstallation: boolean;
      idempotencyKey: string;
      nowMs: number;
      newSession: { sessionId: string; authorizationId: string };
    }
  ): Promise<
    | { outcome: "claimed"; record: CodeRecord }
    | { outcome: "idempotent"; record: CodeRecord; sessionId: string; authorizationId: string }
    | { outcome: "rejected"; reason: string }
  > {
    const relativePath = this.storage.relative(stored.pathname);
    const nowMs = input.nowMs;
    const decision: { result?: { outcome: "claimed" | "idempotent" | "rejected"; record?: CodeRecord; sessionId?: string; authorizationId?: string; reason?: string } } = {};

    await this.storage.updateJson<CodeRecord>(relativePath, (current, now) => {
      if (!current) {
        decision.result = { outcome: "rejected", reason: "invalid_code" };
        return null;
      }
      if (current.status === "revoked") {
        decision.result = { outcome: "rejected", reason: "code_revoked" };
        return null;
      }
      if (current.status === "disabled") {
        decision.result = { outcome: "rejected", reason: "code_disabled" };
        return null;
      }
      if (current.activationAt && new Date(current.activationAt).getTime() > nowMs) {
        decision.result = { outcome: "rejected", reason: "code_not_yet_active" };
        return null;
      }
      if (current.expiresAt && new Date(current.expiresAt).getTime() <= nowMs) {
        decision.result = { outcome: "rejected", reason: "code_expired" };
        return null;
      }
      const existingIdempotent = current.idempotency?.[input.idempotencyKey];
      if (existingIdempotent) {
        decision.result = {
          outcome: "idempotent",
          record: current,
          sessionId: existingIdempotent.sessionId,
          authorizationId: existingIdempotent.authorizationId,
        };
        return null;
      }
      const alreadyRedeemedByInstallation = current.redeemedBy.includes(input.installationId);
      if (current.maxRedemptions !== null && current.redemptionCount >= current.maxRedemptions && !(input.allowExistingInstallation && alreadyRedeemedByInstallation)) {
        decision.result = { outcome: "rejected", reason: "code_limit_reached" };
        return null;
      }
      const nextRedemptionCount = current.redemptionCount + 1;
      const idempotencyEntries = Object.entries(current.idempotency ?? {});
      idempotencyEntries.push([
        input.idempotencyKey,
        { sessionId: input.newSession.sessionId, authorizationId: input.newSession.authorizationId, createdAt: now },
      ]);
      // Bound idempotency history per code to keep object sizes small.
      const idempotency = Object.fromEntries(idempotencyEntries.slice(-20));
      const next: CodeRecord = {
        ...current,
        redemptionCount: nextRedemptionCount,
        redeemedBy: alreadyRedeemedByInstallation ? current.redeemedBy : [...current.redeemedBy, input.installationId],
        idempotency,
        updatedAt: now,
      };
      decision.result = { outcome: "claimed", record: next };
      return next;
    });

    const result = decision.result;
    if (!result) throw new ConflictError("Code redemption could not be recorded; try again.");
    if (result.outcome === "rejected") return { outcome: "rejected", reason: result.reason ?? "invalid_code" };
    if (result.outcome === "idempotent") {
      return {
        outcome: "idempotent",
        record: result.record!,
        sessionId: result.sessionId!,
        authorizationId: result.authorizationId!,
      };
    }
    return { outcome: "claimed", record: result.record! };
  }
}

// MARK: - Devices

export function toDeviceView(record: DeviceRecord): DeviceView {
  return { ...record };
}

export class DeviceRepository {
  constructor(private readonly storage: BlobStorageManager) {}

  private path(applicationId: string, environment: APEnvironment, installationId: string): string {
    return `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${assertSafeSegment(environment, "environment")}/devices/${assertInstallationId(installationId)}.json`;
  }

  async upsert(
    applicationId: string,
    environment: APEnvironment,
    input: { installationId: string; platform: string; osVersion: string; appVersion: string; buildNumber: string }
  ): Promise<DeviceRecord> {
    const path = this.path(applicationId, environment, input.installationId);
    const result = await this.storage.updateJson<DeviceRecord>(path, (current, now) => {
      if (current) {
        return {
          ...current,
          platform: input.platform,
          osVersion: input.osVersion,
          appVersion: input.appVersion,
          buildNumber: input.buildNumber,
          lastSeenAt: now,
        };
      }
      return {
        schemaVersion: 1,
        id: input.installationId,
        applicationId,
        environment,
        installationId: input.installationId,
        platform: input.platform,
        osVersion: input.osVersion,
        appVersion: input.appVersion,
        buildNumber: input.buildNumber,
        registeredAt: now,
        lastSeenAt: now,
        authorized: false,
        authorizedAt: null,
        revoked: false,
        revokedAt: null,
        codeId: null,
      };
    });
    if (!result) throw new StorageFailureError("Device registration did not complete.");
    return result.value;
  }

  async get(applicationId: string, environment: APEnvironment, installationId: string): Promise<DeviceRecord | null> {
    const record = await this.storage.readJson<DeviceRecord>(this.path(applicationId, environment, installationId));
    return record?.value ?? null;
  }

  async list(applicationId: string, environment: APEnvironment): Promise<DeviceRecord[]> {
    const records = await this.storage.listJson<DeviceRecord>(
      `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${assertSafeSegment(environment, "environment")}/devices/`
    );
    return records.map((record) => record.value).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  }

  async markAuthorized(
    applicationId: string,
    environment: APEnvironment,
    installationId: string,
    codeId: string | null
  ): Promise<DeviceRecord> {
    const path = this.path(applicationId, environment, installationId);
    const result = await this.storage.updateJson<DeviceRecord>(path, (current, now) => {
      if (!current) {
        return {
          schemaVersion: 1,
          id: installationId,
          applicationId,
          environment,
          installationId,
          platform: "unknown",
          osVersion: "unknown",
          appVersion: "unknown",
          buildNumber: "unknown",
          registeredAt: now,
          lastSeenAt: now,
          authorized: true,
          authorizedAt: now,
          revoked: false,
          revokedAt: null,
          codeId,
          publicKey: null,
          keyRegisteredAt: null,
          trustState: "unverified",
        };
      }
      return {
        ...current,
        authorized: true,
        authorizedAt: current.authorizedAt ?? now,
        codeId: codeId ?? current.codeId,
        lastSeenAt: now,
      };
    });
    if (!result) throw new StorageFailureError("Device authorization update did not complete.");
    return result.value;
  }

  async markSeen(applicationId: string, environment: APEnvironment, installationId: string, facts?: { platform?: string; osVersion?: string; appVersion?: string; buildNumber?: string }): Promise<void> {
    const path = this.path(applicationId, environment, installationId);
    await this.storage.updateJson<DeviceRecord>(path, (current, now) => {
      if (!current) return null;
      return {
        ...current,
        platform: facts?.platform ?? current.platform,
        osVersion: facts?.osVersion ?? current.osVersion,
        appVersion: facts?.appVersion ?? current.appVersion,
        buildNumber: facts?.buildNumber ?? current.buildNumber,
        lastSeenAt: now,
      };
    });
  }

  /** Stores the installation's proof-of-possession public key (uncompressed P-256, 65 bytes, base64). */
  async registerPublicKey(applicationId: string, environment: APEnvironment, installationId: string, publicKeyBase64: string): Promise<DeviceRecord> {
    const path = this.path(applicationId, environment, installationId);
    const result = await this.storage.updateJson<DeviceRecord>(path, (current, now) => {
      if (!current) {
        return {
          schemaVersion: 1,
          id: installationId,
          applicationId,
          environment,
          installationId,
          platform: "unknown",
          osVersion: "unknown",
          appVersion: "unknown",
          buildNumber: "unknown",
          registeredAt: now,
          lastSeenAt: now,
          authorized: false,
          authorizedAt: null,
          revoked: false,
          revokedAt: null,
          codeId: null,
          publicKey: publicKeyBase64,
          keyRegisteredAt: now,
          trustState: "unverified",
        };
      }
      return {
        ...current,
        publicKey: publicKeyBase64,
        keyRegisteredAt: current.keyRegisteredAt ?? now,
        lastSeenAt: now,
      };
    });
    if (!result) throw new StorageFailureError("Device key registration did not complete.");
    return result.value;
  }

  async setTrustState(applicationId: string, environment: APEnvironment, installationId: string, trustState: "unverified" | "pos_verified" | "invalid"): Promise<void> {
    const path = this.path(applicationId, environment, installationId);
    await this.storage.updateJson<DeviceRecord>(path, (current, now) => {
      if (!current) return null;
      return { ...current, trustState, lastSeenAt: now };
    });
  }

  async revoke(applicationId: string, environment: APEnvironment, installationId: string): Promise<DeviceRecord> {
    const path = this.path(applicationId, environment, installationId);
    const result = await this.storage.updateJson<DeviceRecord>(path, (current, now) => {
      if (!current) throw new NotFoundError("The installation was not found.");
      if (current.revoked) return current;
      return { ...current, revoked: true, revokedAt: now };
    });
    if (!result) throw new StorageFailureError("Device revocation did not complete.");
    return result.value;
  }
}

function assertInstallationId(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(value)) {
    throw new ValidationError("installationId is not valid.");
  }
  return value;
}

// MARK: - Sessions

export function sessionEffectiveStatus(record: SessionRecord, now: Date = new Date()): SessionView["effectiveStatus"] {
  if (record.revoked) return "revoked";
  if (new Date(record.expiresAt).getTime() <= now.getTime()) return "expired";
  return "active";
}

export function toSessionView(record: SessionRecord, now: Date = new Date()): SessionView {
  return {
    id: record.id,
    applicationId: record.applicationId,
    environment: record.environment,
    authorizationId: record.authorizationId,
    codeId: record.codeId,
    installationId: record.installationId,
    deviceBound: record.deviceBound,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
    lastVerifiedAt: record.lastVerifiedAt,
    revoked: record.revoked,
    revokedAt: record.revokedAt,
    revocationReason: record.revocationReason,
    policyRevision: record.policyRevision,
    authorizationGeneration: record.authorizationGeneration,
    appVersion: record.appVersion,
    buildNumber: record.buildNumber,
    accountId: record.accountId,
    effectiveStatus: sessionEffectiveStatus(record, now),
  };
}

export class SessionRepository {
  constructor(private readonly storage: BlobStorageManager) {}

  private sessionsPrefix(applicationId: string, environment: APEnvironment): string {
    return `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${assertSafeSegment(environment, "environment")}/sessions/`;
  }

  private path(applicationId: string, environment: APEnvironment, sessionId: string): string {
    return `${this.sessionsPrefix(applicationId, environment)}${assertSafeSegment(sessionId, "session identifier")}.json`;
  }

  async create(record: SessionRecord): Promise<SessionRecord> {
    const path = this.path(record.applicationId, record.environment, record.id);
    try {
      const created = await this.storage.createJson(path, record);
      return created.value;
    } catch (error) {
      if (error instanceof AlreadyExistsError) {
        throw new ConflictError("A session with this identifier already exists.");
      }
      throw error;
    }
  }

  async get(applicationId: string, environment: APEnvironment, sessionId: string): Promise<SessionRecord | null> {
    const record = await this.storage.readJson<SessionRecord>(this.path(applicationId, environment, sessionId));
    return record?.value ?? null;
  }

  async list(applicationId: string, environment: APEnvironment): Promise<SessionRecord[]> {
    const records = await this.storage.listJson<SessionRecord>(this.sessionsPrefix(applicationId, environment));
    return records.map((record) => record.value).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  }

  async update(
    applicationId: string,
    environment: APEnvironment,
    sessionId: string,
    mutate: (current: SessionRecord, now: string) => SessionRecord,
    options: { allowMissing?: boolean } = {}
  ): Promise<SessionRecord> {
    const path = this.path(applicationId, environment, sessionId);
    const result = await this.storage.updateJson<SessionRecord>(path, (current, now) => {
      if (!current) {
        if (options.allowMissing) return null;
        throw new NotFoundError("The session was not found.");
      }
      return mutate(current, now);
    });
    if (!result) throw new NotFoundError("The session was not found.");
    return result.value;
  }

  async revoke(applicationId: string, environment: APEnvironment, sessionId: string, reason: string): Promise<SessionRecord> {
    return this.update(applicationId, environment, sessionId, (current, now) => {
      if (current.revoked) return current;
      return { ...current, revoked: true, revokedAt: now, revocationReason: reason };
    });
  }

  async revokeByCode(applicationId: string, environment: APEnvironment, codeId: string, reason: string): Promise<number> {
    const sessions = await this.list(applicationId, environment);
    let count = 0;
    for (const session of sessions) {
      if (session.codeId !== codeId || session.revoked) continue;
      await this.revoke(applicationId, environment, session.id, reason);
      count += 1;
    }
    return count;
  }

  async revokeByDevice(applicationId: string, environment: APEnvironment, installationId: string, reason: string): Promise<number> {
    const sessions = await this.list(applicationId, environment);
    let count = 0;
    for (const session of sessions) {
      if (session.installationId !== installationId || session.revoked) continue;
      await this.revoke(applicationId, environment, session.id, reason);
      count += 1;
    }
    return count;
  }

  async revokeAllActive(applicationId: string, environment: APEnvironment, reason: string): Promise<number> {
    const sessions = await this.list(applicationId, environment);
    let count = 0;
    for (const session of sessions) {
      if (session.revoked) continue;
      if (new Date(session.expiresAt).getTime() <= Date.now()) continue;
      await this.revoke(applicationId, environment, session.id, reason);
      count += 1;
    }
    return count;
  }
}

// MARK: - Audit

export class AuditRepository {
  constructor(private readonly storage: BlobStorageManager) {}

  async record(input: {
    actor: string;
    action: string;
    applicationId?: string | null;
    environment?: string | null;
    targetType?: string | null;
    targetId?: string | null;
    details?: Record<string, string | number | boolean>;
  }): Promise<AuditRecord> {
    const now = new Date();
    const id = randomId("ap_evt", 8);
    const record: AuditRecord = {
      schemaVersion: 1,
      id,
      timestamp: now.toISOString(),
      actor: input.actor,
      action: input.action,
      applicationId: input.applicationId ?? null,
      environment: input.environment ?? null,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      details: input.details ?? {},
    };
    const file = `audit/${now.getTime()}-${id}.json`;
    await this.storage.createJson(file, record);
    if (input.applicationId && input.environment && isEnvironment(input.environment)) {
      try {
        await this.storage.createJson(
          `applications/${assertSafeSegment(input.applicationId, "application identifier")}/environments/${input.environment}/activity/${now.getTime()}-${id}.json`,
          record
        );
      } catch {
        // The global audit record is authoritative; the per-environment copy is best effort.
      }
    }
    return record;
  }

  /** Best-effort audit recording that never breaks the caller's primary operation. */
  async safeRecord(input: Parameters<AuditRepository["record"]>[0]): Promise<void> {
    try {
      await this.record(input);
    } catch (error) {
      console.error("audit_write_failed", error instanceof Error ? error.name : "error");
    }
  }

  async list(options: { applicationId?: string | null; environment?: string | null; limit?: number; cursor?: string | null } = {}): Promise<Paged<AuditView>> {
    const records = await this.storage.listJson<AuditRecord>("audit/");
    let views: AuditView[] = records.map((record) => ({ ...record.value }));
    if (options.applicationId) views = views.filter((item) => item.applicationId === options.applicationId);
    if (options.environment) views = views.filter((item) => item.environment === options.environment);
    views.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id));
    const limit = options.limit ?? 50;
    return paginate(views, options.cursor ?? null, limit);
  }
}

// MARK: - Admin sessions and rate limits

export class AdminSessionRepository {
  constructor(private readonly storage: BlobStorageManager) {}

  private path(sessionId: string): string {
    return `system/admin-sessions/${sha256Hex(sessionId)}.json`;
  }

  async create(record: AdminSessionRecord): Promise<AdminSessionRecord> {
    await this.storage.createJson(this.path(record.id), record);
    return record;
  }

  async get(sessionId: string): Promise<AdminSessionRecord | null> {
    const record = await this.storage.readJson<AdminSessionRecord>(this.path(sessionId));
    return record?.value ?? null;
  }

  async delete(sessionId: string): Promise<void> {
    await this.storage.delete(this.path(sessionId));
  }

  /** Lists stored sessions for the administrative session view. Session IDs are never returned; only their SHA-256 keys. */
  async list(): Promise<{ key: string; record: AdminSessionRecord }[]> {
    const records = await this.storage.listJson<AdminSessionRecord>("system/admin-sessions/");
    return records.map((entry) => ({ key: entry.pathname.split("/").pop()!.replace(/\.json$/, ""), record: entry.value }));
  }

  async deleteByKey(key: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid session key.");
    await this.storage.delete(`system/admin-sessions/${key}.json`);
  }
}

export class RateLimitRepository {
  constructor(private readonly storage: BlobStorageManager) {}

  /** Atomically consumes one unit from a fixed-window counter. */
  async consume(key: string, limit: number, windowSeconds: number): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const path = `system/rate-limits/${sha256Hex(key)}.json`;
    const result = await this.storage.updateJson<RateLimitRecord>(path, (current) => {
      const nowMs = Date.now();
      if (!current || current.resetAt <= nowMs) {
        return { schemaVersion: 1, count: 1, resetAt: nowMs + windowSeconds * 1000 };
      }
      // Count keeps increasing past the limit so a rejected request cannot look allowed after a race.
      return { schemaVersion: 1, count: current.count + 1, resetAt: current.resetAt };
    });
    if (!result) throw new StorageFailureError("Rate limit update did not complete.");
    const record = result.value;
    const allowed = record.count <= limit;
    return {
      allowed,
      remaining: Math.max(0, limit - record.count),
      retryAfterSeconds: Math.max(1, Math.ceil((record.resetAt - Date.now()) / 1000)),
    };
  }

  async peek(key: string): Promise<{ count: number; resetAt: number } | null> {
    const record = await this.storage.readJson<RateLimitRecord>(`system/rate-limits/${sha256Hex(key)}.json`);
    if (!record) return null;
    if (record.value.resetAt <= Date.now()) return null;
    return { count: record.value.count, resetAt: record.value.resetAt };
  }

  async reset(key: string): Promise<void> {
    await this.storage.delete(`system/rate-limits/${sha256Hex(key)}.json`);
  }
}

export function generateAdminSessionId(): string {
  return randomToken(32);
}

export function generateCsrfToken(): string {
  return randomToken(24);
}

export function csrfEqual(a: string, b: string): boolean {
  return constantTimeEqual(a, b);
}
