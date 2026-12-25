# Public API Reference

The public API is consumed by the Swift SDK. Base URL is `AP_SERVER_URL`. All requests and responses are JSON (`content-type: application/json`). Responses are not cached.

## Error envelope

All public API errors use:

```json
{
  "error": {
    "code": "invalid_code",
    "message": "The access code is not valid.",
    "requestId": "6f1c2c9e-..."
  }
}
```

`message` is safe to show or log. `requestId` is random per error and not stored.

Common statuses: `400` validation, `401` invalid code/token, `403` policy denial, `404` application/environment not found, `409` conflict, `423` maintenance/lockdown, `429` rate limited, `503` storage unavailable or configuration error.

## Public context

`context` is required on policy (optional), device registration, redemption and session verify/refresh where noted:

```json
{
  "applicationId": "ap_app_...",
  "environment": "production",
  "bundleIdentifier": "com.example.app",
  "appVersion": "1.0.0",
  "buildNumber": "1",
  "sdkVersion": "1.0.0",
  "installationId": "install_12345678",
  "accountId": "optional",
  "requestId": "optional"
}
```

Validation: `applicationId` matches `[A-Za-z0-9_.-]+` (1..128); environment is `development`, `beta` or `production`; bundle identifier 1..200; appVersion/buildNumber 1..64; sdkVersion 1..32; installationId 8..100 of `[A-Za-z0-9_-]`; accountId/requestId optional, 1..128 when present. Control characters are rejected.

## GET /api/v1/health

No input. Returns HTTP 200 when healthy, 503 when configuration is missing or storage is unusable.

```json
{ "status": "ok", "version": "1.0.0", "time": "2026-01-01T00:00:00.000Z", "storage": "ok" }
```

`status` is `ok` or `degraded`; `storage` is `ok` or `unavailable`. With missing configuration: `503` with `{ "status": "degraded", "storage": "unavailable", "version": "1.0.0", "time": "..." }`.

## GET /api/v1/policy

Query parameters:

| Name | Required | Notes |
| --- | --- | --- |
| `applicationId` | yes | Registered application. |
| `environment` | yes | Configured environment. |
| `installationId` | no | Validated when supplied. |
| `bundleIdentifier`, `appVersion`, `buildNumber`, `sdkVersion`, `accountId`, `requestId` | no | Accepted for SDK compatibility. |

Response 200:

```json
{ "policyToken": "eyJhbGciOiJFUzI1NiIsImtpZCI6...header.payload.signature" }
```

`policyToken` is a compact JWS ES256. Payload:

