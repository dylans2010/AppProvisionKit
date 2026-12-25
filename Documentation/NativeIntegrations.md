# Native Apple Framework Integration

The Swift package uses native Apple frameworks where they add real value, guarded by `#if canImport(...)` and availability checks so the package stays portable and headless. No third-party Swift dependencies are used. No SwiftUI views, UIKit controllers, or AppKit windows are shipped.

## Security (Keychain Services)

Used by `APKeychainSecureStore`, `APDeviceKeyManager`, and `APDeviceTrustManager` for:

- authorization tokens and session state,
- installation identifiers,
- proof-of-possession private keys,
- sensitive local state (announcement dismissals, access-request tokens, cached snapshots).

Keys are stored per service (`APConfiguration.keychainService`) and protected with device-only accessibility where available. Minimal Keychain operations are used per refresh cycle. If Keychain is unavailable, the SDK reports a storage diagnostic instead of silently writing to plaintext files.

## CryptoKit

Used for:

- ES256 signature verification of policy tokens, authorization tokens, and `ap-snapshot` JWS tokens with pinned trusted keys (`APTokenVerifier`, `APSnapshotValidator`),
- P-256 key generation, ECDSA signing for proof of possession, and public key export (`APDeviceKeyManager`),
- SHA-256 hashing (rollout buckets, snapshot revisions, hashing helpers) via CryptoKit where imported.

No custom cryptographic primitives are implemented.

## DeviceCheck (App Attest)

`APAppAttestService` and `APDeviceIntegrityProvider` (`Sources/AppProvisionKit/Integrity/APDeviceIntegrity.swift`) provide optional wrappers:

```swift
if APAppAttestService.isSupported {
    let keyID = try await APAppAttestService.generateKey()
    // Your backend must verify attestation; the console has no verification endpoint.
}
```

- Unsupported platforms (`isSupported == false`) are **never** treated as trusted.
- **Server-side attestation verification is not implemented** in the console. See [InfrastructureLimitations.md](InfrastructureLimitations.md).

## LocalAuthentication

`APBiometricAuthorizer` (`Sources/AppProvisionKit/Integrations/APNativeIntegrations.swift`) wraps `LAContext`:

```swift
let ok = try await APBiometricAuthorizer.authorize(reason: "Confirm export", policy: .biometricsOrPasscode)
```

- Prompts happen **only** when you call `authorize(...)`. The SDK never triggers biometric prompts automatically.
- Biometric authentication is a local user-presence check and **must not substitute for server-side authorization**.
- `isBiometricAuthenticationAvailable`, `isDeviceOwnerAuthenticationAvailable`, and `biometryDescription` let you tailor your own UI.

## Network

- `APNetworkInspector` uses `NWPathMonitor` to publish an advisory `APNetworkPathSnapshot` (`isConnected`, `isExpensive`, `isConstrained`, `interfaceTypes`). Access it via `manager.provision.networkInspector` (or create your own).
- Connectivity is **advisory only**: a satisfied path does not guarantee your backend is reachable, and an unsatisfied path does not replace server authorization.
- The networking layer uses `URLSession` with bounded retries and timeouts (`APNetworkConfiguration`).

## Observation

- `APObservableState` (`Sources/AppProvisionKit/Integrations/APNativeIntegrations.swift`) and `APAccessManager` (`Core/APAccessManager.swift`) bridge SDK state into Swift `@Observable` types on supported platforms (`#if canImport(Observation)`).
- The SDK itself does not require SwiftUI; you can use `manager.states()` / `manager.summaries()` AsyncStreams or the unified `events` stream instead.

## OSLog

- `APLogConfiguration` sets log level, subsystem, and redaction (default redacted).
- `APDiagnosticsManager` records bounded, structured events with privacy-conscious messages and redacts tokens, codes, and signature-like strings before logging. Diagnostics never leave the device automatically.

## BackgroundTasks

- `APBackgroundRefresh` provides opt-in hooks for developer-managed background refresh: `schedule(identifier:earliestBeginDate:)` and `run(task:manager:)`.
- The SDK does **not** automatically register background task identifiers and does not modify your app's entitlements or `Info.plist`. You must add the `BGTaskSchedulerPermittedIdentifiers` entry and register your handler in your app.

## AppIntents

- `APAppIntentBridge` is a headless value type for developer-created App Intents: `refresh(using:)`, `redeem(code:using:)`, `isCapabilityGranted(_:using:)`, `updateState(using:)`, returning small `Result` values.
- The SDK does **not** register application-specific intents automatically. Create `AppIntent` types in your app and call the bridge.

## CoreImage (QR)

`APAccessCodeQR.pngData(for:scale:)` generates QR images locally with CoreImage (`#if canImport(CoreImage)`). No external QR service is called and the package includes no QR scanner. The console generates QR codes locally in the browser with a pure TypeScript encoder.

## Platform availability quick reference

| Framework | Guard | Notes |
| --- | --- | --- |
| Security / Keychain | `#if canImport(Security)` | Required for secure storage on Apple platforms. |
| CryptoKit | `#if canImport(CryptoKit)` | Token verification, PoP keys, hashing. |
| DeviceCheck | `#if canImport(DeviceCheck)` + availability | Optional App Attest; no server verification yet. |
| LocalAuthentication | `#if canImport(LocalAuthentication)` | Explicit biometric calls only. |
| Network | `#if canImport(Network)` | NWPathMonitor advisory inspector. |
| Observation | `#if canImport(Observation)` | `@Observable` state wrappers. |
| OSLog | `#if canImport(OSLog)` | Structured redacted logs. |
| BackgroundTasks | `#if canImport(BackgroundTasks)` | Developer-registered hooks only. |
| AppIntents | `#if canImport(AppIntents)` | Headless bridge; you define intents. |
| CoreImage | `#if canImport(CoreImage)` | Local QR PNG generation. |

> **Verification status:** Apple-framework code paths were not compiled or run on Apple SDKs in the build environment used for this expansion (Linux only). See [InfrastructureLimitations.md](InfrastructureLimitations.md).

Related: [DeviceTrust.md](DeviceTrust.md), [ProofOfPossession.md](ProofOfPossession.md), [Diagnostics.md](Diagnostics.md), [SwiftSDK.md](SwiftSDK.md).
