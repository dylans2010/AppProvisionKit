import { STORAGE_NAMESPACE } from "../env";
import type { StorageHealthView } from "../../types/contracts";
import type { BlobDriver } from "./blob";
import {
  AlreadyExistsError,
  ConflictError,
  PreconditionFailedError,
  StorageFailureError,
} from "./errors";

export interface StoredRecord<T> {
  pathname: string;
  value: T;
  etag: string;
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Rejects path components that could escape the storage namespace. */
export function assertSafeSegment(value: string, label = "identifier"): string {
  if (!SAFE_SEGMENT.test(value) || value.includes("..")) {
    throw new ConflictError(`Invalid ${label}.`, "invalid_identifier");
  }
  return value;
}

/**
 * Persistence layer over Vercel Blob.
 *
 * Blob is object storage, not a relational database. This class provides:
 * - atomic create (put with allowOverwrite: false),
 * - optimistic concurrency control through ETag `ifMatch` conditional writes,
 * - bounded retry loops for read-modify-write updates.
 */
export class BlobStorageManager {
  readonly driver: BlobDriver;
  readonly namespace: string;

  constructor(driver: BlobDriver, namespace: string = STORAGE_NAMESPACE) {
    this.driver = driver;
    this.namespace = namespace.replace(/\/+$/, "");
  }

  path(relative: string): string {
    return `${this.namespace}/${relative.replace(/^\/+/, "")}`;
  }

  relative(pathname: string): string {
    const prefix = `${this.namespace}/`;
    return pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname;
  }

  async readJson<T>(relative: string): Promise<StoredRecord<T> | null> {
    const pathname = this.path(relative);
    const result = await this.driver.get(pathname);
    if (!result) return null;
    let value: T;
    try {
      value = JSON.parse(result.data.toString("utf8")) as T;
    } catch {
      throw new StorageFailureError("A stored record failed JSON integrity validation.");
    }
    if (value === null || typeof value !== "object") {
      throw new StorageFailureError("A stored record failed schema integrity validation.");
    }
    return { pathname, value, etag: result.etag };
  }

  /** Atomically creates a new JSON object. Throws `AlreadyExistsError` when the pathname exists. */
  async createJson<T>(relative: string, value: T): Promise<StoredRecord<T>> {
    const pathname = this.path(relative);
    const body = Buffer.from(JSON.stringify(value), "utf8");
    const result = await this.driver.put(pathname, body, {
      contentType: "application/json",
      allowOverwrite: false,
    });
    return { pathname, value, etag: result.etag };
  }

  /** Overwrites an object. Provide `ifMatch` for conditional writes. */
  async writeJson<T>(relative: string, value: T, options: { ifMatch?: string; allowOverwrite?: boolean } = {}): Promise<StoredRecord<T>> {
    const pathname = this.path(relative);
    const body = Buffer.from(JSON.stringify(value), "utf8");
    const result = await this.driver.put(pathname, body, {
      contentType: "application/json",
      allowOverwrite: options.allowOverwrite ?? Boolean(options.ifMatch),
      ifMatch: options.ifMatch,
    });
    return { pathname, value, etag: result.etag };
  }

  /**
   * Read-modify-write with ETag conditional writes and bounded retries.
   * `mutate` receives the current value and returns the new value, or null to skip writing.
   */
  async updateJson<T>(
    relative: string,
    mutate: (current: T | null, now: string) => T | null | Promise<T | null>,
    maxAttempts = 8
  ): Promise<StoredRecord<T> | null> {
    const pathname = this.path(relative);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const existing = await this.readJson<T>(relative);
      const now = new Date().toISOString();
      const next = await mutate(existing ? existing.value : null, now);
      if (next === null) return existing;
      try {
        const result = await this.driver.put(pathname, Buffer.from(JSON.stringify(next), "utf8"), {
          contentType: "application/json",
          allowOverwrite: existing !== null,
          ifMatch: existing?.etag,
        });
        return { pathname, value: next, etag: result.etag };
      } catch (error) {
        if (error instanceof PreconditionFailedError || error instanceof AlreadyExistsError) {
          continue;
        }
        throw error;
      }
    }
    throw new ConflictError("Concurrent update could not be applied after retries; try again.");
  }

