import type { APEnvironment } from "../../types/contracts";
import { AlreadyExistsError, ConflictError, NotFoundError } from "./errors";
import { assertSafeSegment, paginate, type BlobStorageManager, type StoredRecord } from "./storage";

/**
 * Scoped repository over the versioned Blob namespace.
 *
 * Each record is a separate JSON object. There is no cross-record
 * transaction; conditional writes (ETag) protect single-record updates.
 * Derived indexes are never used as an authorization source.
 */
export type ResourceScope = "application" | "environment";

export type ApplicationResourceName =
  | "profiles"
  | "profile-assignments"
  | "capabilities"
  | "groups"
  | "group-memberships"
  | "code-templates"
  | "code-campaigns"
  | "feature-flags"
  | "configuration"
  | "releases"
  | "release-metadata"
  | "update-policy"
  | "rollouts"
  | "maintenance"
  | "announcements"
  | "schedules"
  | "access-requests"
  | "security-events";

export const APP_SCOPED_RESOURCES: ApplicationResourceName[] = [
  "profiles",
  "profile-assignments",
  "capabilities",
  "groups",
  "group-memberships",
  "code-templates",
  "code-campaigns",
];

export const ENV_SCOPED_RESOURCES: ApplicationResourceName[] = [
  "feature-flags",
  "configuration",
  "releases",
  "release-metadata",
  "update-policy",
  "rollouts",
  "maintenance",
  "announcements",
  "schedules",
  "access-requests",
  "security-events",
];

export function isApplicationResource(value: string): value is ApplicationResourceName {
  return (APP_SCOPED_RESOURCES as string[]).includes(value) || (ENV_SCOPED_RESOURCES as string[]).includes(value);
}

export function resourceScope(resource: ApplicationResourceName): ResourceScope {
  return (APP_SCOPED_RESOURCES as string[]).includes(resource) ? "application" : "environment";
}

export interface ResourceQuery {
  search?: string | null;
  status?: string | null;
  limit?: number;
  cursor?: string | null;
}

export class AdvancedResourceStore {
  constructor(readonly storage: BlobStorageManager) {}

  private appSegment(applicationId: string): string {
    return assertSafeSegment(applicationId, "application identifier");
  }

  private envSegment(environment: string): string {
    return assertSafeSegment(environment, "environment");
  }

  prefix(resource: ApplicationResourceName, applicationId: string, environment?: APEnvironment | null): string {
    const scope = resourceScope(resource);
    const base = `applications/${this.appSegment(applicationId)}`;
    if (scope === "application") return `${base}/${resource}/`;
    if (!environment) throw new ConflictError("An environment is required for this resource.", "environment_required");
    return `${base}/environments/${this.envSegment(environment)}/${resource}/`;
  }

  path(resource: ApplicationResourceName, applicationId: string, id: string, environment?: APEnvironment | null): string {
    return `${this.prefix(resource, applicationId, environment)}${assertSafeSegment(id, "record identifier")}.json`;
  }

  async list<T extends { id: string }>(
    resource: ApplicationResourceName,
    applicationId: string,
    environment?: APEnvironment | null
  ): Promise<StoredRecord<T>[]> {
    const records = await this.storage.listJson<T>(this.prefix(resource, applicationId, environment));
    return records.sort((a, b) => a.value.id.localeCompare(b.value.id));
  }

  async get<T>(
    resource: ApplicationResourceName,
    applicationId: string,
    id: string,
    environment?: APEnvironment | null
  ): Promise<StoredRecord<T> | null> {
    return this.storage.readJson<T>(this.path(resource, applicationId, id, environment));
  }

  async require<T>(
    resource: ApplicationResourceName,
    applicationId: string,
    id: string,
    environment?: APEnvironment | null
  ): Promise<StoredRecord<T>> {
    const record = await this.get<T>(resource, applicationId, id, environment);
    if (!record) throw new NotFoundError("The requested record was not found.");
    return record;
  }

  async create<T>(
    resource: ApplicationResourceName,
    applicationId: string,
    id: string,
    value: T,
    environment?: APEnvironment | null
  ): Promise<StoredRecord<T>> {
    try {
      return await this.storage.createJson(this.path(resource, applicationId, id, environment), value);
    } catch (error) {
      if (error instanceof AlreadyExistsError) {
        throw new ConflictError("A record with this identifier already exists.", "duplicate_record");
      }
      throw error;
    }
  }

  /** ETag-protected update; `mutate` returns null to skip the write. */
  async update<T>(
    resource: ApplicationResourceName,
    applicationId: string,
    id: string,
    mutate: (current: T, now: string) => T,
    environment?: APEnvironment | null
  ): Promise<StoredRecord<T>> {
    const relative = this.path(resource, applicationId, id, environment);
    const result = await this.storage.updateJson<T>(relative, (current, now) => {
      if (!current) throw new NotFoundError("The requested record was not found.");
      return mutate(current, now);
    });
    if (!result) throw new NotFoundError("The requested record was not found.");
    return result;
  }

  async delete(resource: ApplicationResourceName, applicationId: string, id: string, environment?: APEnvironment | null): Promise<void> {
    await this.storage.delete(this.path(resource, applicationId, id, environment));
  }

  paginateRecords<T>(records: T[], query: ResourceQuery = {}): { items: T[]; nextCursor: string | null } {
    return paginate(records, query.cursor ?? null, query.limit ?? 100);
  }
}
