# Remote Feature Flags

Feature flags deliver typed, remotely managed values to your app. They are evaluated server-side and delivered through the signed application snapshot (and the `/api/v1/features` endpoint). Reads in the SDK are local and cached until the next refresh.

**Feature flags are not authorization credentials.** A flag never grants a capability or bypasses access restrictions. Capability evaluation is independent and explicit deny wins; access gating comes from the policy, session, and snapshot authorization sections.

## Types and values

`APFeatureFlagValue` supports boolean, string, integer, double, and structured JSON (`APJSONValue`). Server flag types: `boolean`, `string`, `integer`, `number`, `json`. A value whose runtime type does not match the flag type is treated as **malformed** and falls back to the caller's explicit default.

## Targeting

`APFeatureTargetingRules` (flag-wide, per rule `conditions`, and per rollout):

- Environment and application scope (records are stored per application/environment; environment isolation is enforced by storage path).
- `platforms`, `appVersion` range (`minimumAppVersion`, `maximumAppVersion`, `minimumBuildNumber`).
- `groupIds`, `capabilityIds`, `profileIds`, `channelIds` (evaluated from verified authorization state).
- `installationIds`.
- `percentage` and/or `rolloutId` referencing a deterministic rollout (bucket = SHA-256 of `seed:installationId` mod 10000; see [GradualRollouts.md](GradualRollouts.md)).

Rules have `priority` (higher wins), `conditions`, and `value`. Evaluation order: missing/archived/disabled → caller default; activation/expiry window; targeting/rollout mismatch → caller default; channel override; first matching rule by priority (tiebreak rule ID); flag `defaultValue`; malformed default → caller default.

## Fallback policy

A missing flag, disabled/archived flag, malformed value, out-of-window flag, or rollout exclusion all return the **explicit default passed by the caller** (for type-safe helpers the SDK uses the caller-supplied default; `previewFeatureFlags` uses the flag default for server previews). Network failure leaves the last verified snapshot values in place; if no snapshot exists, the SDK cache is empty and every read returns the caller default. `reason` on an assignment explains the fallback (`missing_flag`, `disabled_flag`, `archived_flag`, `not_yet_active`, `expired_flag`, `rollout_excluded`, `malformed_rule_value`, `malformed_default_value`).

## Swift API

```swift
let enabled = await manager.features.isEnabled("new.search.engine", default: false)
let value = await manager.features.string("recommendation.engine", default: "standard")
let limit = await manager.features.integer("search.max.results", default: 25)
let ratio = await manager.features.double("image.compression", default: 0.8)
let json = await manager.features.json("home.sections", default: .array([]))

// Typed decoding of a JSON-valued flag
struct HomeSections: Codable, Sendable { let items: [String] }
let sections = await manager.features.decode("home.sections", as: HomeSections.self, default: HomeSections(items: []))

// Inspect the assignment and why it resolved that way
let assignment = await manager.features.assignment(for: "new.search.engine", default: .bool(false))
```

`APFeatureManager` exposes `isEnabled(_:default:)`, `boolean(...)`, `string(...)`, `integer(...)`, `double(...)`, `json(...)`, `decode(_:as:default:)`, `assignment(for:default:)`, `evaluatedSnapshot(for:)`, `allAssignments()`, `knownFlags`, `refresh()`, and `evaluateLocal(...)`. `APFeatureFlagEvaluator` implements the pure client-side rules for diagnostics. `APFeatureFlagSnapshot` mirrors the server's evaluated value/type/revision/source/reason. Types: `APFeatureManager`, `APFeatureFlag`, `APFeatureFlagID`, `APFeatureFlagValue`, `APFeatureFlagEvaluator`, `APFeatureFlagContext`, `APFeatureFlagSnapshot`, `APFeatureFlagAssignment`, `APFeatureFlagUpdate`.

`APFeatureFlagID` is `ExpressibleByStringLiteral`, so literal strings work; define typed IDs for reuse:

```swift
extension APFeatureFlagID {
    static let newSearchEngine = Self("new.search.engine")
    static let recommendationEngine = Self("recommendation.engine")
}
```

## Console

**Application Control → Feature Flags** (`/feature-flags`) is environment-scoped:

- Create flags with key, name, description, type, default value, enabled, rules/targeting JSON, rollout percentage or `rolloutId`, activation/expiration.
- Edit (key and type are immutable — create a new flag), duplicate, enable, disable, archive.
- Inspect change history (audit-backed).
- **Preview effective values** with a synthetic context (`installationId`, `platform`, `appVersion`, `buildNumber`, `channel`) showing value, source, and reason.

API under `/api/v1/admin/apps/{applicationId}/feature-flags?environment=`:

| Method and path | Purpose |
| --- | --- |
| `GET feature-flags` / `POST feature-flags` | List / create. |
| `GET feature-flags/preview?...` | Preview evaluation for query context. |
| `GET/PATCH feature-flags/{flagId}` | Read / update. |
| `POST feature-flags/{flagId}/action` `{ action }` | `enable`, `disable`, `archive`. |
| `POST feature-flags/{flagId}/duplicate` | Copy a flag. |
| `GET feature-flags/{flagId}/history` | Audit-backed history. |

Audit/webhook events: `feature.created`, `feature.updated`, `feature.enabled`, `feature.disabled`. Changes reach clients at their next verified snapshot refresh (`featureFlagsUpdated` event is emitted).

## UI example (documentation only)

SwiftUI:

```swift
struct SearchView: View {
    @State private var useNewEngine = false
    var body: some View {
        Text(useNewEngine ? "New search" : "Classic search")
            .task { useNewEngine = await APManager.shared.provision.features.isEnabled("new.search.engine", default: false) }
    }
}
```

UIKit: read with `await APManager.shared.provision.features.isEnabled(...)` inside a `Task` and update your view on `@MainActor`. AppKit: do the same in your window/view controller and update controls; `manager.provision.events` emits `.featureFlagsUpdated` when new values arrive.

## Boundaries

- A flag value never changes capabilities or access state. Do not encode authorization decisions in flags.
- Flag values are data; they cannot execute code.
- Targeting by group/capability/profile/channel uses server-evaluated state for the authorized section; the public section evaluates with anonymous context.

Related: [GradualRollouts.md](GradualRollouts.md), [RemoteConfiguration.md](RemoteConfiguration.md), [Capabilities.md](Capabilities.md), [ApplicationSnapshots.md](ApplicationSnapshots.md).