  /** Unconditional write used for singleton documents that are replaced as a whole. */
  async put<T>(relative: string, value: T): Promise<StoredRecord<T>> {
    return this.writeJson(relative, value, { allowOverwrite: true });
  }

  /** Conditional overwrite of an existing record; throws `ConflictError` when it is missing. */
  async putRecordIfExists<T>(relative: string, value: T): Promise<StoredRecord<T>> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const existing = await this.readJson<T>(relative);
      if (!existing) throw new ConflictError("The record no longer exists.", "not_found");
      try {
        return await this.writeJson(relative, value, { ifMatch: existing.etag });
      } catch (error) {
        if (error instanceof PreconditionFailedError) continue;
        throw error;
      }
    }
    throw new ConflictError("Concurrent update could not be applied after retries; try again.");
  }

  async delete(relative: string): Promise<void> {
    try {
      await this.driver.delete(this.path(relative));
    } catch (error) {
      if (error instanceof PreconditionFailedError) {
        throw new ConflictError("The object changed before it could be deleted; try again.");
      }
      throw error;
    }
  }

  /** Lists and reads all JSON records below a prefix. */
  async listJson<T>(relativePrefix: string): Promise<StoredRecord<T>[]> {
    const prefix = this.path(relativePrefix);
    const entries: { pathname: string; etag: string }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page += 1) {
      const result = await this.driver.list(prefix, cursor);
      entries.push(...result.blobs);
      if (!result.hasMore || !result.cursor) break;
      cursor = result.cursor;
    }
    const records: StoredRecord<T>[] = [];
    for (const entry of entries) {
      if (!entry.pathname.endsWith(".json")) continue;
      const result = await this.driver.get(entry.pathname);
      if (!result) continue;
      let value: T;
      try {
        value = JSON.parse(result.data.toString("utf8")) as T;
      } catch {
        throw new StorageFailureError("A stored record failed JSON integrity validation.");
      }
      if (value === null || typeof value !== "object") {
        throw new StorageFailureError("A stored record failed schema integrity validation.");
      }
      records.push({ pathname: entry.pathname, value, etag: result.etag });
    }
    return records;
  }
}

/** Verifies storage read/write/delete connectivity and exposes a safe health view. */
export class StorageHealthManager {
  private readonly storage: BlobStorageManager;

  constructor(storage: BlobStorageManager) {
    this.storage = storage;
  }

  async health(): Promise<StorageHealthView> {
    const checkedAt = new Date().toISOString();
    const started = Date.now();
    const probe = `system/health/${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
    try {
      await this.storage.createJson(probe, { probe: true, checkedAt });
      const readBack = await this.storage.readJson<{ probe: boolean }>(probe);
      await this.storage.delete(probe);
      const ok = readBack?.value.probe === true;
      return {
        configured: true,
        reachable: ok,
        latencyMs: Date.now() - started,
        namespace: this.storage.namespace,
        checkedAt,
        error: ok ? null : "Storage probe did not read back the expected record.",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Storage health check failed.";
      return {
        configured: true,
        reachable: false,
        latencyMs: Date.now() - started,
        namespace: this.storage.namespace,
        checkedAt,
        error: message,
      };
    }
  }
}

/** Public pagination helper used by admin listings. */
export function paginate<T>(items: T[], cursor: string | null | undefined, limit: number): { items: T[]; nextCursor: string | null } {
  const max = Math.max(1, Math.min(200, limit));
  let offset = 0;
  if (cursor) {
    const parsed = Number.parseInt(cursor, 10);
    if (Number.isFinite(parsed) && parsed >= 0) offset = parsed;
  }
  const page = items.slice(offset, offset + max);
  const next = offset + max < items.length ? String(offset + max) : null;
  return { items: page, nextCursor: next };
}
