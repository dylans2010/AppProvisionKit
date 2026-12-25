# Vercel Blob Storage

Vercel Blob is the only persistent store. There is no database and no local disk or memory fallback in production. The code uses the official `@vercel/blob` SDK with **private** access and `useCache: false`.

## Driver abstraction

`Console/lib/server/blob.ts` defines `BlobDriver`:

```ts
interface BlobDriver {
  put(pathname, data, options?: { contentType?; allowOverwrite?; ifMatch? }): Promise<{ pathname; etag }>;
  get(pathname): Promise<{ data: Buffer; etag } | null>;
  list(prefix, cursor?): Promise<{ blobs: { pathname; etag }[]; cursor?; hasMore }>;
  delete(pathname): Promise<void>;
}
```

`VercelBlobDriver` maps SDK calls and errors:

- `BlobPreconditionFailedError` or precondition/status 412 -> `PreconditionFailedError`;
- already-exists conflicts (status 409, "already exists", "must be unique", "overwrite") -> `AlreadyExistsError`;
- everything else -> `StorageFailureError`.

Writes use `allowOverwrite: options.ifMatch ? true : Boolean(options.allowOverwrite)`, `addRandomSuffix: false`, `contentType: "application/json"`, `cacheControlMaxAge: 60`, and pass the token from server configuration. Reads use `get(pathname, { access: "private", useCache: false })`, check status 200 and stream, and return the ETag. Lists request up to 1000 entries per page and follow cursors.

Tests use `MemoryBlobDriver` in `Console/tests/helpers/harness.ts`, which implements the same conditional-write and pagination semantics in memory. It is not imported by production code.

## Storage manager

`BlobStorageManager` prefixes every path with `app-provision-kit/v1/` and provides:

- `readJson(relative)` - parses JSON and validates it is an object;
- `createJson(relative, value)` - atomic create (`allowOverwrite: false`); duplicate path throws `AlreadyExistsError`;
- `writeJson(relative, value, { ifMatch })` - conditional overwrite;
- `updateJson(relative, mutate, maxAttempts = 8)` - read-modify-write loop: read current value and ETag, call `mutate(current, now)`, return null to skip writing, write with `ifMatch: current.etag` and `allowOverwrite: current !== null`; on precondition/duplicate conflict retry; after 8 attempts throw `409 Concurrent update could not be applied after retries; try again.`;
- `delete(relative)` - delete; not found is ignored by the driver;
- `listJson(prefix)` - lists up to 100 pages of 1000 entries, reads each `.json` object and returns `{ pathname, value, etag }`.

`StorageHealthManager.health()` writes a temporary probe object under `system/health/`, reads it back, deletes it and reports latency. Errors are captured into a safe health view (`reachable: false`, `error` message) and never throw.

## Path layout

All paths are relative to `app-provision-kit/v1/`:

```text
system/admin-sessions/{sha256(sessionId)}.json
system/rate-limits/{sha256(limitKey)}.json
system/health/{timestamp}-{random}.json          (temporary probe)
applications/{applicationId}/metadata.json
applications/{applicationId}/environments/{environment}/policy.json
applications/{applicationId}/environments/{environment}/codes/{lookupHash}.json
applications/{applicationId}/environments/{environment}/devices/{installationId}.json
applications/{applicationId}/environments/{environment}/sessions/{sessionId}.json
applications/{applicationId}/environments/{environment}/activity/{timestamp}-{id}.json
audit/{timestamp}-{id}.json
```

`lookupHash` is `HMAC-SHA256(AP_CODE_HASH_SECRET, "code-index:v1:<applicationId>:<environment>:<normalizedCode>")` in hex. It is keyed so Blob listings and file names do not expose code values or allow offline enumeration without the secret.

