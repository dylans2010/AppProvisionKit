# Sessions

A session is the server-side record of an authorization issued after a successful code redemption or policy evaluation. It is represented on the client by a signed compact JWS authorization token and stored in the Keychain.

## Creation

A session is created on successful redemption with:

- `sessionId` (`ap_ses_...`), `authorizationId` (`ap_aut_...`),
- application and environment,
- `codeId` (which code was redeemed),
- `installationId` and `deviceBound` (true when the code or policy requires device binding),
- `issuedAt`, `expiresAt` (`issuedAt + authorizationDurationSeconds ?? policy.sessionDurationSeconds`),
- `lastVerifiedAt`,
- `policyRevision` and `authorizationGeneration` at issue time,
- app version, build number, bundle identifier and optional account ID.

The signed token carries these claims and is signed with the active ES256 key (`kid` in the header). Expiry is embedded in the token and also kept in the Blob record.

## Verification (`POST /api/v1/sessions/verify`)

The server verifies the token signature and claims, loads the session, device, application and policy, and returns a status payload:

| Status | Meaning |
| --- | --- |
| `valid` | Session is active; returns a refreshed authorization token, session metadata, policy token and `revalidateAfterSeconds`. Marks `lastVerifiedAt`. |
| `revoked` | Session was revoked, application archived, device bound to another installation, provisioning disabled without keep-authorized, or account no longer allowed. |
| `expired` | Session expiry has passed. |
| `not_found` | Session record does not exist. |
| `device_revoked` | The installation was revoked by an administrator. |
| `maintenance` | Policy mode is maintenance. |
| `locked_down` | Policy mode is emergency lockdown. |
| `version_restricted` | Client app version or build is below the policy minimum. |
| `policy_changed` | Session authorization generation differs from the current policy generation. |
| `revalidation_required` | Policy requires revalidation and the session was issued under an older revision. |
| `code_revoked` | The code was revoked with session invalidation (default). |

Tampered, malformed or wrongly signed tokens are rejected with `401 invalid_token`. A context supplied with a token must match the token's application and environment and the session's installation.

Verification updates `lastVerifiedAt` and the device `lastSeenAt`. It does not extend expiry; use refresh for that.

## Refresh (`POST /api/v1/sessions/refresh`)

Refresh performs the same checks as verify, with these differences:

- If the session is not revoked, not device-revoked, not blocked by app/policy/code/generation/revalidation rules, and the policy allows renewal (`keepAuthorizedUsersAuthorized` or `allowNewAuthorizations` as applicable), it issues a new expiry from the current time (`now + sessionDurationSeconds`), updates the session, and returns `valid` plus a new token.
- If the session is expired and the policy disables keep-authorized or provisioning, refresh returns `expired` rather than renewing.
- When `keepAuthorizedUsersAuthorized` is false and `allowNewAuthorizations` is false, refresh returns `revoked` (`Session renewal is disabled.`).

Both verify and refresh return a fresh signed policy token when policy data is available so clients can cache the latest policy.

## Revocation

Sessions can be revoked by:

- the client (`POST /api/v1/sessions/revoke` with the token), recorded as `client_revoked`;
- an administrator revoking a single session (**Sessions -> Revoke**), recorded as `admin_revoked`;
- an administrator revoking a device (all sessions of the installation), recorded as `device_revoked`;
- an administrator revoking a code with session invalidation, recorded as `code_revoked`;
- a policy save with **Invalidate all existing sessions**, recorded as `policy_generation_changed` plus the generation increment.

Revocation is permanent for that session. Verification and refresh reject a revoked session with `revoked` (or the specific message for code/device revocation). A revoked token cannot be revived, even if an attacker kept a copy, because session state lives on the server.

Self-revocation is idempotent and does not require the session to be active. The endpoint returns `{ revoked: true, sessionId }`.

## Expiry and offline use

- Expired sessions do not pass verification (`expired`).
- Offline use is covered in [OfflineAuthorization.md](OfflineAuthorization.md). The client accepts a cached session only within policy limits and only while the cached signed policy is valid.
- `revalidationIntervalSeconds` controls how often the SDK contacts the server while the app is foregrounded.

## Policy changes

- Every policy save increments `revision`. Sessions keep working unless `requireSessionRevalidation` is true or the application/policy blocks them.
- `invalidateAllSessions` increments `authorizationGeneration`, revokes active sessions, and rejects older tokens with `policy_changed`.
- Revoking the code used to create a session only affects that session when the code was revoked with `invalidateSessions: true` (or after the code was revoked with invalidation).

## Administration

The console lists sessions per application and environment with search (ID, authorization ID, installation, code ID, version, build), status filter (`active`, `expired`, `revoked`, `stale`), and cursor pagination. Status is computed server-side:

- `revoked` when revoked,
- `expired` when `expiresAt` has passed,
- `active` otherwise.

The shared schema reserves `stale` for future use; it is not currently produced. Policy generation and revision effects are enforced at verification time (see the status table above), not by listing status. Only sessions with status `active` count in the overview's active session statistic.
