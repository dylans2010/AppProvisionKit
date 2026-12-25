import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { randomId, randomToken } from "./crypto";
import { paginate, type BlobStorageManager } from "./storage";
import type { EventRecord, WebhookDeliveryRecord, WebhookSubscriptionRecord } from "./advanced-models";

export const EVENT_TYPES = [
  "application.created",
  "application.updated",
  "application.archived",
  "authorization.granted",
  "authorization.denied",
  "authorization.expired",
  "authorization.revoked",
  "code.created",
  "code.redeemed",
  "code.disabled",
  "code.revoked",
  "code.expired",
  "access_request.created",
  "access_request.approved",
  "access_request.denied",
  "device.registered",
  "device.revoked",
  "session.created",
  "session.expired",
  "session.revoked",
  "policy.updated",
  "policy.activated",
  "capability.granted",
  "capability.revoked",
  "feature.created",
  "feature.updated",
  "feature.enabled",
  "feature.disabled",
  "configuration.published",
  "configuration.rolled_back",
  "rollout.started",
  "rollout.updated",
  "rollout.completed",
  "maintenance.started",
  "maintenance.ended",
  "security.alert",
  "webhook.test",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const MAX_DELIVERY_ATTEMPTS = 3;
export const RETRY_BACKOFF_SECONDS = [0, 60, 300];

const SENSITIVE_KEY = /(authorization|token|secret|password|passwd|private[_-]?key|plaintext|code$|access[_-]?code|cookie|signature)$/i;

/** Removes sensitive fields from a payload before persistence or delivery. */
export function redactPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redactPayload(item, depth + 1));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        result[key] = "[redacted]";
      } else {
        result[key] = redactPayload(entry, depth + 1);
      }
    }
    return result;
  }
  if (typeof value === "string") {
    return value
      .replace(/[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted-token]")
      .slice(0, 4000);
  }
  return value;
}

export function signWebhookPayload(secret: string, timestampSeconds: number, body: string): string {
  return crypto.createHmac("sha256", secret).update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
}

export function buildSignatureHeader(secret: string, body: string, options: { timestampSeconds?: number; previousSecret?: string | null } = {}): string {
  const timestamp = options.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const parts = [`t=${timestamp}`, `v1=${signWebhookPayload(secret, timestamp, body)}`];
  if (options.previousSecret) parts.push(`v1_old=${signWebhookPayload(options.previousSecret, timestamp, body)}`);
  return parts.join(",");
}

export function verifySignatureHeader(header: string, body: string, secrets: string[], toleranceSeconds = 300): boolean {
  const parts = new Map<string, string>();
  for (const part of header.split(",")) {
    const index = part.indexOf("=");
    if (index > 0) parts.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  const timestamp = Number.parseInt(parts.get("t") ?? "", 10);
  if (!Number.isFinite(timestamp)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > toleranceSeconds) return false;
  for (const key of ["v1", "v1_old"]) {
    const candidate = parts.get(key);
    if (!candidate) continue;
    for (const secret of secrets) {
      const expected = signWebhookPayload(secret, timestamp, body);
      if (candidate.length === expected.length && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected))) return true;
    }
  }
  return false;
}

function isBlockedIPv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return true;
  const [a, b] = parts;
  if (a === 0) return true; // unspecified
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0) return true; // protocol assignments / test nets
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast and reserved
  return false;
}

