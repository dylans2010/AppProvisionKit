# Application Snapshots

An application snapshot is a single, signed, coherent view of the state an app needs to operate: policy summary, authorization state, capabilities, assigned profiles and groups, feature flag values, remote configuration values, release channel, update policy, maintenance state, active announcements, snapshot revision, and server timestamps.

The console builds it in one request (`GET /api/v1/snapshot` or `POST /api/v1/admin/apps/{id}/snapshot/preview` for administrators), so clients do not make one request per flag or configuration value.

## Types (Swift)

- `APApplicationSnapshot` — `typ: "ap-snapshot"`, `applicationID`, `environment`, `issuedAt`, `expiresAt`, `snapshotRevision`, `publicState`, `authorized` (optional).
- `APSnapshotPublicState` — `application` (id/name/bundle), `environment`, `serverTime`, `policy` (`APSnapshotPolicy`), `policyToken`, `capabilitiesKnown`, `maintenance`, `announcements`, `release`, `update`, `features`, `configuration`, `authorizationError`.
- `APSnapshotAuthorizedState` — `authorization` (`APSnapshotAuthorization`), `capabilities` map (`APCapabilityStatus`), `activeCapabilities`, `profiles` (`APSnapshotProfileRef`), `groups` (`APSnapshotGroupRef`), `features`, `configuration`, `release`, `update`, `maintenance`, `announcements`.
- `APSnapshotRevision` — compares/validates revision strings (`sha256` prefix computed by the server over payload content).
- `APSnapshotEnvelope` — `{ snapshotToken, snapshotRevision, issuedAt, expiresAt, snapshot }` as returned by the API.
- `APScheduler`-independent validation: `APSnapshotValidator` verifies the `snapshotToken` using pinned trusted keys.
- `APApplicationStateManager` — atomically stores and publishes the last verified snapshot; also used for the Keychain-cached offline snapshot.

## API

```http
GET /api/v1/snapshot?applicationId=ap_app_...&environment=production&installationId=...&platform=iOS&appVersion=1.4.0&buildNumber=140&channel=beta
Authorization: Bearer <authorizationToken>   # optional
```

Response:

```json
{
  "snapshotToken": "<ES256 JWS, typ ap-snapshot>",
  "snapshotRevision": "9f2c...",
  "issuedAt": 1772368800,
  "expiresAt": 1772369100,
  "snapshot": {
    "typ": "ap-snapshot",
    "applicationID": "ap_app_...",
    "environment": "production",
    "issuedAt": 1772368800,
    "expiresAt": 1772369100,
    "snapshotRevision": "9f2c...",
    "public": { "application": {}, "policy": {}, "maintenance": {}, "announcements": [], "release": {}, "update": {}, "features": {}, "configuration": {} },
    "authorized": null
  }
}
```

- `snapshotToken` is a compact JWS signed with the server ES256 signing key (`kid` identifies the key), 300-second lifetime. Its payload is the snapshot (`typ: "ap-snapshot"`).
- **Public vs authorized separation:** `public` is safe for unauthenticated clients (no entitlements, anonymous evaluation). `authorized` is present only when a valid, unrevoked, unexpired `Authorization: Bearer <authorizationToken>` for the same application/environment/installation is supplied. Without a valid token, `authorized` is `null` and `public.authorizationError` may carry a reason (`invalid_token`, `expired`, `revoked`, `device_mismatch`, `device_revoked`, `policy_changed`, `invalid_application_scope`).
- The authorized section is generated only for verified server-side sessions; the SDK never uses client-supplied entitlements.
- Rollout observations are recorded when an authorized snapshot evaluates flags referencing rollouts (advisory only).

Public section endpoints return the same evaluated data for one section with the same token: `GET /api/v1/features`, `/api/v1/configuration`, `/api/v1/releases/current`, `/api/v1/updates`, `/api/v1/announcements` (all accept the same query parameters and optional Bearer token).

## Verification and publication in the SDK

`manager.initialize()`, `redeemCode(_:)`, and `refreshAccess()` fetch and verify the snapshot (in addition to the existing policy/session flows). `APApplicationStateManager.applyVerified` checks:

1. `snapshotToken` signature with trusted keys, header `kid`, `typ == "ap-snapshot"`.
2. `applicationID` and `environment` match the configuration.
3. `issuedAt`/`expiresAt` window (token not expired, not issued implausibly far in the future).
4. Payload fields decode and `snapshotRevision` matches the payload.
5. **Stale/revocation monotonic guard:** a snapshot that is older than the last verified revocation timestamp or has a lower generation/issuedAt than already-verified state cannot override it. Newer verified revocations, emergency cutoffs, and security timestamps always win. A snapshot with `authorized == null` or an authorization error for a previously authorized installation revokes local authorization when the reason indicates revocation/expiry.

On success the whole snapshot is **published atomically** to subsystem managers (features, configuration, capabilities, profiles, groups, releases, updates, maintenance, announcements), events are emitted (`.snapshotUpdated`, `.featureFlagsUpdated`, `.remoteConfigurationUpdated`, `.capabilitiesChanged`, etc.), and the verified snapshot is cached in secure storage for offline starts if policy permits.

```swift
let state = await manager.provision.state
if let snapshot = await state.currentSnapshot {
    let revision = snapshot.snapshotRevision
    let features = snapshot.publicState.features
    let capabilities = snapshot.authorized?.activeCapabilities ?? []
    _ = (revision, features, capabilities)
}
```

## Console

- **System Health** and **SDK Integration** show signing key status and the generated configuration; administrators can preview a signed snapshot via `POST /api/v1/admin/apps/{id}/snapshot/preview` with `{ environment, installationId, platform?, appVersion?, buildNumber?, accountId?, channel?, authorizationToken? }` (returns `{ snapshotToken, payload }`). The same check exists on the app router as `POST .../snapshot/preview`.
- Preview output includes private evaluation details for debugging; it is available only to authenticated administrators and is not a public endpoint.

## Consistency and limitations

- The snapshot is a point-in-time composition across multiple Blob records. There are no cross-record transactions: a concurrent admin change may appear in the next snapshot rather than this one. The signed `snapshotRevision` identifies exactly what was evaluated.
- Snapshots expire after 300 seconds; clients refresh on their own schedule. A stale cached snapshot is used offline only while the policy and offline window allow, and never overrides a newer verified revocation. See [OfflineAuthorization.md](OfflineAuthorization.md).
- Do not put private administrative records in snapshots. Only evaluated public/authorized sections are included.

Related: [EventObservation.md](EventObservation.md), [OfflineAuthorization.md](OfflineAuthorization.md), [FeatureFlags.md](FeatureFlags.md), [RemoteConfiguration.md](RemoteConfiguration.md).
