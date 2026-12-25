# Device Trust

Device trust covers installation identity, device binding, proof-of-possession keys, and optional integrity signals. The server is authoritative for whether an installation is authorized, revoked, or trusted; the SDK maintains local trust state and keys.

## Installation identity

- On first use the SDK creates a stable installation identifier (`APDeviceIdentity.installationID`, stored in secure storage, Keychain on Apple platforms). It is not a hardware identifier and is not derived from advertising IDs or fingerprints.
- `manager.registerDevice()` sends installation metadata (`platform`, `osVersion`, `appVersion`, `buildNumber`, optional `publicKey`) to `POST /api/v1/devices/register`. Registration does not grant authorization; the installation still needs a code or approved access request.
- `APProvisionManager.deviceIdentity()` returns the identity (creating it when needed).

## Device binding

When the policy or code requires `deviceBindingRequired`, the authorization session is bound to the installation ID and claims (`deviceBound`) are checked on verify/refresh/snapshot. Presenting a device-bound token from another installation fails (`device_mismatch` / revoked status). Device binding protects against copied tokens; proof of possession adds cryptographic key binding.

## Revocation

- Administrators revoke an installation from **Devices** (`POST /api/v1/admin/applications/{id}/devices/{installationID}/revoke`) or the **Security Center** (`POST /api/v1/admin/system/security/revoke-installation` with `confirm: true`).
- Revocation marks the device revoked, revokes its active sessions, emits `device.revoked`, and causes new redemptions/verifications/snapshots from that installation to fail. `APDeviceTrustManager.markRevoked()` lets the client reflect a verified revocation locally.
- `APDeviceRevocationStatus` models local revocation checks.

## Trust state

`APDeviceTrustState`: `.unverified` (no key or no completed PoP), `.posVerified` (a challenge signature verified), `.invalid` (a failed verification occurred). The server records the same states on the device record (`trustState`, `keyRegisteredAt`, `publicKey`). The presence of a registered key alone does **not** mark an installation trusted; only a successful challenge verification does.

## Integrity (DeviceCheck / App Attest)

- `APDeviceIntegrityProvider` and `APAppAttestService` wrap Apple's DeviceCheck App Attest APIs where available (`#if canImport(DeviceCheck)` and platform availability checks).
- `APAppAttestService.generateKey()`, `attestKey(_:clientDataHash:)`, and `generateAssertion(_:clientDataHash:)` produce App Attest artifacts. `APAppAttestService.isSupported` is `false` on unsupported platforms, and such platforms are **never automatically trusted**.
- **Server-side attestation verification is NOT implemented.** The console has no endpoint that validates Apple attestation or assertions. Do not treat attestation as server-verified trust until you add verification on a backend you control.
- `APConfiguration.integrityProvider` lets you inject an integrity provider; `APProvisioningProfile.securityRequirements.minimumIntegrityLevel` (`none`, `attestation`, `appAttest`) expresses profile requirements. Evaluating them does not replace server verification.

## Native key storage

`APDeviceKeyManager` stores the P-256 private key in Keychain (hardware-backed when available and permitted, with a documented software fallback). `hardwareBacked` / `isHardwareBacked()` report whether the key was actually created with hardware backing — do not claim hardware-backed protection where it was not verified. See [ProofOfPossession.md](ProofOfPossession.md) for the key and challenge protocol.

## Privacy

- The console collects installation ID, platform, OS version, app version/build, public key, timestamps, trust state, and authorization state. Security events may include hashed IP addresses. No advertising identifiers, device fingerprints, or contact lists are collected by the SDK.
- `APDeviceIntegrityProvider` sends nothing by itself; attestation artifacts are returned only to your code.

## Console

**Provisioning → Devices** (`/devices`) lists installations for the selected application/environment with authorization, revocation, and trust information; administrators can revoke devices (with session cascade). **Security Center** adds a cross-application "Revoke installation" action requiring `confirm: true`.

## Swift API

```swift
let trustManager = manager.provision.devices
let trust = await trustManager.trustState
let hardwareBacked = await trustManager.isHardwareBacked()
let registration = try await trustManager.register(context: context, platform: "iOS", osVersion: "18.0")
let proof = try await trustManager.verifyProofOfPossession(context: context)
if proof.verified { /* server verified the key */ }
```

Types: `APDeviceTrustManager`, `APDeviceKeyManager`, `APProofOfPossessionManager`, `APDeviceTrustState`, `APDeviceIntegrityProvider`, `APChallenge`, `APChallengeResponse`, `APDeviceIdentity`, `APDeviceRegistration`.

Related: [ProofOfPossession.md](ProofOfPossession.md), [Devices.md](Devices.md), [NativeIntegrations.md](NativeIntegrations.md), [InfrastructureLimitations.md](InfrastructureLimitations.md).