Identifiers used as segments must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` and must not contain `..`. Installation IDs are further restricted on the public API to `[A-Za-z0-9_-]{8,100}`.

## Record formats

### Applications (`applications/{id}/metadata.json`)

```json
{
  "schemaVersion": 1,
  "id": "ap_app_...",
  "name": "Example App",
  "bundleIdentifier": "com.example.app",
  "environments": ["production", "beta"],
  "provisioningEnabled": true,
  "archived": false,
  "archivedAt": null,
  "createdAt": "ISO",
  "updatedAt": "ISO"
}
```

### Policies (`.../environments/{env}/policy.json`)

Default policy: `access_code_required`, provisioning on, keep-authorized on, new authorizations on, revalidation off, no version minimums, offline 86400 seconds, offline allowed, session duration 2592000 seconds, revalidation interval 3600 seconds, device binding on, empty allowed accounts/messages, `revision: 1`, `authorizationGeneration: 1`.

Updates fill only supplied fields, increment `revision`, optionally increment `authorizationGeneration` when `invalidateAllSessions` is true, and set `updatedAt`/`updatedBy`. Updates are conditional on the ETag.

### Access codes (`.../codes/{lookupHash}.json`)

```json
{
  "schemaVersion": 1,
  "id": "ap_code_...",
  "applicationId": "ap_app_...",
  "environment": "production",
  "label": "Wave 1",
  "notes": "",
  "prefix": "APP",
  "suffix": "",
  "hint": "AP…9K",
  "source": "generated",
  "caseSensitive": false,
  "status": "active",
  "createdAt": "ISO",
  "updatedAt": "ISO",
  "createdBy": "admin",
  "activationAt": null,
  "expiresAt": null,
  "maxRedemptions": 100,
  "redemptionCount": 2,
  "redeemedBy": ["install_..."],
  "deviceBindingRequired": null,
  "authorizationDurationSeconds": null,
  "revokedAt": null,
  "revokedBy": null,
  "disabledAt": null,
  "revocationInvalidatesSessions": false,
  "digest": { "algorithm": "scrypt", "salt": "hex", "hash": "hex" },
  "idempotency": {
    "idempotency-key": { "sessionId": "ap_ses_...", "authorizationId": "ap_aut_...", "createdAt": "ISO" }
  }
}
```

Digest parameters: scrypt N=16384, r=8, p=1, 64-byte output, 16-byte random salt per code. `idempotency` keeps the latest 20 entries. Redemptions are claimed inside `updateJson`, so concurrent attempts serialize on the ETag.

### Devices (`.../devices/{installationId}.json`)

`id` (`ap_dev_...`), `installationId`, `platform`, `osVersion`, `appVersion`, `buildNumber`, `registeredAt`, `lastSeenAt`, `authorized`, `authorizedAt`, `revoked`, `revokedAt`, `codeId`.

### Sessions (`.../sessions/{sessionId}.json`)

`id` (`ap_ses_...`), `authorizationId` (`ap_aut_...`), `codeId`, `installationId`, `deviceBound`, `issuedAt`, `expiresAt`, `lastVerifiedAt`, `revoked`, `revokedAt`, `revocationReason`, `policyRevision`, `authorizationGeneration`, `appVersion`, `buildNumber`, `bundleIdentifier`, `accountId`. Revocation uses conditional updates and is idempotent.

### Audit events

Per-application/environment activity under `.../activity/` and a global copy under `audit/`. Event fields: `id`, `timestamp`, `actor`, `action`, `applicationId`, `environment`, `targetType`, `targetId`, `details`. Audit writes are best effort (`safeRecord`) so a logging failure does not fail the primary operation. Details never contain code values, tokens, passwords or secrets.

### Administrator sessions (`system/admin-sessions/{sha256(id)}.json`)

`id` is stored only as the SHA-256 key of the record path, not as a field: `username`, `csrfToken`, `createdAt`, `expiresAt`. TTL is 8 hours. Logout and expired-session cleanup delete the record.

### Rate limits (`system/rate-limits/{sha256(key)}.json`)

`count`, `resetAt` (epoch ms). Keys include `login:<ip>`, `redeem:ip:<ip>`, `redeem:installation:<installationId>`. Increments use conditional writes; expired windows reset. Records are overwritten when the key is used again and are not eagerly deleted.

## Consistency and limitations

Vercel Blob is object storage, not a transactional database. The design uses single-object conditional writes as the unit of atomicity:

- **Code creation** uses create-if-absent; uniqueness errors retry with a new random code.
- **Redemption limits and idempotency** are decided inside one conditional update of the code record.
- **Session creation after a claim** is a separate write. If it fails, the claimed slot is not released (fail closed).
- **Multi-object operations** (application create with policies, device revocation with sessions, code revocation with sessions, policy generation invalidation) are sequences of independent writes. Partial failures can leave intermediate state; see [Operations.md](Operations.md) for recovery.
- **Listings** read all objects under a prefix and filter/sort/paginate in memory. This is appropriate for a single application's codes, devices and sessions at moderate scale. Very large collections increase read operations and latency.
- **Eventual consistency**: conditional writes require the latest ETag from Blob. Retries handle conflicts; there is no cross-object snapshot isolation.
- **Namespace cleanup**: there is no bulk delete API in the console. Remove records with Blob tooling if needed.
