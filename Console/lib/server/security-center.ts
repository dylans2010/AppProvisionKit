import { randomId, sha256Hex } from "./crypto";
import { paginate, type BlobStorageManager } from "./storage";
import type { SecurityEventRecord, SecurityPolicyRecord } from "./advanced-models";

export const SECURITY_EVENT_TYPES = [
  "invalid_code_attempt",
  "invalid_signature",
  "expired_authorization_attempt",
  "revoked_authorization_attempt",
  "invalid_application_scope",
  "invalid_environment_scope",
  "replay_detected",
  "device_verification_failed",
  "admin_authentication_failure",
  "unauthorized_api_request",
  "signing_key_activity",
  "storage_failure",
  "code_rotation",
  "rate_limit_exceeded",
] as const;

export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

export const SECURITY_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type SecuritySeverity = (typeof SECURITY_SEVERITIES)[number];

export const DEFAULT_SECURITY_POLICY: Omit<SecurityPolicyRecord, "schemaVersion" | "updatedAt" | "updatedBy"> = {
  maxInvalidCodeAttemptsPer10Minutes: 10,
  invalidSignatureAlertThreshold: 5,
  replayAlertThreshold: 3,
  failedDeviceVerificationThreshold: 5,
  unauthorizedApiAlertThreshold: 10,
  requireAdminMFA: false,
  sensitiveOperationConfirmation: true,
};

const RETENTION_PER_ENVIRONMENT = 500;
const RETENTION_GLOBAL = 2000;

export interface SecurityEventInput {
  type: SecurityEventType | string;
  severity: SecuritySeverity;
  applicationId?: string | null;
  environment?: string | null;
  installationId?: string | null;
  actor?: string | null;
  message: string;
  metadata?: Record<string, string | number | boolean>;
  ip?: string | null;
}

/**
 * Centralized, persisted security event log. Events are written to the
 * application/environment namespace and to the global namespace. Messages are
 * bounded and must never contain raw codes, tokens or secrets.
 */
export class SecurityCenter {
  constructor(private readonly storage: BlobStorageManager, private readonly now: () => Date = () => new Date()) {}

  /** Optional hook set by the service graph so high-severity events can be emitted to webhooks. */
  onRecord: ((event: SecurityEventRecord) => void) | null = null;

  /** Removes long token-like strings and code-like values from free-form messages. */
  static sanitizeMessage(message: string): string {
    return message
      .replace(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-token]")
      .replace(/(code|token|secret|password|signature)\s*[:=]\s*\S+/gi, "$1=[redacted]")
      .slice(0, 500);
  }

  async record(input: SecurityEventInput): Promise<SecurityEventRecord | null> {
    try {
      const now = this.now();
      const record: SecurityEventRecord = {
        schemaVersion: 1,
        id: randomId("ap_sec", 8),
        timestamp: now.toISOString(),
        type: input.type,
        severity: input.severity,
        applicationId: input.applicationId ?? null,
        environment: input.environment ?? null,
        installationId: input.installationId ?? null,
        actor: input.actor ? input.actor.slice(0, 160) : null,
        message: SecurityCenter.sanitizeMessage(input.message),
        metadata: this.sanitizeMetadata(input.metadata ?? {}),
        ipHash: input.ip ? sha256Hex(input.ip).slice(0, 16) : null,
      };
      await this.storage.createJson(`security/events/${now.getTime()}-${record.id}.json`, record);
      if (record.applicationId && record.environment && /^[A-Za-z0-9_.-]+$/.test(record.applicationId) && /^[a-z]+$/.test(record.environment)) {
        await this.storage
          .createJson(`applications/${record.applicationId}/environments/${record.environment}/security/events/${now.getTime()}-${record.id}.json`, record)
          .catch(() => undefined);
      }
      try {
        this.onRecord?.(record);
      } catch {
        // Listener failures must not break security logging.
      }
      return record;
    } catch (error) {
      // Never break the primary operation because security logging failed.
      console.error("security_event_write_failed", error instanceof Error ? error.name : "error");
      return null;
    }
  }

