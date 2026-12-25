# Swift SDK Guide

The `AppProvisionKit` library provides the client side of provisioning for Apple platforms. It has no UI and does not depend on SwiftUI.

## Installation

In Xcode, add the package dependency:

```text
https://github.com/dylans2010/AppProvisionKit
```

Use the `AppProvisionKit` library product. Minimum platforms are iOS 17, macOS 14, macCatalyst 17, tvOS 17, watchOS 10 and visionOS 1.

## Core types

| Type | Role |
| --- | --- |
| `APConfiguration` | Immutable configuration: application ID, bundle identifier, environment, server URL, trusted signing keys, app/build version, network and logging options. |
| `APProvisionManager` | Actor that coordinates initialization, policy, redemption, session verification, offline rules and observable state. Create one per application. |
| `APAccessState` | Resolved lifecycle state (`.uninitialized`, `.initializing`, `.checkingPolicy`, `.unrestricted`, `.authorizationRequired`, `.validatingCode`, `.authorized`, `.authorizationExpired`, `.authorizationRevoked`, `.deviceRestricted`, `.versionRestricted`, `.maintenance`, `.offlineRestricted`, `.configurationError`, `.unavailable`). |
| `APAccessSummary` | Safe snapshot: state, message, policy revision/mode, authorization/session IDs, expiry, last verification, offline flag and required version. |
| `APAccessManager` | Optional `@MainActor @Observable` model mirroring the manager's summaries. |
| `APAccessPolicy` | Verified remote policy, including mode, flags, durations, allowed accounts and messages. |
| `APError` | Top-level error enum with `.userFacingMessage`. |
| `APHealthStatus` | Diagnostics snapshot; no data leaves the device automatically. |

## Lifecycle

### 1. Configure and create once

```swift
import AppProvisionKit

let configuration = APConfiguration(
    applicationID: "ap_app_...",                 // From the console
    bundleIdentifier: Bundle.main.bundleIdentifier ?? "com.example.app",
    environment: .production,
    serverURL: URL(string: "https://provision.example.com")!,
    trustedSigningKeys: [
        APTrustedSigningKey(
            keyID: "key-2026-01",
            publicKeyBase64: "BASE64_UNCOMPRESSED_P256_POINT"
        )
    ]
)
let manager = APProvisionManager(configuration: configuration)
let state = await manager.initialize()
```

`APConfiguration` reads `CFBundleShortVersionString` and `CFBundleVersion` by default. Pass `appVersion` and `buildNumber` explicitly if your bundle does not provide them.

### 2. Observe state

```swift
Task {
    for await state in await manager.states() {
        switch state {
        case .authorized, .unrestricted:
            // Show protected content.
        case .authorizationRequired, .validatingCode:
            // Show access-code entry UI.
        default:
            // Show a state-specific screen or message.
        }
    }
}
```

`states()` and `summaries()` emit the current value first. `APAccessManager` wraps the summary stream for SwiftUI observation.

### 3. Redeem an access code

```swift
do {
    let state = try await manager.redeemCode("APP-XXXX-XXXX")
    if state.allowsAccess {
        // Authorized.
    }
} catch let error as APError {
    // error.userFacingMessage is safe to display.
}
```

Invalid input is rejected locally before any network call. The server is authoritative for redemption. On success the SDK verifies the signed authorization token against the pinned public keys, checks that token claims match the response, stores the session in the Keychain and publishes `.authorized`. On failure the previous access state is preserved or mapped to a safe state, and an `APError` is thrown.

### 4. Refresh

```swift
let state = await manager.refreshAccess()
```

Call on foreground entry or periodically. Concurrent calls share one refresh operation. Refresh verifies the signed policy and session with the server, re-evaluates local policy, and either keeps `.authorized` or moves to an appropriate state. When the server is unreachable, offline rules apply (see [OfflineAuthorization.md](OfflineAuthorization.md)).

### 5. Sign out / clear authorization

```swift
try await manager.clearAuthorization()
```

The SDK removes local authorization from the Keychain first, then best-effort revokes the session on the server. A revoked session cannot be revived by an attacker who copied the token, because the server keeps session state.

### 6. Diagnostics

```swift
let health = await manager.health()
let events = await manager.diagnosticEvents()
```

Diagnostics are bounded and redacted. Nothing leaves the device automatically.

## Initialization behavior

`initialize()`:

1. Loads the cached policy and stored authorization from the Keychain namespace (`<applicationID>.<environment>`).
2. Verifies cached tokens locally against the pinned keys and current time.
3. Evaluates the cached policy (or requests the remote policy when none is usable).
4. If the policy allows unrestricted access, publishes `.unrestricted`.
5. If a valid stored authorization exists and still satisfies the policy, publishes `.authorized`; otherwise reports the specific state (expired, revoked, version restricted, policy changed).
6. Registers device metadata with the server when `registersDeviceOnInitialize` is true (default).
7. Falls back to offline authorization when the network is unavailable and the cached policy and session permit it; otherwise publishes `.offlineRestricted` or `.unavailable`.

Concurrent `initialize()` calls share one operation. `currentAccessState`, `currentSummary` and `currentPolicy` expose the latest values.

## Access gating

Use `state.allowsAccess` (`.authorized` or `.unrestricted`) to gate protected UI and work. Use `state.requiresAccessCode` (`.authorizationRequired` or `.validatingCode`) to show code entry. Handle the remaining states explicitly:

- `.maintenance` - show `summary.message` (the policy's maintenance/lockdown message).
- `.versionRestricted` - prompt the user to update; `summary.requiredMinimumVersion` and `requiredMinimumBuild` are available.
- `.authorizationExpired`, `.authorizationRevoked`, `.deviceRestricted` - explain and direct the user to request a new code or contact support.
- `.configurationError` - an integration or configuration problem; check the application ID, keys, server URL and bundle identifier. Do not show a code field.
- `.offlineRestricted`, `.unavailable` - network required or service temporarily unavailable.

## Security notes

- The package does not log codes, tokens or secrets. Error messages are safe for display.
- Pinned public keys come only from your configuration. Tokens signed by any other key are rejected. Unknown `kid`, wrong `alg`, wrong `typ`, malformed signatures, wrong application/environment and expired tokens all fail verification.
- `allowsInsecureHTTP` permits `http://` server URLs for local development only. Production integrations must use HTTPS.
- The SDK never persists access codes. Only the signed authorization session and last verified policy are stored, in the Keychain.
- A modified app binary can bypass client checks. See [ThreatModel.md](ThreatModel.md).

## Example integration

See `Examples/Integration/APManager.swift` for a copyable wrapper with `@Observable` state, `start()`, `redeem(code:)`, `refresh()`, `signOut()` and a SwiftUI root-view example.
