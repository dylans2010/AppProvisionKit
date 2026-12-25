# Access Codes

Access codes authorize an installation under `access_code_required` and related modes. The console can generate random codes with configurable formatting or register custom code values.

## Storage and secrecy

- A code is never stored in plaintext. The record stores:
  - a keyed lookup index: `HMAC-SHA256(AP_CODE_HASH_SECRET, "code-index:v1:<applicationId>:<environment>:<normalizedCode>")`, used as the Blob file name;
  - a salted scrypt digest of the normalized code inside the record (algorithm `scrypt`);
  - a short display hint such as `AP…9K`, the prefix/suffix, label and metadata.
- Admin responses (`CodeView`) never include the digest or plaintext. The audit log records actions, not code values.
- Plaintext codes are returned exactly once from the creation response and shown in the console's one-time panel. Dismissing the panel or losing the response means the plaintext cannot be recovered; create new codes instead.
- Each code lookup reads by keyed hash and then verifies the scrypt digest in constant time. The same plaintext cannot exist twice in one application/environment scope (`409 duplicate_code`).

## Generated codes

The generator options are shared by the console UI, the server validator and the admin API.

| Option | Range / default | Notes |
| --- | --- | --- |
| `prefix` | 0..32 printable ASCII, default `APP` | Placed before the random part. |
| `suffix` | 0..32 printable ASCII, default empty | Placed after the random part. |
| `randomLength` | 4..256, default 12 | Random characters from the effective alphabet. |
| `uppercase` / `lowercase` / `numbers` / `symbols` | booleans | Character sets. Lowercase requires `caseSensitive`. |
| `customAlphabet` | string | Overrides the selected character sets when non-empty. Duplicate characters collapse. |
| `excludeAmbiguous` | boolean, default true | Removes `0 O o 1 l I | \`` from the alphabet. |
| `separator` | empty or one non-whitespace character | Inserted between groups of the random part. |
| `groupSize` | 0..64; 0 disables grouping | Default 4. |
| `caseSensitive` | boolean, default false | Case-insensitive codes are uppercased before storage and lookup. |
| `count` | 1..200, default 1 | Number of codes per request. |

Validation rules:

- Total formatted length must be at most 256 characters.
- The effective alphabet needs at least two characters.
- Randomness must be at least 24 bits of entropy; below 48 bits produces a warning. Entropy is `randomLength × log2(alphabet size)`.
- Lowercase letters without case sensitivity are rejected.
- Prefix, suffix, separator and custom alphabet must be printable ASCII without spaces or control characters.
- The generator uses a cryptographically secure RNG (`crypto.randomInt`). Collisions are retried up to six times per code; persistent collision returns `409`.
- The console's format preview is a deterministic sample for layout only. It is never a real code.

## Custom codes

- Length 10..128 characters, printable ASCII 33..126, no whitespace.
- At least four distinct characters.
- Case-insensitive custom codes must be entered in uppercase (or enable case sensitivity).
- `source` is stored as `custom`; prefix and suffix are empty for custom codes.

## Metadata

All codes can carry:

| Field | Notes |
| --- | --- |
| `label` | Up to 100 characters. |
| `notes` | Up to 1000 characters. |
| `activationAt` | ISO date; code is `scheduled` until then. |
| `expiresAt` | ISO date; must be after activation; code is `expired` at or after this time. |
| `maxRedemptions` | 1..1,000,000 or null (unlimited). Cannot be lowered below the current redemption count. |
| `deviceBindingRequired` | `true`, `false` or `null` (policy default). |
| `authorizationDurationSeconds` | 60..315,360,000 or null (policy default). |

## Effective status

`effectiveStatus` is computed from stored status and time:

1. `revoked` if revoked (permanent).
2. `disabled` if disabled.
3. `expired` if `expiresAt` has passed.
4. `scheduled` if `activationAt` is in the future.
5. `active` otherwise.

Revoked codes cannot be modified or re-enabled. Expired codes cannot be re-enabled; create or extend a code before expiry. Disabling a code blocks new redemptions but does not revoke existing sessions; revoke the code with session invalidation if needed.

## Redemption lifecycle

`POST /api/v1/codes/redeem` with context, code and idempotency key:

1. Rate limits per client IP (30 per 5 minutes) and per installation (20 per 10 minutes). Excess returns `429 rate_limited`.
2. Checks application existence, archive state, environment policy and device revocation.
3. Applies policy gates: provisioning enabled, maintenance/lockdown (423), private mode, new authorizations allowed, version/build minimums, account restriction.
4. Looks up the code by keyed hash and verifies its scrypt digest. Missing or mismatched codes return `401 invalid_code`.
5. Atomically updates the code record with an ETag conditional write:
   - if the idempotency key already exists, returns that session (no new redemption count); the recorded session must still exist and belong to the same installation, otherwise `409 idempotency_conflict`;
   - rejects revoked, disabled, not-yet-active, expired and over-limit codes;
   - otherwise increments `redemptionCount`, adds the installation to `redeemedBy` and records the idempotency entry (last 20 keys kept).
6. Creates the session, marks the device authorized and writes an audit event.
7. Returns a signed authorization token, session metadata and a fresh policy token.

Redemption limits are atomic under concurrent requests because increments use ETag conditional writes on the code record with retry. If step 6 fails after the claim in step 5, the claimed slot is not rolled back. This fails closed: a slot can be lost but the limit is never exceeded.

## Code limits

- Default listing returns up to 50 codes (admin API accepts `limit` 1..200) with cursor pagination.
- `search` matches ID, label, prefix, suffix, hint, status and notes. It cannot match the hidden code value.
- Sorting: `newest`, `oldest`, `label`, `redemptions`.

## Revocation

`POST /api/v1/admin/applications/{id}/codes/{codeID}/revoke?environment=...` with `{ "invalidateSessions": true | false }`:

- Always marks the code revoked permanently.
- When `invalidateSessions` is true, active sessions created from that code are revoked and verification reports `code_revoked`.
- When false, sessions stay valid until expiry or another revocation, and verification allows them (the code record's `revocationInvalidatesSessions` flag is false). Existing behavior is explicit per code.
- Revoking an already revoked code is idempotent (`alreadyRevoked: true`).
- Audit details include the choice and the number of revoked sessions.
