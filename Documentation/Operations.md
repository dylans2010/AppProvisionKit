# Operations

Day-to-day administration, monitoring and maintenance for AppProvisionKit.

## Routine tasks

### Register a new application

**Applications -> Register application**. Fill name, bundle identifier (`com.example.app`) and environments. Use **Select** to make it active in the console, and **Integration** to copy the SDK configuration.

### Issue access codes

**Access Codes**:

1. Choose Generate or Custom.
2. Set format, count, metadata (label, expiry, activation, max redemptions, device binding, duration override).
3. Create, then copy or export the plaintext once. Confirm delivery through a secure channel.

Check the entropy estimate in the preview. Aim for at least 48 bits; default settings give about 61 bits.

### Revoke a code

**Access Codes -> Revoke**. Decide whether to invalidate sessions established with the code:

- Checked: users authorized by that code are signed out at next contact; responses report `code_revoked`.
- Unchecked: existing sessions remain valid until expiry; new redemptions are blocked.

Revocation cannot be undone. To restore access, create a new code.

### Revoke a device

**Devices -> Revoke**. Blocks future redemptions from the installation and revokes its active sessions. Cannot be undone from the console; the user must establish a new installation identity.

### Revoke a session

**Sessions -> Revoke**. The next verify or refresh for that session fails. The user must authorize again with a valid code.

### Change policy

**Policies** -> adjust fields -> Save. For immediate invalidation of all existing sessions, check **Invalidate all existing sessions on save** and confirm. The toast reports the new revision and revoked session count.

### Take the app down

- Soft stop: `mode: maintenance` with a `maintenanceMessage`; new redemptions get 423, active clients see maintenance at next verify/refresh.
- Hard stop: `mode: emergency_lockdown`. Every client sees lockdown at next contact; offline devices see it as soon as they download the new signed policy.
- Stop new users only: `mode: private` or `allowNewAuthorizations: false`.
- Stop everything including existing sessions: save with **Invalidate all sessions**.

### Monitor

- **Overview** shows counts, recent activity and storage health.
- **Settings -> Check storage health** runs a live write/read/delete probe.
- `GET /api/v1/health` returns `status`, `version`, `time`, `storage` for uptime monitors. Use it from outside with no credentials.
- `GET /api/v1/admin/activity` or the **Activity** page shows an audit trail: logins (including failed), application/code/policy/device/session changes and redemptions.

## Audit events

| Action | Actor | Notes |
| --- | --- | --- |
| `admin.login` / `admin.login_failed` / `admin.logout` | `admin:<name>` | Failed logins record a short IP hash only. |
| `application.created` / `application.updated` | `admin:<name>` | Includes name, environments, flags. |
| `codes.generated` / `code.created` | `admin:<name>` | Count and label only; never code values. |
| `code.updated` / `code.revoked` | `admin:<name>` | Status and revocation choice/session count. |
| `policy.updated` | `admin:<name>` | Revision, generation, mode, invalidation choice. |
| `device.revoked` / `session.revoked` | `admin:<name>` | Target ID and revoked session count. |
| `code.redeemed` | `installation:<id>` | Session ID, app version/build. |
| `session.self_revoked` | `installation:<id>` | Session ID. |

Audit records are best effort. A failed audit write does not fail the user operation.

## Rate limits

Persistent in Blob with conditional writes:

| Scope | Key | Limit |
| --- | --- | --- |
| Admin login | `login:<client IP>` | 10 failed attempts per 10 minutes; success resets. |
| Code redemption | `redeem:ip:<client IP>` | 30 attempts per 5 minutes. |
| Code redemption | `redeem:installation:<installationId>` | 20 attempts per 10 minutes. |

Client IP is taken from `x-forwarded-for` (first entry) or `x-real-ip`, defaulting to `local`. Ensure your host sets these headers from a trusted proxy. Add platform-level rate limiting or a WAF for internet-facing deployments. Rate-limit records accumulate per key; expired records are reused when the key is seen again and are not cleaned up in bulk.

## Data retention

- Records stay in Blob until deleted manually.
- Audit events under `audit/` and `activity/` grow with operations. If you need retention limits, add a scheduled job using Blob tooling.
- Old idempotency keys are capped at 20 per code automatically.
- Rate-limit and admin-session records are small; expired admin sessions are deleted when encountered and on logout.

## Recovery scenarios

| Situation | Effect | Recovery |
| --- | --- | --- |
| Session creation fails after a redemption claim | The code's redemption count incremented without a session; retry with the same idempotency key returns `409 idempotency_conflict`. | Retry with a new idempotency key if slots remain, raise `maxRedemptions`, or create a new code. |
| Device revocation marks the device but session revocation fails midway | Device is revoked; some sessions may remain active until they are verified (verification checks the device record and returns `device_revoked`). | Sessions are effectively blocked by device state. Optionally revoke sessions individually. |
| Code revocation with session invalidation partially fails | Code is revoked. Sessions may remain active. | Verification checks the code record when `revocationInvalidatesSessions` is not false, so sessions report `code_revoked`. |
| Policy invalidation increments generation but bulk session revocation fails | Generation is incremented; old sessions fail with `policy_changed`. | No action needed; sessions are effectively invalid. |
| Blob outage | Public API returns `503 storage_unavailable`; health is degraded; console shows errors. | Restore storage. Clients fall back to offline authorization within policy limits. |
| Blob token rotated | Previous token stops working; requests fail with storage errors. | Update `BLOB_READ_WRITE_TOKEN` and redeploy/restart. |
| `AP_CODE_HASH_SECRET` changed | Existing codes can no longer be found by lookup; stored records are orphaned. | Restore the previous secret from your secret backup. Otherwise delete old code records and issue new codes. |
| `AP_SESSION_SECRET` changed | All admin sessions are invalid. | Sign in again. |
| Signing key lost | Cannot sign tokens; apps reject unknown/unsigned tokens. | Generate a new key, add its public key to apps, configure the server and redeploy. |
| Admin password lost | Cannot sign in. | Generate a new hash with the script, update `AP_ADMIN_PASSWORD_HASH`, redeploy. Existing sessions remain until expiry unless `AP_SESSION_SECRET` is also rotated. |
| Application archived by mistake | Public API returns `application_archived`. | **Applications -> Restore**. |

## Secret rotation

- **Admin password**: generate a new hash, update env, redeploy. Optionally rotate `AP_SESSION_SECRET` to force all admins out. Existing admin session records remain in Blob until expiry.
- **Blob token**: create a new token in Vercel, update env, redeploy, then revoke the old token.
- **Signing key**: follow [Deployment.md](Deployment.md#6-key-rotation).
- **Session/code secrets**: see recovery caveats above.

## Inspecting storage

Use Vercel's Blob dashboard or CLI with the project's token. Objects are JSON under `app-provision-kit/v1/`. Do not paste object contents that include digests or session records into chats or tickets. Never store plaintext codes in the Blob namespace.

## Known limitations

- Vercel Blob is not transactional; see [BlobStorage.md](BlobStorage.md#consistency-and-limitations).
- Single administrator account; no MFA, no role separation, no account recovery beyond env changes.
- Login rate limiting is per client IP, not per account.
- Offline devices do not learn about revocations until they reach the server.
- Client-side enforcement can be bypassed by a modified app; protect valuable resources server-side.
- Console lists load all records under a prefix and paginate in memory; very large collections increase read operations and latency.
- There is no delete-unrecoverable-records API in the console for applications, codes, devices or sessions; records are retained.
