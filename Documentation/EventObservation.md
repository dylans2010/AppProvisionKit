# Unified SDK Event Observation

AppProvisionKit exposes one asynchronous event stream that reports changes the SDK has already verified: access state changes, feature flag updates, remote configuration updates, authorization revocation, snapshot updates, announcements, maintenance, capabilities, device trust, access requests, and security events.

Events are for application coordination, **not authorization**. Never treat an event as proof of entitlement; read state from the verified managers.

## API

`manager.provision.events` is an `APEventManager` that conforms to `AsyncSequence` and supports multiple independent observers. Each iteration returns an `APEvent`:

```swift
for await event in manager.events {
    switch event {
    case .accessStateChanged(let state):
        // Update your own access UI state.
        break
    case .featureFlagsUpdated:
        // Re-read features; e.g. await manager.features.isEnabled("new.search.engine", default: false)
        break
    case .remoteConfigurationUpdated:
        // Re-read configuration values and apply them atomically.
        break
    case .authorizationRevoked:
        // Restrict application access and route to your access-code screen.
        break
    case .authorizationExpired:
        break
    case .snapshotUpdated(let revision):
        _ = revision
    case .announcementsUpdated:
        break
    case .maintenanceChanged(let state):
        // Show your maintenance screen when state.active.
        _ = state
    case .capabilitiesChanged(let capabilities):
        // Update feature gates from the verified capability set.
        _ = capabilities
    case .deviceTrustChanged(let trust):
        _ = trust
    case .accessRequestUpdated(let request):
        _ = request
    case .securityEvent(let type, let severity):
        _ = (type, severity)
    case .error(let message):
        _ = message
    }
}
```

`APEventType` string values: `access_state_changed`, `feature_flags_updated`, `remote_configuration_updated`, `authorization_revoked`, `authorization_expired`, `snapshot_updated`, `announcements_updated`, `maintenance_changed`, `capabilities_changed`, `device_trust_changed`, `access_request_updated`, `security_event`, `error`.

## Multiple observers and cancellation

```swift
let subscription = manager.provision.events.subscribe()
let task = Task {
    for await event in subscription {
        if Task.isCancelled { break }
        handle(event)
    }
}
// Later:
subscription.cancel()
task.cancel()
```

- Each observer has its own buffered stream. `APEventSubscription` offers `cancel()` and finishes when cancelled.
- `APEventManager` is bounded: the newest events are kept and the oldest are dropped for slow consumers (bounded newest-buffer policy) so a stalled observer cannot grow memory without limit. No unbounded buffering is performed.
- The `for await` loop ends cleanly when the subscription is cancelled; check `Task.isCancelled` in long-running tasks.
- Events emitted before an observer subscribes are not replayed; read current state from managers after subscribing (or subscribe before calling `initialize()`).

## Event emission points

- `accessStateChanged` — whenever `currentAccessState` changes (initialize, redeem, refresh, clear, revocation, maintenance).
- `featureFlagsUpdated`, `remoteConfigurationUpdated` — after a verified snapshot or refresh changes those sections.
- `authorizationRevoked` / `authorizationExpired` — when verified state or server responses show the authorization is no longer valid; the SDK also restricts access.
- `snapshotUpdated` — after a verified snapshot is applied.
- `announcementsUpdated`, `maintenanceChanged`, `capabilitiesChanged`, `deviceTrustChanged` — after the corresponding verified state changes.
- `accessRequestUpdated` — when an access-request status poll/claim shows a new status.
- `securityEvent` — when the local security center records a security-relevant event.
- `error` — for non-fatal event-related errors; message strings are safe and never contain tokens or codes.

## Privacy and redaction

- Event payloads contain no authorization tokens, access codes, private keys, or passwords. State objects in events (`APAccessState`, `APMaintenanceState`, capability IDs, revision strings) are the same safe values you can read from managers.
- Events are **in-process only**. They are not persisted to disk and are not sent to the server automatically. Server-side events and webhooks are separate; see [Webhooks.md](Webhooks.md) and [SecurityCenter.md](SecurityCenter.md).

## Relationship to legacy streams

`manager.states()` (AsyncStream of `APAccessState`) and `manager.summaries()` continue to work for existing integrations. Prefer `manager.events` for new code because it covers all subsystems. `APObservableState` (Observation-based helper) consumes the manager state and is available for developers who want an `@Observable` bridge; it is not required.

## Thread safety

`APEventManager` is an actor and `APEvent` is `Sendable`, so events can be consumed from any task. Update UI on `@MainActor` yourself. The SDK does not dispatch to the main actor automatically.

Related: [ApplicationSnapshots.md](ApplicationSnapshots.md), [SwiftSDK.md](SwiftSDK.md), [Diagnostics.md](Diagnostics.md), [Announcements.md](Announcements.md).
