# Offline Authorization

Offline authorization lets an already authorized user continue using the app while the provisioning server is unreachable, within limits chosen by the administrator. It never grants access to an installation that has not been authorized.

## How it works

The SDK stores two signed artifacts from the server in the Keychain:

1. The last verified policy token (compact JWS, expires 7 days after issue).
2. The authorization session token (compact JWS, expires at the session's `expiresAt`).

When the network is unavailable, the SDK evaluates:

- the cached policy is signature-valid and unexpired;
- the cached authorization is signature-valid, belongs to this application/environment/installation, and is not past its expiry;
- policy `allowOfflineAuthorization` is true and configuration `offlineAuthorizationEnabled` is true;
- the offline window has not passed. The window is the smaller of:
  - policy `maximumOfflineAuthorizationDurationSeconds`,
  - configuration `maximumOfflineDurationOverride` when set,
  - time since the last successful server verification (or since issue when never verified),
  - the policy token expiry and session expiry.

While those hold, the state is `.authorized` with `summary.isOfflineAuthorized == true` and `provisioningState.hasStoredAuthorization == true`. Otherwise the state becomes `.offlineRestricted` when the network blocked verification, or a more specific state such as `.authorizationExpired`, `.authorizationRevoked`, `.maintenance` or `.versionRestricted` when the cached policy or session establishes it locally.

The offline window is measured from the last successful verification time recorded by the SDK (`lastVerifiedAt`), so repeated offline launches do not reset it.

## Administrator controls

| Policy setting | Offline effect |
| --- | --- |
| `allowOfflineAuthorization: false` | No offline authorization. Server unreachable means `.offlineRestricted` (unless the policy is `public`, which evaluates to `.unrestricted` from the cached signed policy). |
| `maximumOfflineAuthorizationDurationSeconds: 0` | No offline window. Same as disabling. |
| `maximumOfflineAuthorizationDurationSeconds: 86400` (default) | Up to 24 hours since last verification. |
| `mode: maintenance` or `emergency_lockdown` in the cached policy | Client shows maintenance/lockdown immediately from the signed cached policy, even offline. |
| `minimumAppVersion` / `minimumBuildNumber` | Enforced locally from the cached policy. |
| `private` / `allowNewAuthorizations: false` | Existing valid sessions continue offline within the window. |

## What offline mode cannot do

- It cannot detect a revocation made while the device is offline. An administrator who revokes an installation, session, code or policy assumes the device may retain access until it next reaches the server and the offline window ends.
- It cannot extend a session. Expired sessions are not usable offline.
- It cannot create a new authorization from a cached code. Plaintext codes are never stored by the SDK; redemption requires the server.
- It cannot override a shorter policy token expiry.

## Minimizing offline exposure

- Set `maximumOfflineAuthorizationDurationSeconds` to the shortest acceptable window (for example 3600 seconds) for high-value access.
- Use `deviceBindingRequired: true` and limited `maxRedemptions` so leaked codes have limited reach.
- To invalidate quickly, increment the authorization generation (**Invalidate all existing sessions**). Devices learn about it at next contact; pair this with a short offline window when immediate cut-off matters.
- Add a client-side foreground `refreshAccess()` call so devices re-check promptly after reconnecting.
- Remember that a modified client can ignore SDK offline rules. Protect sensitive server resources separately.

## Diagnostics

`APHealthStatus` and `APAccessSummary` expose `isOfflineAuthorized`, `lastVerifiedAt` and `authorizationExpiresAt` so your UI can show "Offline - last verified ..." without revealing tokens.