```json
{
  "typ": "ap-policy",
  "applicationID": "ap_app_...",
  "environment": "production",
  "issuedAt": 1767225600,
  "expiresAt": 1767830400,
  "policy": {
    "schemaVersion": 1,
    "applicationId": "ap_app_...",
    "environment": "production",
    "mode": "access_code_required",
    "provisioningEnabled": true,
    "keepAuthorizedUsersAuthorized": true,
    "allowNewAuthorizations": true,
    "requireSessionRevalidation": false,
    "minimumAppVersion": null,
    "minimumBuildNumber": null,
    "maximumOfflineAuthorizationDurationSeconds": 86400,
    "allowOfflineAuthorization": true,
    "sessionDurationSeconds": 2592000,
    "revalidationIntervalSeconds": 3600,
    "deviceBindingRequired": true,
    "allowedAccountIds": [],
    "customMessage": "",
    "maintenanceMessage": "",
    "revision": 1,
    "authorizationGeneration": 1,
    "updatedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

`provisioningEnabled` in the token is the effective value (policy AND application). Policy tokens expire 7 days after issue. Errors: `404 application_not_found`, `404 environment_not_configured`, `403 application_archived`, `400 invalid_request`.

## POST /api/v1/codes/redeem

Request body:

```json
{
  "code": "APP-XXXX-XXXX",
  "context": { "...": "public context" },
  "idempotencyKey": "unique-key-8-to-128-chars"
}
```

`code` 4..256 characters; `idempotencyKey` 8..128 characters and stable across retries of the same logical redemption.

Response 200:

```json
{
  "authorizationToken": "compact JWS",
  "authorizationId": "ap_aut_...",
  "sessionId": "ap_ses_...",
  "expiresAt": "2026-02-01T00:00:00.000Z",
  "policyToken": "compact JWS",
  "status": "authorized"
}
```

Authorization token payload:

```json
{
  "typ": "ap-authorization",
  "applicationID": "ap_app_...",
  "environment": "production",
  "authorizationID": "ap_aut_...",
  "sessionID": "ap_ses_...",
  "installationID": "install_12345678",
  "deviceBound": true,
  "issuedAt": 1767225600,
  "expiresAt": 1769817600,
  "policyRevision": 1,
  "authorizationGeneration": 1
}
```

Errors (non-exhaustive): `400 invalid_request`; `401 invalid_code`; `403 provisioning_disabled`, `maintenance` returns 423, `locked_down` returns 423, `redemptions_disabled`, `authorizations_disabled`, `version_restricted` (400), `account_restricted`, `device_revoked`, `code_expired`, `code_revoked`, `code_disabled`, `code_not_yet_active`, `code_limit_reached`; `409 idempotency_conflict`; `429 rate_limited`; `404 application_not_found`/`environment_not_configured`; `403 application_archived`; `503 storage_unavailable` or `configuration_error`.

Idempotency: repeating the same key for the same code and installation returns the original session without incrementing redemptions. Reusing a key from a different installation returns `409 idempotency_conflict`. Only the last 20 idempotency keys per code are retained.

Rate limits: 30 attempts per client IP per 5 minutes, 20 per installation per 10 minutes.

## POST /api/v1/devices/register

Request:

```json
{
  "context": { "...": "public context" },
  "platform": "iOS",
  "osVersion": "18.2"
}
```

`platform` and `osVersion` default to `"unknown"`, 1..64 characters when provided.

Response 200:

```json
{
  "deviceId": "ap_dev_...",
  "authorized": false,
  "revoked": false,
  "authorizedAt": null,
  "lastVerifiedAt": "2026-01-01T00:00:00.000Z"
}
```

Errors: `400 invalid_request`, `403 application_archived`, `403 device_revoked` is not returned here (registration does not clear revocation; it reports the record), `404 application_not_found` / `environment_not_configured`.

## POST /api/v1/sessions/verify

Request:

```json
{ "token": "compact JWS authorization token", "context": { "...optional public context..." } }
```

`token` 20..8192 characters. When `context` is present, its application ID and environment must match the token and its installation ID must match the session.

Response 200 status payload:

```json
{
  "status": "valid",
  "authorizationId": "ap_aut_...",
  "sessionId": "ap_ses_...",
  "expiresAt": "2026-02-01T00:00:00.000Z",
  "authorizationToken": "refreshed compact JWS",
  "policyToken": "compact JWS",
  "revalidateAfterSeconds": 3600
}
```

`status` is one of `valid`, `revoked`, `expired`, `not_found`, `device_revoked`, `maintenance`, `locked_down`, `version_restricted`, `policy_changed`, `revalidation_required`, `code_revoked`. Non-valid statuses include `message` and session identifiers when known, and omit new tokens (except policy token for version/policy/revalidation statuses). Version-restricted responses include `minimumAppVersion` and `minimumBuildNumber`.

Errors: `400 invalid_request`, `401 invalid_token`, `503`.

## POST /api/v1/sessions/refresh

Request shape is identical to verify. The response has the same status payload. On `valid`, the session expiry is extended to now + policy `sessionDurationSeconds`, a new signed token is returned, `lastVerifiedAt` is updated and `revalidateAfterSeconds` reflects the policy's interval. If the session has expired and the policy disallows keep-authorized or provisioning, the status is `expired`. If renewal is disabled (`keepAuthorizedUsersAuthorized: false` and `allowNewAuthorizations: false`), the status is `revoked`.

## POST /api/v1/sessions/revoke

Request:

```json
{ "token": "compact JWS authorization token" }
```

The token signature is verified; the session is marked revoked with reason `client_revoked` if it exists and is not already revoked. The call is idempotent.

Response 200:

```json
{ "revoked": true, "sessionId": "ap_ses_..." }
```

Errors: `400 invalid_request`, `401 invalid_token`, `503`.

## Client retry guidance

The Swift SDK's `APRetryPolicy` retries transient transport failures and retryable status codes with backoff. Redemption uses a fresh idempotency key per logical attempt and reuses it for transport retries, so retries do not consume extra redemption slots. Session verify/refresh are safe to retry with the same token until a terminal status is returned.
