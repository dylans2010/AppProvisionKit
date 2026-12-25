# Maintenance and Emergency Controls

Maintenance policies temporarily restrict access with an explanatory message. Emergency policies provide immediate lockdown levers: invalidate authorizations, suspend new code redemptions, and suspend access requests.

**Offline clients cannot receive immediate remote revocation or maintenance updates.** Enforced changes apply when a client next receives a verified snapshot/policy or refreshes a session. See [OfflineAuthorization.md](OfflineAuthorization.md).

## Maintenance policies

`MaintenancePolicyRecord` / `APMaintenancePolicy`:

- `name`, `reason`, `message`, `supportURL` (http/https).
- `environments` (a policy can apply to several environments of an application; records are stored per environment).
- `platforms` (lowercased; empty = all platforms), `channelKeys`, `versions`.
- `startsAt`, `expectedEndAt` — scheduled window (time-based; no worker required).
- `restrictedAccess` with `allowedProfileIds` and `allowedInstallationIds` — maintenance mode that still allows listed installations/profiles.
- `enabled`.

`APMaintenanceManager` evaluates `APMaintenanceState`: `active`, `message`, `reason`, `supportURL`, `expectedEndAt`, `restrictedAccess`, `emergency`. When active, the SDK moves to `.maintenance` access state with the configured message. The SDK provides no UI; your app displays the message, support link, and expected end.

## Emergency policies

One emergency record per application/environment (`maintenance` record with id `emergency`):

- `revokeAuthorizations` — invalidates all authorizations: increments policy authorization generation, revokes active sessions (`revokedSessions` count returned), records `revocationCutoffAt`, emits `authorization.revoked`.
- `suspendRedemptions` — new code redemptions fail with `423 redemptions_suspended`.
- `suspendAccessRequests` — new access requests fail with `423 access_requests_suspended`.
- `reason`.

Setting an emergency policy requires `confirm: true` when `sensitiveOperationConfirmation` is enabled (default) and the `admin`/`owner` role. Clearing (`DELETE`) also requires confirmation and restores normal operation; previously revoked sessions stay revoked.

The SDK's `APEmergencyAccessController` reflects the policy from verified snapshots and can evaluate `shouldRevokeAuthorization(issuedAt:revocationCutoff:)`. Snapshots verify the emergency cut-off: sessions issued before `revocationCutoffAt` are rejected as revoked.

## Evaluation

Server `evaluateMaintenance` considers enabled policies whose environment applies and whose `startsAt`/`expectedEndAt` window contains now, then checks platform, version, channel, and restricted access (allowed profiles/installations). If any applicable policy restricts access and the caller is not allowed, maintenance is active. Emergency cut-offs are checked independently during session verification, snapshot authorization, and redemption.

## Console

**Application Control → Maintenance** (`/maintenance`):

- Create, edit, enable/disable, and delete maintenance policies (scope, window, platforms, channels, versions, restricted access allowlists, support URL).
- Preview live state (`GET maintenance/state?environment=&platform=&installationId=&appVersion=`).
- **Emergency controls** card with strong warnings: enable/clear with explicit confirmation. The UI states that offline clients do not receive immediate revocation.

API (environment-scoped under `/api/v1/admin/apps/{applicationId}/maintenance?environment=`):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `maintenance` | List policies. |
| `POST` | `maintenance` | Create policy. |
| `PUT/PATCH` | `maintenance/{policyId}` | Update policy. |
| `DELETE` | `maintenance/{policyId}` | Delete policy. |
| `GET` | `maintenance/state` | Evaluate for optional context query. |
| `POST` | `maintenance/emergency` | Set emergency policy `{ confirm: true, revokeAuthorizations?, suspendRedemptions?, suspendAccessRequests?, reason? }`. |
| `DELETE` | `maintenance/emergency` | Clear emergency policy `{ confirm: true }`. |

Audit/webhook events: `maintenance.started`, `maintenance.ended`, `authorization.revoked`. Redemptions during maintenance return `423 maintenance` unless allowed.

## Swift API

```swift
let maintenance = await manager.provision.maintenance.state
if maintenance.active {
    showMaintenanceScreen(message: maintenance.message ?? "Temporarily unavailable",
                          supportURL: maintenance.supportURL,
                          expectedEnd: maintenance.expectedEndAt)
}
let isActive = await manager.provision.maintenance.isActive
let emergency = await manager.provision.maintenance.emergencyController
if emergency.revokesAuthorizations {
    // React to the verified emergency policy.
}
```

`APMaintenanceManager` exposes `state`, `isActive`, `emergencyController`, `configure(policies:)`, `evaluateLocal(context:profileIDs:)`, and `refresh()`. `APEmergencyPolicy`, `APEmergencyAccessController`, `APMaintenancePolicy`, `APMaintenanceState`.

## Security notes

- Maintenance limits feature use and new authorizations; it is enforced by the SDK from verified signed state and by the server on session verify/refresh/snapshot/redemption.
- An offline app continues to operate on its verified cached state until it reaches the server or its offline window expires.
- Emergency revocation is permanent for already-issued sessions; users must re-authorize after the emergency is cleared.

Related: [Sessions.md](Sessions.md), [OfflineAuthorization.md](OfflineAuthorization.md), [InfrastructureLimitations.md](InfrastructureLimitations.md), [ScheduledOperations.md](ScheduledOperations.md).
