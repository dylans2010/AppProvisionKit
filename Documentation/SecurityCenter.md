# Security Center

The Security Center centralizes persisted, security-relevant events and configurable security policies. It operates on **real recorded events only** — no fictional alerts, synthetic incidents, or estimated statistics are generated.

## Event types

`SECURITY_EVENT_TYPES` (server) / `APSecurityEventType` (SDK):

- `invalid_code_attempt` — repeated/unknown access-code attempts.
- `invalid_signature` — invalid token/signature verification.
- `expired_authorization_attempt`, `revoked_authorization_attempt`.
- `invalid_application_scope`, `invalid_environment_scope` — tokens/codes/challenges used outside their scope.
- `replay_detected` — reused device challenge.
- `device_verification_failed` — failed proof-of-possession signature.
- `admin_authentication_failure` — failed admin sign-in.
- `unauthorized_api_request` — unauthenticated/denied admin or API access.
- `signing_key_activity`, `storage_failure`, `code_rotation`, `rate_limit_exceeded`.

Severities: `info`, `low`, `medium`, `high`, `critical`. Unknown event types decode as `.other` in the SDK so new server types never break decoding.

Each event has: `id`, `timestamp`, `type`, `severity`, `applicationId`, `environment`, `installationId`, `actor`, sanitized `message`, bounded `metadata` (sensitive keys redacted), and `ipHash` (SHA-256 prefix of the client IP — raw IPs are not stored in events).

## Persistence and redaction

- Events are written to `security/events/{timestamp}-{id}.json` and, when scoped, mirrored to `applications/{appId}/environments/{env}/security/events/`.
- Messages are sanitized: JWT-like strings and `code|token|secret|password|signature = ...` patterns are replaced with redaction markers; metadata keys matching sensitive names are stored as `[redacted]`.
- `POST /api/v1/admin/system/security/prune` removes events beyond retention. Security logging failures never break the primary operation; they are reported to server logs without secrets.
- High and critical events emit a `security.alert` webhook event (payload redacted).

## Security policy

`SecurityPolicyRecord` (`system/security/policy.json`) with defaults:

| Field | Default | Meaning |
| --- | --- | --- |
| `maxInvalidCodeAttemptsPer10Minutes` | 10 | Risk factor threshold. |
| `invalidSignatureAlertThreshold` | 5 | Invalid-signature event threshold. |
| `replayAlertThreshold` | 3 | Replay event threshold. |
| `failedDeviceVerificationThreshold` | 5 | Device verification failure threshold. |
| `unauthorizedApiAlertThreshold` | 10 | Unauthorized API event threshold. |
| `requireAdminMFA` | false | When true, owner/admin sign-in without enrolled TOTP is blocked with `403 mfa_enrollment_required`. |
| `sensitiveOperationConfirmation` | true | Requires `confirm: true` for sensitive actions (access request approve/deny/revoke, emergency controls, channel promotion, configuration rollback, etc.). |

## Deterministic risk assessment

`GET /api/v1/admin/system/security/assess?applicationId=&environment=&installationId=` (and SDK `APSecurityCenter.assess`) applies documented deterministic threshold rules over a time window (default 10 minutes server-side) using persisted events. It returns a score, level, contributing `factors`, window, timestamp, and disclaimer.

**This is a heuristic risk assessment, not fraud detection.** It does not guarantee that attacks or fraud are detected. Treat the score as a triage hint only.

## Console

**Security → Security Center** (`/security-center`):

- Security event history with filters (severity, type, application, environment, installation, search) and pagination, from persisted events.
- Per-application/environment overview (`GET .../security/overview`) with counts by severity/type and recent events.
- **Assess** action showing the deterministic assessment and its disclaimer.
- **Revoke installation** action (`POST /api/v1/admin/system/security/revoke-installation` `{ applicationId, environment, installationId, confirm: true }`) which revokes the device and its sessions.
- Related pages: **Security Policies** (`/security-policies`), **Signing Keys** (`/signing-keys`), **Administrative Sessions** (`/admin-sessions`), **Audit Logs** (`/activity`).

## API summary

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1/admin/system/security/events` | List/filter events (`severity`, `type`, `applicationId`, `environment`, `installationId`, `search`, `limit`, `cursor`). Requires any authenticated admin (read). |
| `GET /api/v1/admin/apps/{id}/security/events?environment=` | App/environment-scoped events. |
| `GET /api/v1/admin/apps/{id}/security/overview?environment=` | App/environment overview. |
| `GET/PUT /api/v1/admin/system/security/policy` | Read/update policy (mutation requires `admin`/`owner`). |
| `GET /api/v1/admin/system/security/assess` | Deterministic assessment. |
| `POST /api/v1/admin/system/security/prune` | Prune old events. |
| `GET /api/v1/admin/system/security/keys` | Signing key status (fingerprints only). |
| `GET /api/v1/admin/system/security/integrity` | Storage integrity check. |
| `POST /api/v1/admin/system/security/revoke-installation` | Revoke an installation (`confirm: true`). |

## SDK view

`APSecurityCenter` (`manager.provision.security`) keeps a bounded local event list (default capacity 500), ingests server events from verified snapshots, records local events (for example signature verification failures) with redaction, and exposes `assess`, `diagnostics()`, `observedEvents(severityAtLeast:type:)`, `configure(policy:)`, and `clearLocalEvents()`.

```swift
let assessment = await manager.provision.security.assess()
let diagnostics = await manager.provision.security.diagnostics()
let events = await manager.provision.security.observedEvents(severityAtLeast: .high)
```

Types: `APSecurityCenter`, `APSecurityEvent`, `APSecurityEventType`, `APSecuritySeverity`, `APSecurityPolicy`, `APSecurityAssessment`, `APSecurityDiagnostics`.

## Boundaries

- Events are only recorded from real operations and failures; the console cannot create events on demand.
- Local SDK events (`isLocal: true`) exist only for diagnostics and are never sent automatically to the server.
- Security Center does not replace a SIEM, intrusion detection, or server-side rate limiting on your own resources.

Related: [Webhooks.md](Webhooks.md), [ProofOfPossession.md](ProofOfPossession.md), [SecurityModel.md](SecurityModel.md), [ThreatModel.md](ThreatModel.md).