  private sanitizeMetadata(metadata: Record<string, string | number | boolean>): Record<string, string | number | boolean> {
    const result: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(metadata).slice(0, 20)) {
      if (/(token|secret|password|code|signature|authorization)/i.test(key) && typeof value === "string") {
        result[key] = "[redacted]";
      } else if (typeof value === "string") {
        result[key.slice(0, 64)] = SecurityCenter.sanitizeMessage(value).slice(0, 200);
      } else {
        result[key.slice(0, 64)] = value;
      }
    }
    return result;
  }

  async list(options: {
    applicationId?: string | null;
    environment?: string | null;
    severity?: string | null;
    type?: string | null;
    installationId?: string | null;
    search?: string | null;
    limit?: number;
    cursor?: string | null;
  } = {}): Promise<{ items: SecurityEventRecord[]; nextCursor: string | null }> {
    let items: SecurityEventRecord[];
    if (options.applicationId && options.environment) {
      const records = await this.storage.listJson<SecurityEventRecord>(
        `applications/${options.applicationId}/environments/${options.environment}/security/events/`
      );
      items = records.map((record) => record.value);
    } else {
      const records = await this.storage.listJson<SecurityEventRecord>("security/events/");
      items = records.map((record) => record.value);
    }
    if (options.applicationId) items = items.filter((item) => item.applicationId === options.applicationId);
    if (options.environment) items = items.filter((item) => item.environment === options.environment);
    if (options.severity && options.severity !== "all") items = items.filter((item) => item.severity === options.severity);
    if (options.type && options.type !== "all") items = items.filter((item) => item.type === options.type);
    if (options.installationId) items = items.filter((item) => item.installationId === options.installationId);
    if (options.search) {
      const needle = options.search.toLowerCase();
      items = items.filter((item) => `${item.type} ${item.message} ${item.actor ?? ""}`.toLowerCase().includes(needle));
    }
    items.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id));
    return paginate(items, options.cursor ?? null, options.limit ?? 50);
  }

  /** Best-effort retention trim for global security events. */
  async prune(): Promise<number> {
    const records = await this.storage.listJson<SecurityEventRecord>("security/events/");
    if (records.length <= RETENTION_GLOBAL) return 0;
    const sorted = [...records].sort((a, b) => a.value.timestamp.localeCompare(b.value.timestamp));
    const remove = sorted.slice(0, sorted.length - RETENTION_GLOBAL);
    let removed = 0;
    for (const record of remove) {
      try {
        await this.storage.delete(this.storage.relative(record.pathname));
        removed += 1;
      } catch {
        // Best effort; the next prune retries.
      }
    }
    return removed;
  }

  async policy(): Promise<SecurityPolicyRecord> {
    const stored = await this.storage.readJson<SecurityPolicyRecord>("system/security/policy.json");
    if (stored) return stored.value;
    return {
      schemaVersion: 1,
      ...DEFAULT_SECURITY_POLICY,
      updatedAt: this.now().toISOString(),
      updatedBy: "system",
    };
  }

  async updatePolicy(patch: Record<string, unknown>, actor: string): Promise<SecurityPolicyRecord> {
    const numericFields: (keyof SecurityPolicyRecord)[] = [
      "maxInvalidCodeAttemptsPer10Minutes",
      "invalidSignatureAlertThreshold",
      "replayAlertThreshold",
      "failedDeviceVerificationThreshold",
      "unauthorizedApiAlertThreshold",
    ];
    const booleanFields: (keyof SecurityPolicyRecord)[] = ["requireAdminMFA", "sensitiveOperationConfirmation"];
    const updates: Partial<SecurityPolicyRecord> = {};
    for (const field of numericFields) {
      if (patch[field] !== undefined) {
        const value = patch[field];
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 10000) {
          throw new Error(`${field} must be an integer between 1 and 10000.`);
        }
        (updates as Record<string, unknown>)[field] = value;
      }
    }
    for (const field of booleanFields) {
      if (patch[field] !== undefined) {
        if (typeof patch[field] !== "boolean") throw new Error(`${field} must be a boolean.`);
        (updates as Record<string, unknown>)[field] = patch[field];
      }
    }
    const now = this.now().toISOString();
    const result = await this.storage.updateJson<SecurityPolicyRecord>("system/security/policy.json", (current) => ({
      schemaVersion: 1,
      ...DEFAULT_SECURITY_POLICY,
      ...(current ?? {}),
      ...updates,
      updatedAt: now,
      updatedBy: actor,
    }));
    if (!result) throw new Error("Security policy update did not complete.");
    return result.value;
  }

  /**
   * Deterministic, documented risk assessment. It counts recent events of
   * specific types and maps them to a bounded score (0-100). It is not a
   * fraud detector and makes no claim to be one.
   */
  async assess(applicationId: string, environment: string, installationId?: string | null): Promise<{
    score: number;
    level: "low" | "medium" | "high";
    factors: { rule: string; count: number; weight: number; points: number }[];
    evaluatedAt: string;
    disclaimer: string;
  }> {
    const policy = await this.policy();
    const now = this.now();
    const windowStart = now.getTime() - 10 * 60 * 1000;
    const records = await this.storage.listJson<SecurityEventRecord>(
      `applications/${applicationId}/environments/${environment}/security/events/`
    );
    const recent = records
      .map((record) => record.value)
      .filter((item) => new Date(item.timestamp).getTime() >= windowStart)
      .filter((item) => (installationId ? item.installationId === installationId : true));
    const count = (type: string) => recent.filter((item) => item.type === type).length;
    const rules: { rule: string; count: number; threshold: number; weight: number }[] = [
      { rule: "invalid_code_attempt", count: count("invalid_code_attempt"), threshold: policy.maxInvalidCodeAttemptsPer10Minutes, weight: 25 },
      { rule: "invalid_signature", count: count("invalid_signature"), threshold: policy.invalidSignatureAlertThreshold, weight: 30 },
      { rule: "replay_detected", count: count("replay_detected"), threshold: policy.replayAlertThreshold, weight: 35 },
      { rule: "device_verification_failed", count: count("device_verification_failed"), threshold: policy.failedDeviceVerificationThreshold, weight: 20 },
      { rule: "unauthorized_api_request", count: count("unauthorized_api_request"), threshold: policy.unauthorizedApiAlertThreshold, weight: 15 },
    ];
    const factors = rules.map((rule) => ({
      rule: rule.rule,
      count: rule.count,
      weight: rule.weight,
      points: rule.count >= rule.threshold ? rule.weight : Math.floor((rule.count / Math.max(1, rule.threshold)) * rule.weight * 0.5),
    }));
    const score = Math.max(0, Math.min(100, factors.reduce((total, factor) => total + factor.points, 0)));
    const level = score >= 60 ? "high" : score >= 25 ? "medium" : "low";
    return {
      score,
      level,
      factors,
      evaluatedAt: now.toISOString(),
      disclaimer: "Deterministic rule-based score over persisted events in a 10-minute window. It does not guarantee fraud detection.",
    };
  }
}

export { RETENTION_PER_ENVIRONMENT };
