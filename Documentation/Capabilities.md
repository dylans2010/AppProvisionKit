# AppProvisionKit Capabilities

Capabilities are **application-defined authorization privileges**. They are not Apple code-signing entitlements and must never be represented as such. You register arbitrary identifiers such as `cloud.sync`, `experimental.features`, or `advanced.export`, then grant or deny them by code, profile, group, direct installation grant, or approved access request.

## Model

| Type | Role |
| --- | --- |
| `APCapabilityID` | Typed string identifier (`RawRepresentable`, `ExpressibleByStringLiteral`). Statics: `applicationAccess`, `cloudSync`, `experimentalFeatures`, `internalDiagnostics`, `developerTools`, `advancedExport`, `earlyAccess`, plus custom `APCapabilityID("my.capability")`. |
| `APCapability` | Registered identifier metadata: `key`, `name`, `description`, `dependencies`, `archived`. |
| `APCapabilitySet` | Set-like collection of capability IDs (`activeCapabilitySet`). |
| `APCapabilityGrant` | Server grant record (source, target, optional expiry, deny flag). |
| `APCapabilityPolicy` | Input policy for local evaluation (grants, denies, profiles, groups, entitlements). |
| `APCapabilityEvaluator` / `APCapabilityManager` | Evaluates and exposes status of capabilities. |
| `APCapabilityStatus` | `capabilityId`, `status` (`granted` / `denied` / `expired` / `unknown`), `sources`, `expiresAt`, `reason`. |

Server keys are lowercase `[a-z0-9][a-z0-9._-]{1,63}`. A capability can depend on other capabilities; grants of a capability with unsatisfied dependencies are rejected server-side (`grantCapability` checks direct/group/profile grants).

## Evaluation rules

1. **Explicit deny wins.** A deny from a capability policy record (`denied: true`), a group's `restrictions.deniedCapabilities`, a profile's `capabilityDenies`, or code/session `capabilityDenies` overrides any grant for that capability.
2. **Grant sources:** code/session entitlements, direct installation-scoped grants, group capabilities, and profile capability grants. Environment-scoped grants only apply in that environment.
3. **Expiration:** a grant with `expiresAt <= now` reports `expired`, not granted.
4. **Dependencies:** dependency grants must exist before the dependent grant is created (server-side check).
5. **Never trust local edits.** Capabilities are verified against signed session/snapshot data from the server. Feature flags never grant capabilities, and capabilities are not replaced by flags.

## Console

**Provisioning → Capabilities** (`/capabilities`):

- Register capability identifiers with name, description, and dependencies.
- Archive/unarchive; archived capabilities cannot receive new grants (server returns `409 capability_archived`).
- Create grants (`capability-grants`): choose capability, source (`direct`, `group`, `profile`, `code`, `request`), target ID, optional environment, expiry, and **explicit deny**.
- Revoke grants. Inspect grant list.

API (application-scoped under `/api/v1/admin/apps/{applicationId}/`):

| Method and path | Purpose |
| --- | --- |
| `GET/POST capabilities` | List/register. |
| `PATCH/DELETE capabilities/{capabilityId}` | Update/archive/delete. |
| `GET/POST capability-grants` | List or create a grant/deny. |
| `DELETE capability-grants/{grantId}` | Revoke. |

## Swift API

```swift
let permitted = await manager.provision.hasCapability("experimental.features")
let typed = await manager.provision.hasCapability(APCapabilityID.developerTools)
let capabilities = await manager.provision.activeCapabilities // Set<APCapabilityID>
let isDenied = await manager.provision.capabilities.isDenied(.cloudSync)
let status = await manager.provision.capabilities.status(of: .earlyAccess)
```

`APCapabilityManager` exposes `has(_:)`, `activeCapabilities`, `activeCapabilitySet`, `knownCapabilities`, `status(of:)`, `allStatuses`, `isDenied(_:)`, `register(_:)`, `registeredCapabilities`, `evaluateLocal(policy:context:profiles:groups:)`, and `refresh()`.

### UI example (documentation only — the package ships no UI)

SwiftUI:

```swift
struct DeveloperToolsView: View {
    @State private var allowed = false
    var body: some View {
        Group {
            if allowed { Text("Developer tools enabled") } else { Text("Not available") }
        }
        .task { allowed = await APManager.shared.provision.hasCapability(.developerTools) }
    }
}
```

UIKit:

```swift
Task { @MainActor in
    let allowed = await APManager.shared.provision.hasCapability(.developerTools)
    developerToolsLabel.isHidden = !allowed
}
```

AppKit:

```swift
Task { @MainActor in
    let allowed = await APManager.shared.provision.hasCapability(.developerTools)
    developerToolsMenuItem.isEnabled = allowed
}
```

## Security boundaries

- Capabilities are a product-level authorization feature inside AppProvisionKit, not an OS security boundary. Protect valuable backend resources with your own server-side authorization checks that independently enforce the same requirements.
- The server records `capability.granted` / `capability.revoked` audit and webhook events; a direct grant or deny change takes effect on the next snapshot/session revalidation.

Related: [ProvisioningProfiles.md](ProvisioningProfiles.md), [AccessGroups.md](AccessGroups.md), [FeatureFlags.md](FeatureFlags.md), [ApplicationSnapshots.md](ApplicationSnapshots.md).
