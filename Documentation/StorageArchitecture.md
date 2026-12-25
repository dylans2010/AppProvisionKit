# Storage Architecture

Vercel Blob is the only persistent store. There is no database, no local disk fallback, and no secondary data source. All records live under one versioned namespace inside your private Blob store.

## Namespace

`STORAGE_NAMESPACE = "app-provision-kit/v1"` (`Console/lib/env.ts`). Every path is `app-provision-kit/v1/{relative}`. Records from the pre-expansion release already used this namespace and remain readable without modification.

```text
app-provision-kit/v1/
├── applications/
│   └── {applicationId}/
│       ├── metadata.json
│       ├── profiles/{profileId}.json
│       ├── profile-assignments/{assignmentId}.json
│       ├── capabilities/{capabilityId}.json
│       ├── capability-grants/{grantId}.json
│       ├── groups/{groupId}.json
│       ├── group-memberships/{membershipId}.json
│       ├── code-templates/{templateId}.json
│       ├── code-campaigns/{campaignId}.json
│       └── environments/{environment}/
│           ├── policy.json
│           ├── codes/{lookupHash}.json
│           ├── devices/{installationId}.json
│           ├── sessions/{sessionId}.json
│           ├── device-challenges/{challengeId}.json
│           ├── feature-flags/{flagId}.json
│           ├── configuration/document.json
│           ├── configuration/index.json
│           ├── configuration/revisions/{revision}.json
│           ├── releases/{channelId}.json           # release channels (application-wide records)
│           ├── release-metadata/{releaseId}.json   # registered releases
│           ├── update-policy/policy.json           # update policy singleton
│           ├── rollouts/{rolloutId}.json
│           ├── rollout-observations/{rolloutId}/{installationHash}.json
│           ├── maintenance/{policyId}.json         # includes { id: "emergency" }
│           ├── announcements/{announcementId}.json
│           ├── schedules/{scheduleId}.json
│           ├── access-requests/{requestId}.json
│           ├── access-requests/_config.json
│           ├── security-events/{securityEventId}.json
│           └── security/events/{timestamp}-{eventId}.json
├── audit/{timestamp}-{auditId}.json
├── events/{timestamp}-{eventId}.json
├── webhooks/subscriptions/{subscriptionId}.json
├── webhooks/deliveries/{deliveryId}.json
├── security/events/{timestamp}-{securityEventId}.json
└── system/
    ├── admin-sessions/{sha256(sessionId)}.json
    ├── administrators/{sha256(lowercaseUsername)}.json
    ├── rate-limits/{sha256(key)}.json
    ├── security/policy.json
    ├── setup/checklist.json
    ├── migrations/v1.json
    ├── vercel/connection.json
    ├── vercel/oauth-state/{sha256(state)}.json
    └── test/… (tests only)
```

Exact record directories are defined by `Console/lib/server/advanced-store.ts`, `repositories.ts`, `storage.ts`, `app-control-service.ts`, `security-center.ts`, `webhooks.ts`, `vercel.ts`, and `setup-service.ts`. Each record is a separate JSON object with `schemaVersion: 1`; no application data is stored in one continuously rewritten JSON document.

## Storage manager behavior

`BlobStorageManager` (`Console/lib/server/storage.ts`) wraps the private Vercel Blob driver:

- `readJson` / `listJson` validate JSON and reject non-object values (`StorageFailureError`).
- `createJson` uses `allowOverwrite: false` — atomic create-if-absent.
- `writeJson` with `ifMatch` uses ETag conditional writes; concurrent conflicts surface as `PreconditionFailedError`.
- `updateJson(relative, mutate)` performs a bounded read-modify-write loop (up to 8 attempts) with ETag `ifMatch` and retries on `PreconditionFailedError` / `AlreadyExistsError`. `mutate` can be synchronous or asynchronous. Callers must keep mutations idempotent and small.
- `putRecordIfExists` performs a conditional overwrite and fails with `not_found` if the object disappeared.
- `put` is an unconditional overwrite reserved for singleton documents (configuration index, maintenance records, setup checklist, audit-adjacent singleton writes).
- `listJson` uses cursor pagination. Listing is per-prefix; the console never lists the entire store for an authorization decision.

