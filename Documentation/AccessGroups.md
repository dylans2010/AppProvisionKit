# Access Groups

Access groups are application-specific (optionally organization-scoped) collections of installations or authorized identities. Groups carry capabilities, provisioning profiles, restrictions, targeting references, and an optional release channel.

**Group membership is server-authoritative.** The SDK never trusts client-supplied group IDs; membership only takes effect when it appears in verified server state (signed session entitlements or a verified snapshot).

## Data model

`APAccessGroup` mirrors `AccessGroupRecord`:

- `name`, `description`, `organizationId`.
- `environments` — environments where the group applies.
- `capabilities` — capability identifiers granted to active members.
- `profileIds` — provisioning profiles linked to the group.
- `restrictions` — `APAccessGroupRestrictions`: `deviceBindingRequired`, `allowOfflineAuthorization`, `minimumAppVersion`, `deniedCapabilities`.
- `featureFlagTargets`, `configurationTargets` — keys used for targeting.
- `releaseChannelId` — optional channel assignment.
- `archived`.

`APAccessGroupMembership` records `groupId`, `memberType` (`installation` by default, or an authorized identity type), `memberId`, `environment`, `status` (`active`, `expired`, `removed`), `expiresAt`, `addedAt`.

`APAccessGroupPolicy` converts a group into its effective policy (capabilities, profiles, environments, restrictions).

## Evaluation

- Only memberships that are active, unexpired, and in the current environment count.
- Server-side `buildEffectiveState` combines code/session entitlements with active memberships, group capability lists, and group/profile restrictions. `evaluateCapabilities` treats `group.restrictions.deniedCapabilities` as explicit denies that override every grant.
- Clients receive `groups` in the `authorized` section of the snapshot and when a session is redeemed. Group capabilities flow through the same explicit-deny-wins evaluator as everything else.
- Expired memberships stop contributing on the next revalidation; they are not deleted automatically.

## Console

**Provisioning → Access Groups** (`/groups`):

- Create and edit groups (name, description, organization, environments, capabilities, profiles, restrictions, targeting, release channel).
- Manage memberships: add, remove, bulk add/remove (installation, member type, environment, expiry).
- Inspect group activity (`GET /api/v1/admin/apps/{id}/groups/{groupId}/activity`), sourced from the audit log.
- Deleting a group removes the group record; memberships stored separately are not automatically purged.

## Swift API

```swift
// Groups come from the verified snapshot; membership is never taken from app input.
let groups = await manager.provision.groups.activeGroups
let groupIDs = await manager.provision.groups.activeGroupIDs
let isBeta = await manager.provision.groups.isMember(of: "ap_grp_...")
let policy = await manager.provision.groups.policy(for: "ap_grp_...")
```

`APAccessGroupEvaluator` can also calculate active group IDs locally from groups, memberships, environment, and time (for diagnostics/simulations). `APAccessGroupManager` exposes `activeGroups`, `activeGroupIDs`, `isMember(of:)`, `configure(groups:memberships:)`, `setMemberships(_:)`, `evaluateActiveGroupIDs(...)`, `policy(for:)`, and `refresh()`.

## SCIM and identity providers

There is no SCIM or IdP sync. Membership is managed by administrators in the console, by codes/access requests that reference groups, or by profile assignments that target a group. If your identity provider should drive membership, call the admin API from your own backend with an administrator session.

## API summary

Under `/api/v1/admin/apps/{applicationId}/groups`:

| Method and path | Purpose |
| --- | --- |
| `GET groups`, `POST groups` | List and create. |
| `GET/PATCH/DELETE groups/{groupId}` | Read, edit, delete. |
| `GET/POST groups/{groupId}/members` | List (`?environment=`) or add a member (`memberType`, `memberId`, `environment`, optional `expiresAt`). |
| `POST groups/{groupId}/members/remove` | Remove a member. |
| `POST groups/{groupId}/members/bulk` | Bulk add/remove with per-item results. |
| `GET groups/{groupId}/activity` | Audit-backed group history. |

Related: [ProvisioningProfiles.md](ProvisioningProfiles.md), [Capabilities.md](Capabilities.md), [AccessRequests.md](AccessRequests.md), [ApplicationSnapshots.md](ApplicationSnapshots.md).
