# Code Campaigns

Campaigns group access codes for programs such as beta invitations, internal testing, launch events, or temporary access. A code can reference one campaign; codes created for a campaign inherit its entitlements and become invalid when the campaign is disabled, expired, or revoked.

## Record

`CodeCampaignRecord` (server) / `APCodeCampaign` (Swift):

| Field | Notes |
| --- | --- |
| `name`, `description` | Operator-facing. |
| `status` | `draft`, `active`, `disabled`, `expired`, `revoked`. |
| `activationAt`, `expiresAt` | Optional validity window. |
| `capabilityGrants`, `profileIds`, `groupIds` | Entitlements unioned into codes created for the campaign. |
| `metadata` | String/number/boolean labels for export/filtering. |

`APCodeCampaign.isActive(at:)` evaluates status and time window locally.

## Lifecycle

- New campaigns are created in **`draft`**. Codes can be created only for an **active** campaign; otherwise code creation returns `409 campaign_inactive`.
- `activate` sets the campaign active (honors `activationAt` for effective status).
- `disable` stops new codes and blocks redemption (`403 code_disabled`) without deleting codes.
- `expire` marks the campaign expired; redemption is blocked.
- `revoke` marks the campaign revoked and **revokes all codes belonging to it**; the action result reports `affectedCodes`. Redemption then fails (`403 code_disabled` / campaign not active).

When a code with a campaign is redeemed, the server checks the campaign record: revoked/disabled/expired campaigns are rejected before the code claim. Changing a campaign's entitlement lists affects newly created codes only; codes already created keep their own entitlement snapshot.

## Console

**Provisioning → Code Campaigns** (`/code-campaigns`):

- Create and edit campaigns (name, description, status, activation/expiration, capability grants, profiles, groups, metadata JSON).
- Row actions: activate, disable, expire, revoke (revoke asks for confirmation).
- Inspect codes per campaign and exported metadata.

## API

Under `/api/v1/admin/apps/{applicationId}/code-campaigns`:

| Method and path | Purpose |
| --- | --- |
| `GET code-campaigns`, `POST code-campaigns` | List / create. |
| `GET/PATCH code-campaigns/{campaignId}` | Read (with codes) / edit. |
| `POST code-campaigns/{campaignId}/action` `{ action }` | `activate`, `disable`, `expire`, `revoke`. |
| `GET code-campaigns/{campaignId}/codes` | Codes belonging to the campaign. |

Create codes in a campaign:

```json
{
  "mode": "generate",
  "campaignId": "ap_cmp_...",
  "count": 25,
  "generator": { "prefix": "LAUNCH", "randomLength": 12, "uppercase": true, "numbers": true, "separator": "-", "groupSize": 4 }
}
```

## Swift model

```swift
let campaign = APCodeCampaign(
    id: "ap_cmp_...",
    name: "Launch event",
    description: "Launch week access",
    status: .active,
    activationAt: nil,
    expiresAt: Date().addingTimeInterval(7 * 86_400),
    capabilityGrants: ["early.access"],
    profileIds: ["ap_prof_..."],
    groupIds: [],
    metadata: ["event": "launch"]
)
if campaign.isActive(at: Date()) {
    // Safe to show campaign-specific UI.
}
```

Audit and webhook events: `code.created` includes `campaignId`; campaign changes are audited. See [Webhooks.md](Webhooks.md).

Related: [CodeTemplates.md](CodeTemplates.md), [AdvancedAccessCodes.md](AdvancedAccessCodes.md), [AccessCodes.md](AccessCodes.md).
