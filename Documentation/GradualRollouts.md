# Gradual Rollouts

Rollouts control exposure of feature values and configuration deterministically. They are evaluated server-side for the signed snapshot and can be reproduced locally with the same algorithm for diagnostics.

## Deterministic bucketing

`APRolloutBucket(seed:installationID:)` and `stableBucket(seed, installationId)`:

1. Compute `SHA-256` of the UTF-8 string `"\(seed):\(installationID)"`.
2. Interpret the digest as an unsigned big-endian integer and take `mod 10000` → bucket `0..9999`.
3. An installation is in the rollout when `bucket < percentage * 100` (so `0%` assigns nobody, `100%` assigns everybody, `50%` assigns buckets `0..4999`).

Because the bucket depends only on the rollout `seed` and the stable installation identifier, an installation is **not** reassigned on every launch, and changing the percentage from 10% to 20% preserves existing assignments (bucket < 1000 stays < 2000). The seed is chosen per rollout; different seeds give independent assignments. `APRolloutEvaluator` uses the exact same algorithm as the server.

## Rollout record

`RolloutRecord` / `APRollout`:

- `name`, `description`, `targetType` (`feature`, `configuration`, `release`), `targetKey`.
- `status`: `active`, `suspended`, `cancelled`, `completed` (`APRolloutStatus`).
- `percentage` (0–100), `seed`.
- `allowlistInstallations` — explicitly assigned installations regardless of bucket.
- `groupIds`, `capabilityIds` — targeting from verified authorization state.
- `platforms`, `minimumAppVersion`, `maximumAppVersion`.
- `startAt`, `endAt`.
- `scheduledChanges`: `[{ at, percentage }]` — the effective percentage is the latest change whose `at` is at or before now (time-based; no worker needed).
- `preserveAssignments` (default true) — documents that increasing percentages keep earlier buckets.

## Evaluation rules

1. Rollout must be `active` (not suspended/cancelled/completed), within `startAt`/`endAt`, and the context must satisfy platforms, APP version range, groups, and capabilities.
2. An installation in `allowlistInstallations` is assigned.
3. Otherwise `bucket < effectivePercentage * 100`.
4. Suspended or cancelled rollouts assign nobody; completed rollouts are treated as fully rolled out (percentage 100).

**Rollouts never grant security capabilities or access.** They only select feature/configuration values for an installation that is already authorized. A rollout cannot substitute for capability checks.

## Using rollouts with flags and configuration

- **Feature flags:** set the flag's `rollout` targeting to `{ "rolloutId": "ap_roll_..." }` (optionally with other targeting fields). The flag is evaluated only for assigned installations; excluded installations fall back to the caller's default. Rules and defaults still apply after the rollout gate.
- **Remote configuration:** a targeted override or schema value can reference `conditions.rolloutId` or a `percentage`. Values are derived per installation.
- **Configuration records** store the rollout under `rollouts/{rolloutId}.json` per application/environment.

## Console

**Application Control → Rollouts** (`/rollouts`) and rollout controls on Feature Flags / Remote Configuration:

- Create, edit, and list rollouts (percentage, seed, allowlist, groups, capabilities, platforms, version window, schedule changes).
- Actions: `suspend`, `resume`, `cancel`, `complete` (`POST rollouts/{id}/action?environment=`).
- **Configured percentage is shown separately from observed adoption.** Observed adoption is the count of distinct installations for which an authorized snapshot evaluated and recorded this rollout; it is **advisory and not verified usage statistics** (only authorized clients that fetch snapshots are observed). The API returns `{ observedInstallations, note }`.
- Preview flag values per synthetic installation to verify bucketing.

API (environment-scoped):

| Method and path | Purpose |
| --- | --- |
| `GET rollouts`, `POST rollouts` | List / create. |
| `PATCH rollouts/{rolloutId}` | Update percentage/targeting/schedule. |
| `POST rollouts/{rolloutId}/action` | `suspend`, `resume`, `cancel`, `complete`. |
| `GET rollouts/{rolloutId}/adoption` | Observed adoption with disclaimer note. |

Audit and webhook events: `rollout.started` (creation/activation), `rollout.updated`, `rollout.completed`.

## Swift API

```swift
let rollouts = await manager.provision.rollouts
let configuration = await manager.provision.configuration
let identity = await manager.provision.deviceIdentity()
let context = APFeatureFlagContext(
    configuration: configuration,
    installationID: identity?.installationID ?? ""
)
let assigned = await rollouts.isAssigned(rolloutID: "ap_roll_...", context: context)
let assignment = await rollouts.assignment(rolloutID: "ap_roll_...", context: context)
let bucket = APRolloutBucket(seed: "seed-1", installationID: identity.installationID)
let inHalf = bucket.isInPercentage(50)

// The rollout manager can be seeded for local evaluation/simulations.
await rollouts.configure(rollouts: myRollouts)
```

`APRolloutManager` exposes `configure(rollouts:)`, `rollout(_:)`, `assignment(rolloutID:context:)`, `isAssigned(rolloutID:context:)`, `allAssignments(context:)`. `APRolloutEvaluator` provides `effectivePercentage(_:now:)`, `state(of:at:)`, and `assignment(for:context:policy:rollouts:)`. Types: `APRolloutManager`, `APRollout`, `APRolloutPolicy`, `APRolloutAssignment`, `APRolloutEvaluator`, `APRolloutBucket`, `APRolloutStatus`, `APRolloutChange`.

## Boundaries

- Rollout observations are stored under `rollout-observations/` and are never used as authorization truth.
- Offline clients keep the last verified snapshot values; scheduled percentage changes take effect for a client when it next receives a fresh snapshot whose server time is at or after the change.
- Use different seeds when you want independent experiments.

Related: [FeatureFlags.md](FeatureFlags.md), [RemoteConfiguration.md](RemoteConfiguration.md), [Capabilities.md](Capabilities.md), [ApplicationSnapshots.md](ApplicationSnapshots.md).
