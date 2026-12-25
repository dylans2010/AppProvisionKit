# Administrator API Reference

All admin endpoints live under `/api/v1/admin` and require an authenticated administrator session.

## Authentication

1. `POST /api/auth/login` with `{ "username": "...", "password": "..." }`. On success:
   - response body `{ "authenticated": true, "username": "...", "csrfToken": "...", "expiresAt": "..." }`;
   - header `Set-Cookie: ap_admin_session=<random>; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800` (plus `Secure` in production or HTTPS).
   - Failed attempts are rate limited: 10 per client IP per 10 minutes; `429 rate_limited` includes a retry window.
2. Send the cookie on every admin request. For every non-GET request also send `x-ap-csrf: <csrfToken>`.
3. `GET /api/auth/session` returns the current view: `{ authenticated, username, csrfToken, expiresAt, config }`, where `config` contains only public values (`serverUrl`, `signingKeyId`, `signingPublicKey`, `additionalPublicKeys`, `storageConfigured`, `storageNamespace`). When unauthenticated it returns `authenticated: false` with `csrfToken: null`.
4. `POST /api/auth/logout` (cookie + CSRF) deletes the server-side session and clears the cookie.

Errors use the same envelope as the public API. Missing/invalid cookie returns `401 unauthenticated` or `401 session_expired`; missing/wrong CSRF returns `403 csrf_failed`.

## Conventions

- Application-scoped routes use `/api/v1/admin/applications/{id}/...` and require `?environment=development|beta|production` for environment-scoped resources. Invalid or missing environment returns `400 invalid_request`.
- List endpoints return `{ "items": [...], "nextCursor": string | null }`. `limit` is 1..200 (default 50; activity default 100).
- IDs are validated; unknown application returns `404` (`application_not_found` / `not_found` variants).
- Admin views never include code digests, secrets or plaintext codes. Plaintext codes are returned only by `POST .../codes` at creation.

## Applications

### GET /api/v1/admin/applications

Returns `{ "applications": ApplicationView[] }` sorted by name. `ApplicationView`: `id`, `name`, `bundleIdentifier`, `environments`, `provisioningEnabled`, `archived`, `archivedAt`, `createdAt`, `updatedAt`.

### POST /api/v1/admin/applications

Body: `{ "name": string, "bundleIdentifier": string, "environments"?: string[] }`.

- Name 1..80 characters; bundle identifier reverse-DNS (for example `com.example.app`); environments is a non-empty subset of the three values (default all).
- Generates `ap_app_...`, creates a default policy per environment, writes audit `application.created`.
- Returns `201 { "application": ApplicationView }`.

### GET /api/v1/admin/applications/{id}

Returns `{ "application": ApplicationView, "policies": PolicyView[] }` for the application's environments.

### PATCH /api/v1/admin/applications/{id}

Body may include any of `name`, `bundleIdentifier`, `provisioningEnabled`, `archived`, `environments`. Adding an environment creates its default policy. Audit: `application.updated`. Returns `{ "application": ApplicationView }`.

## Access codes

### GET /api/v1/admin/applications/{id}/codes?environment=...

Query: `search`, `status` (`active`, `disabled`, `scheduled`, `expired`, `revoked`, or `all`), `sort` (`newest` default, `oldest`, `label`, `redemptions`), `limit`, `cursor`.

Returns `Paged<CodeView>`. `CodeView` fields: `id`, `applicationId`, `environment`, `label`, `notes`, `prefix`, `suffix`, `hint`, `source` (`generated` | `custom`), `caseSensitive`, `status` (`active` | `disabled` | `revoked`), `effectiveStatus` (`active` | `disabled` | `expired` | `revoked` | `scheduled`), `createdAt`, `updatedAt`, `createdBy`, `activationAt`, `expiresAt`, `maxRedemptions`, `redemptionCount`, `deviceBindingRequired`, `authorizationDurationSeconds`, `revokedAt`, `revokedBy`, `disabledAt`.

### POST /api/v1/admin/applications/{id}/codes?environment=...

Generate body:

```json
{
  "mode": "generate",
  "count": 1,
  "generator": {
    "prefix": "APP", "suffix": "", "randomLength": 12,
    "uppercase": true, "lowercase": false, "numbers": true, "symbols": false,
    "customAlphabet": "", "separator": "-", "groupSize": 4,
    "caseSensitive": false, "excludeAmbiguous": true
  },
  "label": "", "notes": "", "activationAt": null, "expiresAt": null,
  "maxRedemptions": null, "deviceBindingRequired": null, "authorizationDurationSeconds": null
}
```

Custom body:

```json
{ "mode": "custom", "code": "CUSTOM-CODE-2026", "caseSensitive": false, "...": "same metadata fields" }
```

Returns `201 { "codes": CodeView[], "plaintexts": string[], "notices": string[] }`. Plaintext values are returned once. `count` 1..200. Audit: `codes.generated` or `code.created` (no code value in details). Validation and conflict errors follow [AccessCodes.md](AccessCodes.md).

### GET /api/v1/admin/applications/{id}/codes/{codeID}?environment=...

Returns `{ "code": CodeView }`.