function isBlockedIPv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) return true; // link-local, unique local
  if (lower.startsWith("ff")) return true; // multicast
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIPv4(mapped[1]);
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const high = Number.parseInt(hexMapped[1], 16);
    const low = Number.parseInt(hexMapped[2], 16);
    const ipv4 = `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
    return isBlockedIPv4(ipv4);
  }
  return false;
}

export function isBlockedAddress(address: string): boolean {
  const kind = net.isIP(address);
  if (kind === 4) return isBlockedIPv4(address);
  if (kind === 6) return isBlockedIPv6(address);
  return true;
}

export interface DestinationValidation {
  ok: boolean;
  reason: string | null;
  addresses: string[];
}

/** Validates a webhook destination and resolves all of its addresses. */
export async function validateWebhookDestination(rawUrl: string, lookup: typeof dns.lookup = dns.lookup): Promise<DestinationValidation> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid_url", addresses: [] };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https_required", addresses: [] };
  if (url.username || url.password) return { ok: false, reason: "credentials_not_allowed", addresses: [] };
  if (url.port && url.port !== "443") return { ok: false, reason: "port_not_allowed", addresses: [] };
  const host = url.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, reason: "host_not_allowed", addresses: [] };
  }
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) return { ok: false, reason: "private_address_not_allowed", addresses: [host] };
    return { ok: true, reason: null, addresses: [host] };
  }
  try {
    const resolved = await lookup(host, { all: true });
    const addresses = (Array.isArray(resolved) ? resolved : [resolved]).map((entry) =>
      typeof entry === "string" ? entry : entry.address
    );
    if (addresses.length === 0) return { ok: false, reason: "dns_resolution_failed", addresses: [] };
    if (addresses.some((address) => isBlockedAddress(address))) {
      return { ok: false, reason: "private_address_not_allowed", addresses };
    }
    return { ok: true, reason: null, addresses };
  } catch {
    return { ok: false, reason: "dns_resolution_failed", addresses: [] };
  }
}

export interface DeliveryContext {
  applicationId?: string | null;
  environment?: string | null;
}

export interface EmitResult {
  eventId: string;
  deliveries: number;
}

/**
 * Persistent event log and signed webhook delivery.
 *
 * Delivery guarantees (documented, deliberately modest):
 * - at-least-once attempt semantics per delivery record, never exactly-once,
 * - the first attempt happens in the request that emitted the event,
 * - later retries are persisted with `nextAttemptAt` and require
 *   `processDueDeliveries()` to run (console "Process queue" or a deployed cron),
 * - no delivery can occur while the local server is offline.
 */
export class WebhookManager {
  constructor(private readonly storage: BlobStorageManager, private readonly now: () => Date = () => new Date()) {}

  async listSubscriptions(): Promise<WebhookSubscriptionRecord[]> {
    const records = await this.storage.listJson<WebhookSubscriptionRecord>("webhooks/subscriptions/");
    return records.map((record) => record.value).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSubscription(id: string): Promise<WebhookSubscriptionRecord | null> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
    const record = await this.storage.readJson<WebhookSubscriptionRecord>(`webhooks/subscriptions/${id}.json`);
    return record?.value ?? null;
  }

  async listDeliveries(options: { subscriptionId?: string | null; status?: string | null; limit?: number; cursor?: string | null } = {}): Promise<{
    items: WebhookDeliveryRecord[];
    nextCursor: string | null;
  }> {
    const records = await this.storage.listJson<WebhookDeliveryRecord>("webhooks/deliveries/");
    let items = records.map((record) => record.value);
    if (options.subscriptionId) items = items.filter((item) => item.subscriptionId === options.subscriptionId);
    if (options.status && options.status !== "all") items = items.filter((item) => item.status === options.status);
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return paginate(items, options.cursor ?? null, options.limit ?? 50);
  }

  async listEvents(options: { type?: string | null; limit?: number; cursor?: string | null } = {}): Promise<{ items: EventRecord[]; nextCursor: string | null }> {
    const records = await this.storage.listJson<EventRecord>("events/");
    let items = records.map((record) => record.value);
    if (options.type && options.type !== "all") items = items.filter((item) => item.type === options.type);
    items.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id));
    return paginate(items, options.cursor ?? null, options.limit ?? 50);
  }

  /** Records an event, redacts its payload, persists it and starts matching deliveries. */
  async emit(type: EventType | string, payload: Record<string, unknown>, context: DeliveryContext = {}): Promise<EmitResult> {
    const now = this.now();
    const event: EventRecord = {
      schemaVersion: 1,
      id: randomId("ap_evt", 8),
      type,
      timestamp: now.toISOString(),
      applicationId: context.applicationId ?? null,
      environment: context.environment ?? null,
      payload: redactPayload(payload) as Record<string, unknown>,
    };
    const eventId = event.id;
    try {
      await this.storage.createJson(`events/${now.getTime()}-${event.id}.json`, event);
    } catch (error) {
      console.error("event_write_failed", error instanceof Error ? error.name : "error");
    }
    let count = 0;
    try {
      const subscriptions = (await this.listSubscriptions()).filter(
        (subscription) =>
          subscription.enabled &&
          (subscription.events.includes(type) || subscription.events.includes("*")) &&
          (subscription.applicationId === null || subscription.applicationId === (context.applicationId ?? null))
      );
      for (const subscription of subscriptions) {
        const validation = await validateWebhookDestination(subscription.url);
        const delivery = await this.createDelivery(subscription, event, validation);
        count += 1;
        if (delivery.status === "pending") {
          await this.attemptDelivery(delivery, subscription);
        }
      }
      await this.pruneEvents();
    } catch (error) {
      console.error("event_dispatch_failed", error instanceof Error ? error.name : "error");
    }
    return { eventId, deliveries: count };
  }

  private async createDelivery(
    subscription: WebhookSubscriptionRecord,
    event: EventRecord,
    validation: DestinationValidation
  ): Promise<WebhookDeliveryRecord> {
    const now = this.now().toISOString();
    const delivery: WebhookDeliveryRecord = {
      schemaVersion: 1,
      id: randomId("ap_dlv", 10),
      subscriptionId: subscription.id,
      eventId: event.id,
      eventType: event.type,
      url: subscription.url,
      status: validation.ok ? "pending" : "blocked",
      attempts: 0,
      lastAttemptAt: validation.ok ? null : now,
      nextAttemptAt: null,
      responseStatus: null,
      error: validation.ok ? null : `Destination rejected: ${validation.reason ?? "unsafe_destination"}`,
      durationMs: null,
      payloadBytes: 0,
      createdAt: now,
      completedAt: validation.ok ? null : now,
    };
    await this.storage.createJson(`webhooks/deliveries/${delivery.id}.json`, delivery);
    return delivery;
  }

  private buildRequestBody(event: EventRecord, deliveryId: string): string {
    return JSON.stringify({
      id: event.id,
      type: event.type,
      deliveryId,
      createdAt: event.timestamp,
      applicationId: event.applicationId,
      environment: event.environment,
      data: event.payload,
    });
  }

  private async attemptDelivery(delivery: WebhookDeliveryRecord, subscription: WebhookSubscriptionRecord): Promise<void> {
    const now = this.now();
    const eventRecord = await this.findEvent(delivery.eventId);
    const event: EventRecord =
      eventRecord ?? {
        schemaVersion: 1,
        id: delivery.eventId,
        type: delivery.eventType,
        timestamp: delivery.createdAt,
        applicationId: null,
        environment: null,
        payload: {},
      };
    const body = this.buildRequestBody(event, delivery.id);
    const started = Date.now();
    let statusCode: number | null = null;
    let error: string | null = null;
    let delivered = false;
    try {
      const validation = await validateWebhookDestination(subscription.url);
      if (!validation.ok) {
        error = `Destination rejected: ${validation.reason ?? "unsafe_destination"}`;
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch(subscription.url, {
            method: "POST",
            redirect: "manual",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              "User-Agent": "AppProvisionKit-Webhook/1.0",
              "X-AP-Event-ID": event.id,
              "X-AP-Event-Type": event.type,
              "X-AP-Delivery-ID": delivery.id,
              "X-AP-Timestamp": String(Math.floor(now.getTime() / 1000)),
              "X-AP-Signature": buildSignatureHeader(subscription.secret, body, {
                timestampSeconds: Math.floor(now.getTime() / 1000),
                previousSecret:
                  subscription.previousSecret &&
                  subscription.previousSecretExpiresAt &&
                  new Date(subscription.previousSecretExpiresAt).getTime() > now.getTime()
                    ? subscription.previousSecret
                    : null,
              }),
            },
            body,
          });
          statusCode = response.status;
          if (response.status >= 200 && response.status < 300) {
            delivered = true;
          } else if (response.status >= 300 && response.status < 400) {
            error = "Redirects are not followed for webhook deliveries.";
          } else {
            error = `Endpoint returned HTTP ${response.status}.`;
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch (caught) {
      error = caught instanceof Error && caught.name === "AbortError" ? "Delivery timed out." : "Delivery request failed.";
    }
    const attempts = delivery.attempts + 1;
    let status: WebhookDeliveryRecord["status"];
    let nextAttemptAt: string | null = null;
    let completedAt: string | null = null;
    if (delivered) {
      status = "delivered";
      completedAt = this.now().toISOString();
    } else if (error?.startsWith("Destination rejected:")) {
      status = "blocked";
      completedAt = this.now().toISOString();
    } else if (attempts >= MAX_DELIVERY_ATTEMPTS) {
      status = "failed";
      completedAt = this.now().toISOString();
    } else {
      status = "retrying";
      const delay = RETRY_BACKOFF_SECONDS[Math.min(attempts, RETRY_BACKOFF_SECONDS.length - 1)] || 60;
      nextAttemptAt = new Date(this.now().getTime() + delay * 1000).toISOString();
    }
    const updated: WebhookDeliveryRecord = {
      ...delivery,
      status,
      attempts,
      lastAttemptAt: this.now().toISOString(),
      nextAttemptAt,
      responseStatus: statusCode,
      error,
      durationMs: Date.now() - started,
      payloadBytes: Buffer.byteLength(body, "utf8"),
      completedAt,
    };
    await this.storage.putRecordIfExists(`webhooks/deliveries/${delivery.id}.json`, updated).catch(() => undefined);
    await this.updateSubscriptionAfterAttempt(subscription, delivered);
  }

  private async findEvent(eventId: string | undefined): Promise<EventRecord | null> {
    if (!eventId) return null;
    const records = await this.storage.listJson<EventRecord>("events/");
    const match = records.find((record) => record.value.id === eventId);
    return match?.value ?? null;
  }

  private async updateSubscriptionAfterAttempt(subscription: WebhookSubscriptionRecord, success: boolean): Promise<void> {
    try {
      await this.storage.updateJson<WebhookSubscriptionRecord>(`webhooks/subscriptions/${subscription.id}.json`, (current, now) => {
        if (!current) return null;
        const failures = success ? 0 : current.consecutiveFailures + 1;
        const disabled = failures >= 10;
        return {
          ...current,
          consecutiveFailures: failures,
          enabled: disabled ? false : current.enabled,
          disabledReason: disabled ? "Disabled automatically after 10 consecutive delivery failures." : current.disabledReason,
          updatedAt: now,
        };
      });
    } catch {
      // Failure counters are advisory only.
    }
  }

  /** Processes due retries. Returns how many deliveries were attempted. */
  async processDueDeliveries(limit = 20): Promise<{ processed: number; delivered: number; failed: number }> {
    const nowMs = this.now().getTime();
    const records = await this.storage.listJson<WebhookDeliveryRecord>("webhooks/deliveries/");
    const due = records
      .map((record) => record.value)
      .filter((delivery) => delivery.status === "retrying" && delivery.nextAttemptAt && new Date(delivery.nextAttemptAt).getTime() <= nowMs)
      .sort((a, b) => (a.nextAttemptAt ?? "").localeCompare(b.nextAttemptAt ?? ""))
      .slice(0, limit);
    let delivered = 0;
    let failed = 0;
    for (const delivery of due) {
      const subscription = await this.getSubscription(delivery.subscriptionId);
      if (!subscription) {
        await this.storage
          .updateJson<WebhookDeliveryRecord>(`webhooks/deliveries/${delivery.id}.json`, (current) =>
            current ? { ...current, status: "failed", error: "Subscription no longer exists.", completedAt: this.now().toISOString() } : null
          )
          .catch(() => undefined);
        failed += 1;
        continue;
      }
      const before = delivery.attempts;
      await this.attemptDelivery({ ...delivery, attempts: before }, subscription);
      const after = await this.storage.readJson<WebhookDeliveryRecord>(`webhooks/deliveries/${delivery.id}.json`);
      if (after?.value.status === "delivered") delivered += 1;
      else if (after?.value.status === "failed") failed += 1;
    }
    return { processed: due.length, delivered, failed };
  }

  async manualRetry(deliveryId: string): Promise<WebhookDeliveryRecord> {
    if (!/^[A-Za-z0-9_-]+$/.test(deliveryId)) throw new Error("Invalid delivery identifier.");
    const record = await this.storage.readJson<WebhookDeliveryRecord>(`webhooks/deliveries/${deliveryId}.json`);
    if (!record) throw new Error("The delivery was not found.");
    const delivery = record.value;
    const subscription = await this.getSubscription(delivery.subscriptionId);
    if (!subscription) throw new Error("The subscription no longer exists.");
    const reset: WebhookDeliveryRecord = {
      ...delivery,
      status: "pending",
      attempts: 0,
      completedAt: null,
      error: null,
      nextAttemptAt: null,
    };
    await this.storage.putRecordIfExists(`webhooks/deliveries/${deliveryId}.json`, reset);
    await this.attemptDelivery(reset, subscription);
    const updated = await this.storage.readJson<WebhookDeliveryRecord>(`webhooks/deliveries/${deliveryId}.json`);
    return updated?.value ?? reset;
  }

  /** Creates a synthetic webhook.test delivery for a subscription. */
  async testDelivery(subscriptionId: string): Promise<WebhookDeliveryRecord> {
    const subscription = await this.getSubscription(subscriptionId);
    if (!subscription) throw new Error("The subscription was not found.");
    const now = this.now();
    const event: EventRecord = {
      schemaVersion: 1,
      id: randomId("ap_evt", 8),
      type: "webhook.test",
      timestamp: now.toISOString(),
      applicationId: subscription.applicationId,
      environment: null,
      payload: { message: "Test delivery from AppProvisionKit Console.", subscriptionId: subscription.id },
    };
    const validation = await validateWebhookDestination(subscription.url);
    const delivery = await this.createDelivery(subscription, event, validation);
    if (delivery.status === "pending") await this.attemptDelivery(delivery, subscription);
    const updated = await this.storage.readJson<WebhookDeliveryRecord>(`webhooks/deliveries/${delivery.id}.json`);
    return updated?.value ?? delivery;
  }

  async createSubscription(input: {
    name: string;
    url: string;
    events: string[];
    applicationId?: string | null;
    description?: string;
  }, actor: string): Promise<WebhookSubscriptionRecord> {
    const validation = await validateWebhookDestination(input.url);
    if (!validation.ok) {
      throw new Error(`Webhook destination rejected: ${validation.reason}. Use a public HTTPS endpoint; private, loopback and metadata addresses are blocked.`);
    }
    const now = this.now().toISOString();
    const id = randomId("ap_wh", 8);
    const record: WebhookSubscriptionRecord = {
      schemaVersion: 1,
      id,
      name: input.name.slice(0, 100),
      url: input.url,
      events: input.events,
      enabled: true,
      secret: `whsec_${randomToken(32)}`,
      previousSecret: null,
      previousSecretExpiresAt: null,
      applicationId: input.applicationId ?? null,
      description: (input.description ?? "").slice(0, 500),
      disabledReason: null,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
      consecutiveFailures: 0,
    };
    await this.storage.createJson(`webhooks/subscriptions/${id}.json`, record);
    return record;
  }

  /** Returns the secret exactly once at creation or rotation. The list view never includes it. */
  async rotateSecret(id: string, actor: string): Promise<{ subscription: WebhookSubscriptionRecord; secret: string }> {
    const now = this.now();
    const graceEnds = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    const secret = `whsec_${randomToken(32)}`;
    const result = await this.storage.updateJson<WebhookSubscriptionRecord>(`webhooks/subscriptions/${id}.json`, (current) => {
      if (!current) return null;
      return {
        ...current,
        previousSecret: current.secret,
        previousSecretExpiresAt: graceEnds,
        secret,
        updatedAt: now.toISOString(),
        updatedBy: actor,
      };
    });
    if (!result) throw new Error("The subscription was not found.");
    return { subscription: this.safeSubscription(result.value), secret };
  }

  safeSubscription(record: WebhookSubscriptionRecord): WebhookSubscriptionRecord {
    return {
      ...record,
      secret: "",
      previousSecret: null,
    };
  }

  /** Updates the name, URL, event list, scope or enabled state of a subscription. Re-enabling clears the failure counter. */
  async updateSubscription(id: string, patch: Record<string, unknown>, actor: string): Promise<WebhookSubscriptionRecord> {
    const existing = await this.getSubscription(id);
    if (!existing) throw new Error("The webhook subscription was not found.");
    const next: WebhookSubscriptionRecord = { ...existing, updatedAt: this.now().toISOString(), updatedBy: actor };
    if (patch.name !== undefined) {
      if (typeof patch.name !== "string" || !patch.name.trim() || patch.name.length > 100) throw new Error("name must be 1-100 characters.");
      next.name = patch.name.trim();
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== "string" || patch.description.length > 500) throw new Error("description must be at most 500 characters.");
      next.description = patch.description;
    }
    if (patch.url !== undefined) {
      if (typeof patch.url !== "string") throw new Error("url must be a string.");
      const validation = await validateWebhookDestination(patch.url);
      if (!validation.ok) throw new Error(`Webhook destination rejected: ${validation.reason}. Use a public HTTPS endpoint; private, loopback and metadata addresses are blocked.`);
      next.url = patch.url;
    }
    if (patch.events !== undefined) {
      if (!Array.isArray(patch.events) || patch.events.some((event) => typeof event !== "string")) throw new Error("events must be an array of event names.");
      const events = Array.from(new Set(patch.events as string[]));
      if (events.length === 0 || events.some((event) => !EVENT_TYPES.includes(event as EventType))) throw new Error("events must contain valid event names.");
      next.events = events;
    }
    if (patch.applicationId !== undefined) {
      if (patch.applicationId !== null && (typeof patch.applicationId !== "string" || patch.applicationId.length > 128)) throw new Error("applicationId must be a string or null.");
      next.applicationId = patch.applicationId as string | null;
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new Error("enabled must be a boolean.");
      next.enabled = patch.enabled;
      if (patch.enabled) {
        next.consecutiveFailures = 0;
        next.disabledReason = null;
      }
    }
    const result = await this.storage.put(`webhooks/subscriptions/${id}.json`, next);
    return this.safeSubscription(result.value);
  }

  async deleteSubscription(id: string, actor: string): Promise<void> {
    const existing = await this.getSubscription(id);
    if (!existing) throw new Error("The webhook subscription was not found.");
    await this.storage.delete(`webhooks/subscriptions/${id}.json`);
    void actor;
  }

  private async pruneEvents(): Promise<void> {
    const records = await this.storage.listJson<EventRecord>("events/");
    if (records.length <= 1000) return;
    const sorted = [...records].sort((a, b) => a.value.timestamp.localeCompare(b.value.timestamp));
    for (const record of sorted.slice(0, records.length - 1000)) {
      await this.storage.delete(this.storage.relative(record.pathname)).catch(() => undefined);
    }
  }
}