## Consistency and atomicity

Vercel Blob is object storage. **There are no transactions across multiple objects.** The actual guarantees are:

- **Single-record atomicity:** create-if-absent and ETag conditional writes are atomic per object. Access-code redemption claims, rate-limit counters, idempotency records, code rotation bookkeeping, access-request claims, and device challenge consumption rely on this and fail closed (`409`/retry) when the conditional write loses.
- **No multi-record atomicity:** operations that touch several records (for example, revoking a code and its sessions, claiming an access request and creating a session, creating a universal code across several targets, or writing a rollout observation) are sequences of conditional writes. They are designed to be idempotent or fail closed, and partial failures are reported or compensated where possible. They are **not** transactional. Do not claim or assume cross-record transactions.
- **Derived data is never authorization truth:** rollout observations (`rollout-observations/`) are advisory counts and never grant access. Pagination cursors, UI filters, and counters derived from listings are never used for authorization.
- **Refused operations:** where a feature cannot be made safe under single-record atomicity, the server rejects the request instead of simulating success. For example, creating a universal code rolls back best-effort and reports if rollback itself fails; access-request claims consume the request via ETag and reject a second claim.

## Schema versioning and migrations

- Every record has `schemaVersion: 1`.
- The expanded subsystems were added as **new optional fields and new record types**, so existing records remain valid without rewriting. Nothing in the migration deletes or rewrites existing data.
- `GET /api/v1/admin/system/migrations` reports the baseline state; `POST` applies the idempotent baseline migration written to `system/migrations/v1.json` and validates application metadata and per-environment policies (`invalid` lists bad paths). `alreadyApplied` becomes `true` on subsequent runs. The same operation is available in **Storage Management → Run migrations**.
- `SetupService.runMigrations()` performs no destructive transforms. Invalid records fail validation instead of being guessed.

## Retention, pruning, and backups

- **Security events:** `POST /api/v1/admin/system/security/prune` (`Security Policies → Prune events`) removes events beyond the configured retention window. Events are persisted only for real actions; none are fabricated.
- **Webhook events:** the event log is capped at 1,000 records (`WebhookManager.pruneEvents`), oldest removed first. Deliveries are persisted with bounded retries (see [Webhooks.md](Webhooks.md)).
- **Audit log:** append-only JSON records under `audit/`; there is no automatic purge in the console. Administrators can delete old objects according to their own retention policy.
- **Backup/export:** records are plain JSON. Back up by copying `app-provision-kit/v1/` from your Blob store with Vercel's Blob tools or API. Configuration has a dedicated export/import (`Documentation/RemoteConfiguration.md`), and access-code metadata exports are available as JSON/CSV. Plaintext codes, authorization tokens, private keys, and the Vercel access token are not stored in plaintext (admin passwords are scrypt hashes; Vercel credentials are AES-256-GCM encrypted), so a raw copy of storage does not reveal those secrets.
- **Recovery:** restore copied JSON objects to the same relative paths in the same namespace. Blob tokens can be rotated independently. If `AP_CODE_HASH_SECRET` changes, existing code lookup hashes no longer match; issue new codes.

## Recovery procedures

| Situation | Action |
| --- | --- |
| Record corrupted / failed validation | Restore that object from backup. Reads fail closed with `StorageFailureError`. |
| Lost or stale index (configuration index, rate limits) | Rate limits are ephemeral (`resetAt`) and rebuild naturally. The configuration index can be reconstructed from `configuration/revisions/*.json` if necessary; otherwise re-publish. |
| Universal code partially created | The service attempts rollback by deleting created records. Any leftovers are reported in the error; delete them from the console's Access Codes list. |
| Webhook stuck after local downtime | Use **Webhooks → Process queue** or `POST /api/v1/admin/system/webhooks/process`. |

## Storage integrity check

`GET /api/v1/admin/system/security/integrity` (and **System Health**) reports storage namespace information and checks recent records for structural problems. It is a diagnostic aid, not a full backup verifier. Use `GET /api/v1/admin/system/storage/summary` for object counts per top-level prefix.

See [InfrastructureLimitations.md](InfrastructureLimitations.md) for the honest list of guarantees the platform does not provide.