### PATCH /api/v1/admin/applications/{id}/codes/{codeID}?environment=...

Body may include `label`, `notes`, `activationAt`, `expiresAt`, `maxRedemptions`, `deviceBindingRequired`, `authorizationDurationSeconds`, `disabled` (boolean). Revoked codes return `409 code_revoked`. Expired codes cannot be reactivated (`409 code_expired`). `maxRedemptions` cannot be below `redemptionCount`. Audit: `code.updated`. Returns `{ "code": CodeView }`.

### POST /api/v1/admin/applications/{id}/codes/{codeID}/revoke?environment=...

Body (optional JSON object): `{ "invalidateSessions": boolean }`. Empty body is treated as `{}`. Invalid JSON returns `400 invalid_request`. Marks the code revoked permanently; when `invalidateSessions` is true, revokes active sessions for the code. Audit: `code.revoked` with `invalidateSessions` and `revokedSessions`. Returns `{ "code": CodeView, "revokedSessions": number, "alreadyRevoked": boolean }`.

## Policies

### GET /api/v1/admin/applications/{id}/policy?environment=...

Returns `{ "policy": PolicyView }`. `PolicyView` matches the policy fields in [AccessPolicies.md](AccessPolicies.md) plus `schemaVersion`, `applicationId`, `environment`, `updatedAt` and `updatedBy`.

### PATCH /api/v1/admin/applications/{id}/policy?environment=...

Body accepts any policy fields from the table in [AccessPolicies.md](AccessPolicies.md) plus `"invalidateAllSessions": boolean`. Unknown fields are ignored. Every save increments `revision`; `invalidateAllSessions: true` increments `authorizationGeneration` and revokes active sessions. Audit: `policy.updated`. Returns `{ "policy": PolicyView, "revokedSessions": number }`.

## Devices

### GET /api/v1/admin/applications/{id}/devices?environment=...

Query: `search`, `status` (`authorized`, `unauthorized`, `revoked`, or `all`), `limit`, `cursor`. Returns `Paged<DeviceView>` with fields listed in [Devices.md](Devices.md).

### POST /api/v1/admin/applications/{id}/devices/{installationId}/revoke?environment=...

No body required. Marks the device revoked and revokes its sessions. Audit: `device.revoked`. Returns `{ "device": DeviceView, "revokedSessions": number }`. There is no un-revoke endpoint.

## Sessions

### GET /api/v1/admin/applications/{id}/sessions?environment=...

Query: `search`, `status` (`active`, `expired`, `revoked`, or `all`), `limit`, `cursor`. Returns `Paged<SessionView>`. `SessionView`: `id`, `applicationId`, `environment`, `authorizationId`, `codeId`, `installationId`, `deviceBound`, `issuedAt`, `expiresAt`, `lastVerifiedAt`, `revoked`, `revokedAt`, `revocationReason`, `policyRevision`, `authorizationGeneration`, `appVersion`, `buildNumber`, `accountId`, `effectiveStatus`.

### POST /api/v1/admin/applications/{id}/sessions/{sessionID}/revoke?environment=...

No body required. Marks the session revoked with reason `admin_revoked`. Audit: `session.revoked`. Returns `{ "session": SessionView }`.

## Activity

### GET /api/v1/admin/activity

Optional query: `applicationId`, `environment`, `limit` (default 100), `cursor`. Without filters returns global audit events, newest first. Returns `Paged<AuditView>` where `AuditView` is `{ id, timestamp, actor, action, applicationId, environment, targetType, targetId, details }`.

Recorded actions include: `admin.login`, `admin.login_failed`, `admin.logout`, `application.created`, `application.updated`, `codes.generated`, `code.created`, `code.updated`, `code.revoked`, `policy.updated`, `device.revoked`, `session.revoked`, `session.self_revoked`, `code.redeemed`.

## Overview

### GET /api/v1/admin/overview?applicationId=...&environment=...

Both parameters required. Returns `OverviewStats`: `applicationId`, `environment`, `registeredApplications`, `restrictedApplications`, `activeCodes`, `revokedCodes`, `authorizedDevices`, `activeSessions`, `recentActivity` (latest audit entries for the application/environment), `storage` (health view), `generatedAt`.

## Storage health

### GET /api/v1/admin/storage/health

Performs a write/read/delete probe in the Blob namespace. Returns `StorageHealthView` (`configured`, `reachable`, `latencyMs`, `namespace`, `checkedAt`, `error`) with HTTP 200 when reachable and 503 when not.

## Settings

### GET /api/v1/admin/settings

Returns administrator and integration details without secrets:

```json
{
  "username": "admin",
  "config": {
    "serverUrl": "https://provision.example.com",
    "signingKeyId": "key-2026-01",
    "signingPublicKey": "base64...",
    "additionalPublicKeys": [],
    "storageConfigured": true,
    "storageNamespace": "app-provision-kit/v1"
  },
  "adminSessionTtlSeconds": 28800,
  "serverTime": "2026-01-01T00:00:00.000Z",
  "limitations": ["..."],
  "storageHealth": { "...": "StorageHealthView" }
}
```

Private keys, Blob token, password hash, session secret and code hash secret are never returned.
