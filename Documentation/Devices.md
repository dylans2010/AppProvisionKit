# Devices

A device record represents one app installation for an application and environment. Installations are identified by an `installationId` generated and stored on the device by the SDK (Keychain). It is an identifier, not a hardware serial number or advertising identifier.

## Registration

`POST /api/v1/devices/register` with a public context and platform metadata:

```json
{
  "context": {
    "applicationId": "ap_app_...",
    "environment": "production",
    "bundleIdentifier": "com.example.app",
    "appVersion": "1.0.0",
    "buildNumber": "1",
    "sdkVersion": "1.0.0",
    "installationId": "install_12345678",
    "accountId": "optional-account"
  },
  "platform": "iOS",
  "osVersion": "19.2"
}
```

The server validates the context (identifier formats, environment, application archive state, environment configured), creates or updates the device record and returns:

```json
{ "deviceId": "ap_dev_...", "authorized": false, "revoked": false, "authorizedAt": null, "lastVerifiedAt": "..." }
```

`installationId` must be 8..100 characters from `A-Z a-z 0-9 _ -`. The SDK registers on initialization when `registersDeviceOnInitialize` is true, using the platform and OS version it can report.

## Authorization

Devices become authorized when an access code redemption succeeds (`markAuthorized`). A device record is also created on first redemption if registration did not run. `authorizedAt` is set when authorization first happens; `codeId` records the code that authorized the installation.

The device record tracks `lastSeenAt`, updated on redemption and successful session verification, and carries the app version/build observed.

## Revocation

`POST /api/v1/admin/applications/{id}/devices/{installationId}/revoke?environment=...`:

- Marks the device revoked and sets `revokedAt`.
- Revokes all sessions of that installation (`device_revoked`) and returns `{ device, revokedSessions }`.
- Writes an audit event `device.revoked`.

After revocation:

- Redemption from that installation is rejected with `403 device_revoked`.
- Session verification and refresh return `device_revoked` or `revoked`.
- There is no un-revoke action in the console or API. A user with a revoked installation must use a new installation identity (for example after reinstalling the app) and authorize again.

## Device binding

`deviceBindingRequired` on the policy (or on a code) controls whether a session is bound to the installation that redeemed it:

- When bound, verification and refresh reject the token if the token's or context's installation ID differs from the session's installation ID.
- When not bound, possession of a valid token is sufficient until expiry or revocation. Binding is recommended whenever codes may be shared.

Revoking a device always blocks sessions that belong to that installation, regardless of binding.

## Listing

The admin devices endpoint supports:

- `search`: installation ID, platform, OS version, app version, build, code ID;
- `status`: `authorized` (authorized and not revoked), `unauthorized` (not authorized and not revoked), `revoked`;
- `limit` (1..200, default 50) and `cursor`;
- environment query parameter.

The console **Devices** page exposes these filters and a revoke action with confirmation. The confirmation states that revocation cannot be undone from the console.

## Privacy

- The device record contains no contact information, location, hardware identifiers or user content.
- `installationId`, platform, OS version, app version, build number, account ID (only if the app supplies one), timestamps and the authorizing code ID are stored.
- The public API never returns device lists or other installations' data.
- Data lives under `applications/{applicationId}/environments/{environment}/devices/{installationId}.json` in Vercel Blob and stays until removed by storage administration. The console has no delete-record action.
