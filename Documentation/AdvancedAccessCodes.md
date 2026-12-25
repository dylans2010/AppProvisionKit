# Advanced Access Codes

The original code generator and redemption flow are unchanged. This page covers the extensions: templates, campaigns, universal codes, upgrades, dependencies, rotation, QR codes, provisioning links, and exports.

Related: [AccessCodes.md](AccessCodes.md), [CodeTemplates.md](CodeTemplates.md), [CodeCampaigns.md](CodeCampaigns.md), [UniversalAccessCodes.md](UniversalAccessCodes.md), [APIReference.md](APIReference.md).

## Code records

`CodeRecord` gained optional fields (all additive, existing records remain valid):

- `profileIds`, `capabilityGrants`, `capabilityDenies`, `groupIds` — entitlements stored on the code when redeemed.
- `templateId`, `campaignId` — provenance.
- `scope` — `{ applicationIds, environments }` for universal codes.
- `dependencies` — `APCodeDependency[]`.
- `upgradePolicy` — `{ mode, replaceProfileIds? }`.
- `rotation` — set on the old code after rotation (`replacedByCodeId`, `transitionEndsAt`, `immediate`, `rotatedAt`).

`CodeView` exposes these in admin responses (digests and plaintext never appear).

## Code Upgrades

A code can be redeemed by an installation that already has an active authorization. `mergeEntitlements` merges the new code's entitlements into the existing session entitlements deterministically:

| `upgradePolicy.mode` | Behavior |
| --- | --- |
| `additive` (default) | Union of capability grants, denies, profiles, and groups. New denies always win. |
| `replace` | Replaces capability grants and profiles with the new code's values (`replaceProfileIds` optionally narrows profiles); denies are still unioned and always win. |
| `reject` | Redemption returns `409 code_upgrade_rejected` when an active authorization already exists. |

Dependencies are checked before merge; invalid combinations cannot escalate privileges because explicit denies are always unioned after the merge. The upgraded session is returned by the redeem call. The old session token remains valid according to its own expiry unless you invalidate it; use `replace`/reject policies when you do not want additive accumulation.

```swift
// Swift-side models (for local validation and diagnostics)
let policy = APCodeUpgradePolicy(mode: .additive)
let merged = try policy.merge(existing: current, incoming: fromNewCode, isExistingAuthorization: true)
```

Types: `APCodeUpgradePolicy`, `APCodeUpgradeMode` (`additive`, `replace`, `reject`), `APCodeEntitlements`, `APCodeUpgradeError`.

## Code Dependencies

`APCodeDependency` types (server-validated before redemption):

- `existing_authorization` — installation already has an active authorization.
- `existing_capability` (`targetId` = capability key) — active authorization includes the capability.
- `existing_group` (`targetId` = group ID) — installation is an active member.
- `existing_profile` (`targetId` = profile ID) — profile is assigned to the active authorization.

Failure returns `403 code_dependency_not_met`. Dependencies are evaluated server-side only.

## Code Rotation

`POST /api/v1/admin/apps/{id}/codes/{codeId}/rotate?environment=` with:

- `{ "immediate": true }` — the old code is disabled at once.
- `{ "transitionSeconds": 86400 }` (default 86400 when not immediate; max 2,592,000) — the old code stays valid until `transitionEndsAt`; afterwards redemption returns `403 code_disabled`.

Rotation generates a fresh code with the same metadata/entitlements, records `rotation` on the old record, and returns `{ code, plaintext, replacedCode }`. **Previously stored plaintext is never exposed.** The response's `plaintext` is the only time the new value is shown. Audit `code.rotated` and security event `code_rotation` are recorded.

Swift model: `APCodeRotationPolicy(immediate:transitionPeriodSeconds:)` with `validationErrors()` and `isOldCodeDisabled(rotatedAt:now:)`.

## QR Codes

- **Console (browser):** newly generated plaintext codes get a QR rendered **locally** by a pure TypeScript encoder (`Console/lib/qr.ts`) — no external QR service is called.
- **Swift (Apple platforms):** `APAccessCodeQR` generates a QR image using CoreImage (`#if canImport(CoreImage)`), locally. There is **no QR scanner** in the package.

```swift
#if canImport(CoreImage)
if let png = APAccessCodeQR.pngData(for: "APP-XXXX-XXXX-XXXX", scale: 8) {
    // Present the QR image with your own UI.
}
#endif
```

Only render QR codes for fresh plaintext values you are about to deliver. Never send codes to external QR generators.

## Provisioning Links

`APProvisioningLink` parses and validates developer-defined provisioning URLs and deep-link payloads as **untrusted input**:

```swift
let link = try APProvisioningLink.parse("https://provision.example.com/redeem?ref=shortlived_ref&campaign=cmp_1")
let reference = link.reference
```

Rules enforced by `APProvisioningLink.parse`:

- HTTPS (or a scheme you explicitly allow via `allowedSchemes`; optional `allowedHosts` allowlist).
- No embedded credentials, no control characters, length and parameter limits.
- Sensitive parameters (codes, tokens, secrets, signatures, passwords) are rejected in URLs.
- The SDK never registers application URL schemes. If you want deep links, you register the scheme in your app and treat incoming URLs as untrusted.
- Prefer short-lived redemption references rather than long-lived codes in query strings, browser history, referer headers, analytics, or logs. `redactedDescription` is safe for logs.

Types: `APProvisioningLink`, `APProvisioningLinkError`.

## Exports

- **Newly generated plaintext batch (console):** after creating codes, the one-time panel offers **Copy**, **Export .txt**, **CSV**, and **JSON**; the QR gallery is local. The console warns that exported plaintext codes are sensitive.
- **Code metadata export:** `GET /api/v1/admin/apps/{id}/codes/export?environment=&format=json|csv` exports safe metadata only (`id`, `label`, `status`, `source`, prefix/suffix/hint, timestamps, limits, counts, campaign/template IDs). Previously created plaintext can never be exported because it is not stored.

## Console and API summary

- **Code Templates** (`/code-templates`): reusable generator configurations, entitlements, and universal code generation.
- **Code Campaigns** (`/code-campaigns`): group codes, activate/disable/expire/revoke, filter codes, metadata.
- **Access Codes** (`/codes`): extended creation metadata is accepted via `templateId`, `campaignId`, `profileIds`, `capabilityGrants`, `capabilityDenies`, `groupIds`, `scope`, `dependencies`, `upgradePolicy` (via `POST /api/v1/admin/applications/{id}/codes?environment=`).

| Endpoint (under `/api/v1/admin/apps/{applicationId}/`) | Purpose |
| --- | --- |
| `POST codes/universal` | Create a universal code (see [UniversalAccessCodes.md](UniversalAccessCodes.md)). |
| `GET codes/export?environment=&format=` | Safe metadata export. |
| `POST codes/{codeId}/rotate?environment=` | Rotate a code. |

Related: [SecurityCenter.md](SecurityCenter.md), [Webhooks.md](Webhooks.md).
