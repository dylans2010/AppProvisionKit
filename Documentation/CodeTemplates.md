# Code Templates

Code templates store a reusable code-generation configuration plus default entitlements. Templates let you issue codes consistently without re-entering generator options, capabilities, profiles, groups, and durations each time. They do not replace the existing generator (`Console/lib/code-format.ts`); they feed it.

## Record

`CodeTemplateRecord` (server) and `APCodeTemplate` (Swift):

| Field | Notes |
| --- | --- |
| `name`, `description` | Operator-facing. |
| `generator` | Prefix, suffix, random length, alphabet flags, custom alphabet, separator, group size, case sensitivity, ambiguous-character exclusion. Matches `APCodeGeneratorOptions` / console generator options. |
| `expirationPolicy.expiresInSeconds` | Optional default code lifetime (60..315,360,000 seconds). |
| `authorizationDurationSeconds` | Optional default session duration. |
| `capabilityGrants`, `capabilityDenies` | Entitlements applied to codes created from the template. |
| `profileIds`, `groupIds` | Entitlements applied to codes created from the template. |
| `deviceBindingRequired` | Optional device-binding override. |

`APCodeTemplate.validationErrors()` checks local generator and duration consistency.

## Creating codes from a template

`POST /api/v1/admin/applications/{id}/codes?environment=` with:

```json
{
  "mode": "generate",
  "templateId": "ap_tpl_...",
  "count": 10
}
```

`AdvancedService.createCodesAdvanced` merges the template:

- Request fields override template defaults (`label`, expiration, durations, device binding).
- `capabilityGrants`, `capabilityDenies`, `profileIds`, and `groupIds` are **additive unions** of request and template values, so a template cannot silently drop requested grants.
- `expiresAt` defaults to now + `expirationPolicy.expiresInSeconds`.
- All referenced capabilities, profiles, groups, and the campaign (if any) are validated server-side before creation. Unknown or archived capabilities are rejected.

You can also pass `templateId` alongside a campaign; both entitlement sets are unioned.

## Console

**Provisioning → Code Templates** (`/code-templates`):

- List, create, edit, and delete templates (name, description, generator JSON, expiration policy, authorization duration, grants/denies, profiles, groups, device binding).
- The same page has a **Universal Access Codes** card (see [UniversalAccessCodes.md](UniversalAccessCodes.md)) with local QR codes for newly generated plaintext codes.

## API

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1/admin/apps/{applicationId}/code-templates` | List templates. |
| `POST /api/v1/admin/apps/{applicationId}/code-templates` | Create. |
| `PATCH` / `DELETE /api/v1/admin/apps/{applicationId}/code-templates/{templateId}` | Update or delete. |

Deleting a template does not change codes already created from it; their `templateId` remains as provenance. Audit actions: `code_template.created`, `code_template.updated`, `code_template.deleted`.

## Swift model

```swift
let template = APCodeTemplate(
    id: "ap_tpl_...",
    name: "Beta invite",
    description: "One-week beta codes",
    generator: APCodeGeneratorOptions(
        prefix: "BETA", suffix: "", randomLength: 12,
        uppercase: true, lowercase: false, numbers: true, symbols: false,
        customAlphabet: "", separator: "-", groupSize: 4,
        caseSensitive: false, excludeAmbiguous: true
    ),
    expiresInSeconds: 604_800,
    authorizationDurationSeconds: 86_400,
    capabilityGrants: ["early.access"],
    capabilityDenies: [],
    profileIds: ["ap_prof_..."],
    groupIds: []
)
if !template.validationErrors().isEmpty { /* show configuration problem */ }
```

The SDK does not create templates; this model is for local validation, tooling, and import/export of your own configuration.

Related: [CodeCampaigns.md](CodeCampaigns.md), [AdvancedAccessCodes.md](AdvancedAccessCodes.md), [Capabilities.md](Capabilities.md), [ProvisioningProfiles.md](ProvisioningProfiles.md).
