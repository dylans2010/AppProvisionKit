# Provisioning Profiles

Provisioning profiles are reusable bundles of access policy, capability grants/denies, security requirements, version limits, group references, and duration settings. They are server records you attach to access codes, access groups, profile assignments (installations, codes, groups, access requests), and approved access requests.

## Data model

`APProvisioningProfile` (`Sources/AppProvisionKit/Profiles/APProfiles.swift`) mirrors the server record:

| Field | Meaning |
| --- | --- |
| `name`, `description` | Operator-facing label. |
| `environments` | Environments the profile applies to. |
| `precedence` | Higher precedence wins in deterministic ordering. |
| `accessDurationSeconds`, `sessionDurationSeconds` | Optional duration overrides. |
| `capabilityGrants`, `capabilityDenies` | Capability identifiers granted/denied by the profile. |
| `groupIds` | Access groups linked by the profile. |
| `deviceBindingRequired`, `proofOfPossessionRequired`, `allowOfflineAuthorization`, `maximumOfflineDurationSeconds` | Security requirements. |
| `securityRequirements` | `APProvisioningProfileSecurityRequirements` (including `minimumIntegrityLevel`: `none`, `attestation`, `appAttest`). |
| `minimumAppVersion`, `maximumAppVersion`, `minimumBuildNumber` | Version restrictions. |
| `activationAt`, `expiresAt` | Validity window. |
| `revision`, `enabled`, `archived` | Server revision and lifecycle. |
| `builtInExample` | Optional example name (metadata only). |

### Example profile names

`APProvisioningProfile.exampleProfileNames` lists documented examples: *Internal Development, Public Beta, Early Access, Administrator, Quality Assurance, Temporary Access, Production Access*. They are **metadata only** and are never auto-populated into production storage. Create the ones you need.

## Evaluation and precedence

`APProvisioningProfileEvaluator` (and server `resolveProfiles` in `Console/lib/server/policy-engine.ts`) resolves multiple applicable profiles deterministically:

1. Profiles are ordered by **precedence descending**, then by **profile ID ascending** as a stable tiebreaker.
2. A profile applies only when it is enabled, not archived, not expired/not-yet-active, matches the environment, and satisfies the version window.
3. **Explicit denies always win** over grants from other profiles. Denied capabilities are excluded even if another profile grants them.
4. Capability grants from profiles flow into `APCapabilityEvaluator`, where `explicit_deny` wins over any grant.

### Effect on existing authorizations

Profile changes are re-evaluated server-side whenever a snapshot is built or a session is refreshed. A grant removed from a profile, or a deny added to it, affects the next revalidation; clients keep their last verified snapshot until they refresh. Profile changes do **not** rewrite existing code records or session rows. To force a full re-issue, bump the authorization generation (policy update with session invalidation) or revoke sessions.

## Console

**Provisioning → Provisioning Profiles** (`/profiles`):

- Create, edit, duplicate, disable/archive, and delete profiles.
- Set environments, precedence, durations, capabilities, groups, security and version requirements.
- See reference counts per profile: codes, groups, access requests, and assignments (`GET /api/v1/admin/apps/{id}/profiles` returns `references`).
- Create/remove **profile assignments** (`profile-assignments`) targeting an installation, group, code, or access request.

## Swift API

```swift
// Profiles applied to the current installation come from the last verified snapshot.
let active = await manager.provision.profiles.activeProfiles
let profileIDs = await manager.provision.profiles.assignedProfileIDs

// Deterministic local evaluation of profiles you configured or received.
let evaluator = APProvisioningProfileEvaluator()
let resolution = evaluator.evaluate(
    profiles: myProfiles,
    assignedProfileIDs: profileIDs,
    environment: .production,
    appVersion: "1.4.0",
    buildNumber: "140"
)
let effectiveGrants = resolution.effective.capabilityGrants
```

`APProvisioningProfileManager` exposes `activeProfiles`, `assignedProfileIDs`, `configure(profiles:)`, `evaluate(...)`, `state(of:environment:...)`, and `refresh()`.

## Console API

Application-scoped under `/api/v1/admin/apps/{applicationId}/`:

| Method and path | Purpose |
| --- | --- |
| `GET profiles` | List profiles and reference counts. |
| `POST profiles` | Create a profile. |
| `GET profiles/references` | Reference counts only. |
| `GET/PATCH/DELETE profiles/{profileId}` | Read, update (increments `revision`), remove. |
| `POST profiles/{profileId}/duplicate` | Copy a profile under a new name. |
| `GET/POST profile-assignments` | List or create assignments. |
| `DELETE profile-assignments/{assignmentId}` | Remove an assignment. |

Mutations require the `operator` role or higher and a CSRF header. See [AdminAPI.md](AdminAPI.md).

Related: [AccessGroups.md](AccessGroups.md), [Capabilities.md](Capabilities.md), [AccessPolicies.md](AccessPolicies.md), [ApplicationSnapshots.md](ApplicationSnapshots.md).
