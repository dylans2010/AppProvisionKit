# Release Channels

Release channels model distribution tracks such as Production, Beta, Nightly, Internal, and Development, plus custom channels. Channels carry restrictions, access requirements, channel-specific feature flag/configuration overrides, platform settings, and optional release metadata.

**A client-reported channel is not trusted.** The SDK may send a requested channel hint, but the server resolves the effective channel from signed policy and authorization state (groups, capabilities, profiles) and returns `eligible`, `reason`, and channel fields in the snapshot's `release` section.

## Built-in and custom channels

Built-in keys are created lazily as real records on first channel list/ensure: `production`, `beta`, `nightly`, `internal`, `development` (names: Production, Beta, Nightly, Internal, Development). Custom channels can be added with any key matching `[a-z0-9][a-z0-9_-]{1,39}`.

`APReleaseChannelID` provides `.production`, `.beta`, `.nightly`, `.internalChannel` (key `internal`), `.development`, `builtIn`, and string-literal construction.

Channel fields (`ReleaseChannelRecord` / `APReleaseChannel`):

- `name`, `description`, `enabled`, `archived`.
- `minimumSupportedVersion`, `minimumBuildNumber`, `recommendedVersion`.
- `requiredCapabilityIds`, `requiredProfileIds`, `groupIds` — access requirements for eligibility.
- `featureFlagOverrides`, `configurationOverrides` — per-channel values applied when that channel is effective.
- `platformSettings` — advisory per-platform settings (for example minimum versions per platform).
- `builtIn` example name if applicable.

## Resolution and promotion

`resolveReleaseChannel` (server) chooses the channel honoring the requested hint only if eligible for the verified context; otherwise it falls back to an eligible default and reports a reason. Capability/profile/group requirements must be satisfied by verified state. Channel overrides feed `evaluateFlag` (`source: "channel_override"`) and configuration overrides when evaluating for that channel.

**Channel promotion** (`POST /api/v1/admin/apps/{id}/releases/promote` `{ from, to, confirm: true }`) copies compatible channel-level overrides from one channel to another:

- Copies feature flag override **values** and remote configuration override **values**.
- Never copies credentials, authorization tokens, secrets, or environment-specific secret values. Secret-like configuration keys are rejected by configuration validation.
- Returns `{ from, to, promotedFeatureFlags, promotedConfiguration, skipped }` so you can audit what moved. `skipped` lists incompatible/invalid entries.

## Console

**Application Control → Release Channels** (`/release-channels`):

- List built-in and custom channels, edit restrictions and overrides, compare channels.
- Register release metadata per environment (`releases/register`): version, build number, channel keys, release notes, update URL.
- Promote overrides between channels with confirmation and inspect the promotion result.
- View registered releases for the selected environment.

API:

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1/admin/apps/{id}/releases/channels` | List (ensures built-ins). |
| `POST /api/v1/admin/apps/{id}/releases/channels` | Create custom channel. |
| `PATCH /api/v1/admin/apps/{id}/releases/channels/{channelId}` | Update. |
| `POST /api/v1/admin/apps/{id}/releases/register?environment=` | Register release metadata. |
| `GET /api/v1/admin/apps/{id}/releases?environment=` | List releases. |
| `POST /api/v1/admin/apps/{id}/releases/promote` | Promote overrides `{ from, to, confirm: true }`. |

Public read: `GET /api/v1/releases/current?applicationId=&environment=&installationId=&platform=&appVersion=&buildNumber=&channel=` returns `{ release, authorized, snapshotToken, ... }`. The public `release` is resolved without entitlements; the `authorized` value (when a valid Bearer authorization token is supplied) reflects capability/profile/group-gated channel eligibility. The SDK should rely on `manager.provision.releases.current` from the verified snapshot.

## Swift API

```swift
let state = await manager.provision.releases.current
if state.eligible, let channel = state.channel {
    // Show channel-specific UI based on a server-verified channel.
}
let isBeta = await manager.provision.releases.isEligible(for: .beta)
let metadata = await manager.provision.releases.currentReleaseMetadata
```

`APReleaseManager` exposes `current`, `currentChannel`, `isEligible(for:)`, `requestedChannel(for:)`, `configure(configuration:)`, `currentReleaseMetadata`, and `refresh()`. Types: `APReleaseManager`, `APReleaseChannel`, `APReleaseChannelID`, `APReleaseConfiguration`, `APReleaseMetadata`, `APReleasePolicy`, `APReleaseState`. `APReleasePolicy` can restrict allowed channels locally for diagnostics.

## Security notes

- Never grant privileged access based on a client-declared channel. When a channel unlocks privileged features, require the server-side `release.channelKey` from an authorized snapshot and enforce the same check on your backend.
- Channel overrides are data only and go through the same validation as normal configuration (no secrets, no executable content).

Related: [UpdatePolicies.md](UpdatePolicies.md), [FeatureFlags.md](FeatureFlags.md), [RemoteConfiguration.md](RemoteConfiguration.md), [GradualRollouts.md](GradualRollouts.md).
