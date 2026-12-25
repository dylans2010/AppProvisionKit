# Application Update Policies

AppProvisionKit provides **headless** update policies. The SDK evaluates and exposes update state; your app decides how to present it. The SDK never downloads, installs, or executes application binaries, and no update-distribution mechanism is included.

## States and requirements

`APUpdateRequirement` / `UpdateRequirementRecord` fields: `level`, `message`, `minimumVersion`, `minimumBuildNumber`, `latestVersion`, `latestBuildNumber`, `releaseNotes`, `updateURL`, `reason`.

`APUpdateLevel`: `up_to_date`, `available`, `recommended`, `required`, `unsupported_version`, `unsupported_build`. `APUpdateState` wraps the requirement (`unknown` when no snapshot/policy is known) with `requirement`, `level`, `isUpdateAvailable`, `isUnsupported`, `requiresUpdate`.

## Policy fields (per application/environment)

`UpdatePolicyRecord` (`update-policy/policy.json`):

- `minimumSupportedVersion`, `minimumBuildNumber` — below this the app is unsupported.
- `recommendedVersion`, `latestVersion`, `latestBuildNumber`.
- `releaseNotes`, `updateURL` (http/https only).
- `forceUpdateBelowVersion` — versions below this are `required`.
- `channelPolicies` — per-channel overrides (`minimumSupportedVersion`, `minimumBuildNumber`, `recommendedVersion`, etc.).
- `platformPolicies` — per-platform overrides (platform key lowercased, for example `ios`, `macos`).
- `enabled`/updated metadata as stored.

## Version comparison rules

`APVersionComparator` and server `compareVersions` implement documented numeric + prerelease comparison:

1. Compare dot-separated numeric core components (`1.2` == `1.2.0`; `1.2.10` > `1.2.9`). Non-numeric suffixes after `-` start the prerelease part.
2. A version **with** a prerelease tag is **lower** than the same core without one (`2.0.0-beta.1` < `2.0.0`).
3. Prerelease identifiers are compared dot-by-dot: numeric identifiers compare numerically, numeric < alphanumeric, alphanumeric compare lexically, and a shorter identifier list is lower when all preceding identifiers match (`2.0.0-beta.2` < `2.0.0-beta.10`; `1.0.0-alpha` < `1.0.0-alpha.1`).
4. Build numbers are compared numerically (`150` > `99`) via `APVersionComparator.compareBuildNumbers`.

Evaluation example (server `evaluateUpdateRequirement` and SDK `APUpdatePolicy.evaluate`):

- App/build below the minimum supported (platform/channel policy applies first) → `unsupported_version` / `unsupported_build` (`requiresUpdate = true`).
- Below `forceUpdateBelowVersion` or minimum required version → `required`.
- Below `recommendedVersion` → `recommended`.
- Below `latestVersion` or `latestBuildNumber` → `available`.
- Otherwise `up_to_date`.

## Swift API

```swift
let updateState = await manager.provision.updates.currentState
switch updateState {
case .updateRequired(let requirement), .versionUnsupported(let requirement), .buildUnsupported(let requirement):
    // Block features and direct the user to your update page.
    showBlockingUpdate(message: requirement.message,
                       url: requirement.updateURL.flatMap(URL.init(string:)))
case .updateRecommended(let requirement), .updateAvailable(let requirement):
    // Present a non-blocking notice using requirement.message / releaseNotes.
    showOptionalUpdate(message: requirement.message)
case .upToDate, .unknown:
    break
}

// Stable accessors that do not depend on enum pattern details:
if updateState.requiresUpdate, let requirement = updateState.requirement {
    showUpdateNotice(message: requirement.message,
                     url: requirement.updateURL.flatMap(URL.init(string:)))
}
let metadata = await manager.provision.updates.metadata // APUpdateMetadata
let requirement = await manager.provision.updates.currentRequirement
let refreshed = await manager.provision.updates.refresh()
```

`APUpdateManager` exposes `currentState`, `currentRequirement`, `metadata`, `evaluate(policy:platform:channelKey:)`, and `refresh()`. `APVersionComparator` provides version/build comparison. `APUpdatePolicy.evaluate(appVersion:buildNumber:platform:channelKey:)` performs local policy evaluation.

## Console

**Application Control → Update Policies** (`/update-policies`) is environment-scoped:

- Edit and save the update policy (`GET/PUT updates/policy?environment=`).
- Evaluate the current policy for a chosen app version, build number, platform, and channel (`GET updates/evaluate?environment=&appVersion=&buildNumber=&platform=&channel=`) to preview the requirement.

Release metadata registered under **Release Channels** (`releases/register`) can also inform `releaseNotes`, `latestVersion`, and `updateURL` for your console workflow; update policy evaluation uses the policy record.

## Boundaries

- The SDK does not install or download updates; your app uses its own update mechanism (for example App Store link or a developer-configured `updateURL`).
- `updateURL` must be `http` or `https`. It is inert data; your app decides whether and how to open it.
- The update state is advisory to the app's gating logic. If a version must be blocked for security, also enforce server-side minimum versions and access policy (`minimumAppVersion`/`minimumBuildNumber`).

Related: [ReleaseChannels.md](ReleaseChannels.md), [ApplicationSnapshots.md](ApplicationSnapshots.md), [Maintenance.md](Maintenance.md), [AccessPolicies.md](AccessPolicies.md).
