# Universal Access Codes

A universal access code authorizes **multiple explicitly selected applications and environments** with a single plaintext value. It never authorizes an application that was not explicitly listed.

## How it works

`POST /api/v1/admin/apps/{applicationId}/codes/universal` with:

```json
{
  "targets": [
    { "applicationId": "ap_app_a", "environment": "production" },
    { "applicationId": "ap_app_b", "environment": "production" }
  ],
  "mode": "generate",
  "count": 1,
  "generator": {
    "prefix": "UNI", "suffix": "", "randomLength": 12,
    "uppercase": true, "lowercase": false, "numbers": true, "symbols": false,
    "customAlphabet": "", "separator": "-", "groupSize": 4,
    "caseSensitive": false, "excludeAmbiguous": true
  },
  "label": "Partner launch"
}
```

- `targets` is a non-empty list of 1–25 `{ applicationId, environment }` entries (no duplicates). An application-scoped route is used for the call; the target list defines the code's scope.
- Optional entitlement fields (`capabilityGrants`, `capabilityDenies`, `profileIds`, `groupIds`, `expiresAt`, `activationAt`, `maxRedemptions`, `deviceBindingRequired`, `authorizationDurationSeconds`, `dependencies`, `upgradePolicy`) apply to **every** target code record. References are validated per target (for example, a profile ID must exist in each target application; otherwise creation fails and the partial records are rolled back best-effort).
- For `mode: "generate"`, the server generates a plaintext **once** and creates a `source: "custom"` code record with that exact value in each target. For `mode: "custom"`, supply `code` (validated custom code rules).
- The response returns `{ codes: CodeView[], plaintexts: string[], targets, notices }`. `plaintexts` contains the single shared value (normalized for case sensitivity) exactly once. `codes` contains one view per target, each with `scope: { applicationIds, environments }`.

## Scope enforcement

- Each target's code record has its own lookup hash (application/environment-scoped) and stores `scope.applicationIds` and `scope.environments`.
- On redemption, the server confirms the scope includes the redeeming application and environment; otherwise it records an `invalid_application_scope` security event and returns `403 invalid_scope`.
- A code presented to an application that was **not** in `targets` is simply not found there (`401 invalid_code`). There is no implicit cross-application authorization.
- Each redemption produces a session and authorization token bound to the redeeming application and environment (`applicationID`, `environment`, `installationID` are in the signed claims).

## Console

**Provisioning → Code Templates** (`/code-templates`) contains the **Universal Access Codes** card: pick multiple target application/environment pairs (from your registered applications), choose custom or generated mode, optional label and entitlements, then create. Newly generated plaintext codes are shown once with copy buttons, per-code target badges, and locally rendered QR codes.

## Swift relationship

Universal codes are redeemed with the normal `redeemCode(_:)` flow using the code value. The SDK only ever sees one application's authorization. `APCodeScope` models the scope for local validation:

```swift
let scope = APCodeScope(applicationIds: ["ap_app_a", "ap_app_b"], environments: [.production])
if scope.allows(applicationID: "ap_app_a", environment: .production) { /* allowed */ }
```

## Limitations

- Universal creation spans multiple records; there is no multi-record transaction. If a later target fails, records already created for earlier targets are deleted best-effort. If rollback itself fails, the error reports it and leftovers are visible in each application's code list for manual cleanup.
- Creating a universal code requires an administrator with `operator` role or higher and a CSRF header. The same validation and capability reference checks as normal codes apply.
- A universal code's plaintext is never stored or recoverable; the creation response is the only time it is shown.

Related: [AdvancedAccessCodes.md](AdvancedAccessCodes.md), [StorageArchitecture.md](StorageArchitecture.md), [Capabilities.md](Capabilities.md).
