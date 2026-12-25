# Access Policies

Each application environment has one policy record. A policy controls access mode, version requirements, authorization durations, offline behavior, device binding and messages. Every save increments `revision`. Incrementing `authorizationGeneration` invalidates previously issued sessions.

## Policy modes

| Mode | Server behavior | SDK behavior |
| --- | --- | --- |
| `public` | No code required for access; redemptions still accepted when allowed. | Evaluates to unrestricted. |
| `access_code_required` | Access code required for new authorizations. | Requires valid authorization or a code. |
| `authorized_devices_only` | Only installations with an authorized device record and valid session. | Requires authorization; device authorization is enforced. |
| `account_restricted` | When `allowedAccountIds` is non-empty, the supplied account ID must be in the list. | Account restriction evaluated against the configured identity. |
| `maintenance` | Blocks redemption (HTTP 423) and reports maintenance for verification/refresh. | Evaluates to maintenance with the maintenance message. |
| `version_restricted` | Version/build minimums still apply; codes can authorize supported versions. | Evaluates version requirements. |
| `private` | Existing authorized users keep access; new code redemptions are rejected (HTTP 403 `redemptions_disabled`). | Requires an existing authorization; no new redemption. |
| `emergency_lockdown` | Blocks redemption (HTTP 423) and verification/refresh. | Evaluates to lockdown. |

`provisioningEnabled` on the application and on the policy are combined: effective provisioning is enabled only when both are true.

## Policy fields

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `mode` | mode string | `access_code_required` | Access mode above. |
| `provisioningEnabled` | boolean | `true` | Master switch for new provisioning. |
| `keepAuthorizedUsersAuthorized` | boolean | `true` | Existing authorizations stay valid when provisioning is off or codes change; also allows an already-redeemed installation to re-redeem. |
| `allowNewAuthorizations` | boolean | `true` | When false, new redemptions and session renewals are rejected. |
| `requireSessionRevalidation` | boolean | `false` | When true, a session issued under an older policy revision must be renewed with a code after any policy update. |
| `minimumAppVersion` | string or null | `null` | Dotted numeric minimum, for example `2.0.0`. |
| `minimumBuildNumber` | string or null | `null` | Numeric minimum build. |
| `maximumOfflineAuthorizationDurationSeconds` | integer 0..2592000 | `86400` | How long an offline authorization may remain usable. 0 disables offline time. |
| `allowOfflineAuthorization` | boolean | `true` | Whether offline authorization is permitted when the network is unavailable. |
| `sessionDurationSeconds` | integer 60..315360000 | `2592000` | Default session lifetime. A code can override it. |
| `revalidationIntervalSeconds` | integer 1..31536000 | `3600` | How long the SDK may reuse a verified session before checking again. |
| `deviceBindingRequired` | boolean | `true` | Binds authorization to the installation that redeemed it. A code can override it. |
| `allowedAccountIds` | string array (max 500) | `[]` | Account identifiers allowed in `account_restricted` mode. Empty means no account restriction. |
| `customMessage` | string (max 500) | `""` | Message shown with an authorized state. |
| `maintenanceMessage` | string (max 500) | `""` | Message shown in maintenance or lockdown. |

## Revision and generation

- `revision` starts at 1 and increments on every policy update. Sessions store the revision they were issued under.
- `authorizationGeneration` starts at 1 and increments when the admin chooses **Invalidate all existing sessions** on save. The server revokes active sessions for the environment and rejects sessions with an older generation with `policy_changed`.

Typical admin actions:

| Goal | Change |
| --- | --- |
| Change the message shown to authorized users | Update `customMessage` (revision increments, sessions stay valid unless revalidation is required). |
| Raise the minimum version | Update `minimumAppVersion` / `minimumBuildNumber`. Older clients move to version restricted on next verification. |
| Temporarily block new users but keep existing users | `mode: private` or `allowNewAuthorizations: false`. |
| Take the app down for everyone | `mode: maintenance` with `maintenanceMessage`. |
| Emergency stop | `mode: emergency_lockdown`. |
| Force every device to re-enter a code | Save with `invalidateAllSessions: true`. |
| Require a new code after every policy change | `requireSessionRevalidation: true`. |

## Validation rules

- Mode must be one of the eight modes.
- Booleans must be real booleans.
- Version strings must match dotted numeric form.
- `allowedAccountIds` entries are trimmed, non-empty, at most 128 characters; duplicates are removed.
- `sessionDurationSeconds`, `revalidationIntervalSeconds`, offline duration and duration fields must be integers within the ranges above.
- Messages are limited to 500 characters.

## Evaluation in the SDK

`APPolicyEvaluator` is pure and side-effect free. It takes the verified policy, app version/build, current time and local facts and returns an `APPolicyEvaluation`:

- outcome: `unrestricted`, `requiresAuthorization`, `maintenance(message)`, `lockedDown(message)`, `versionRestricted` or `accountRestricted`,
- whether authorization is required and whether new/offline authorization is allowed,
- effective offline duration, session duration, revalidation interval, device binding and keep-authorized behavior.

Policies fetched from the server are verified as signed tokens before use. A cached policy is usable while its signature and expiry are valid. The server is authoritative; the SDK never loosens a policy based on local state.
