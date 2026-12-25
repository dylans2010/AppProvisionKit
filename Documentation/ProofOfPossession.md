# Proof of Possession

Proof of possession (PoP) binds an installation to a cryptographic key pair so the server can verify that the client presenting a challenge response really holds the private key. It protects against token reuse, installation impersonation, and replay of captured responses.

No custom cryptography is used: keys are P-256 (ES256) generated with CryptoKit/Security; signatures use ECDSA-SHA256 in DER encoding; the server verifies with Node's `crypto` ECDSA verification.

## Key generation and storage

`APDeviceKeyManager` (CryptoKit `P256.Signing`, Keychain via `APSecureStore`):

- Generates an installation-specific P-256 key pair. On devices where a hardware-backed key is available and configured, it uses that; otherwise it falls back to a software key stored in Keychain.
- `hardwareBacked` reports whether the stored key is actually hardware-backed. Only claim hardware protection when this returns `true`/`isHardwareBacked()` returns `true`.
- The public key is exported as **SPKI DER**, base64 encoded (`publicKeyBase64()` / `existingPublicKeyBase64()`), matching what the server accepts. The private key never leaves Keychain; `sign(_:)` produces a DER ECDSA signature.
- `deleteKey()` removes the key (use with care: registered devices keep the old public key until re-registered with a new one). `keyDescription()` returns non-sensitive metadata.

Keychain items use `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`-style protection supplied by the SDK on Apple platforms; the private key is not synchronized or backed up to other devices.

## Registration

Send the public key on device registration (`POST /api/v1/devices/register`):

```json
{
  "context": { "...": "APContextPayload fields" },
  "platform": "iOS",
  "osVersion": "18.0",
  "publicKey": "<base64 SPKI DER public key>"
}
```

The server validates that the key is an EC P-256 SPKI key (`importDevicePublicKey` also accepts uncompressed x9.63 65-byte keys starting with `0x04` for compatibility) and stores it with `keyRegisteredAt`. Registering a key does not mark the installation trusted. Re-registering replaces the stored key.

## Challenge-response

1. **Request a challenge:** `POST /api/v1/devices/challenge` with `{ context, purpose }`. Purposes: `proof_of_possession` (default), `sensitive_operation`, `session_binding`. Requires a registered key, a non-revoked device, and fewer than 12 open challenges for the installation. Returns:

```json
{
  "challengeId": "ap_chl_...",
  "nonce": "<random>",
  "purpose": "proof_of_possession",
  "expiresAt": "2026-01-01T00:02:00.000Z",
  "algorithm": "ES256",
  "signingInputTemplate": "apk-pop-v1|ap_chl_...|<nonce>|<applicationId>|production|<installationId>|proof_of_possession"
}
```

Challenges are single-use and expire after **120 seconds**.

2. **Sign the exact signing input** with the P-256 private key: ECDSA over SHA-256 of the UTF-8 string

```text
apk-pop-v1|{challengeId}|{nonce}|{applicationId}|{environment}|{installationId}|{purpose}
```

produce a DER-encoded signature, base64 encode it. Server helper `challengeSigningInput` builds the identical string. The SDK's `signChallenge`/`respond(to:context:)` do this.

3. **Verify:** `POST /api/v1/devices/verify` with `{ context, challengeId, signature }`. The server:

   - checks the challenge exists, is unused, unexpired, and bound to the same application, environment, and installation (scope mismatch records `invalid_application_scope`, `403 challenge_scope_mismatch`);
   - verifies the ECDSA signature against the device's stored public key (also accepts P1363 64-byte signatures);
   - **consumes the challenge atomically** with an ETag conditional write. A concurrent or repeated verification gets `409 challenge_replayed` and a `replay_detected` security event;
   - on failure records `device_verification_failed`, marks the challenge used, and sets device trust state `invalid` (`401 invalid_device_signature`);
   - on success sets trust state `pos_verified` and returns:

```json
{
  "verified": true,
  "challengeId": "ap_chl_...",
  "deviceId": "<installationId>",
  "trustState": "pos_verified",
  "verifiedAt": "...",
  "proofToken": "<ES256 JWS>",
  "expiresAt": "..."
}
```

4. **Proof token (optional sensitive operations):** the returned `proofToken` is a signed JWS with payload `typ: "ap-pop"`, `applicationID`, `environment`, `installationID`, `deviceID`, `challengeID`, `issuedAt`, `expiresAt` (300 seconds). Your backend can call `DeviceProofOfPossession.verifyProofToken(token, { applicationId, environment, installationId })`-style validation (or verify the ES256 JWS with your trusted keys) to gate sensitive operations without re-running the challenge. The token is scoped to one installation, application, and environment; reusing it elsewhere fails.

## Replay and impersonation protections

- Every challenge has a random 192-bit nonce and is single-use (atomic consume). Used/expired challenges are rejected.
- Scope binding prevents cross-application, cross-environment, and cross-installation use of a challenge or proof token.
- The request token / authorization token is never sufficient for a PoP-gated action; the signature over the server nonce is required.
- Revoking the device (`device_revoked`) blocks challenges and verification.
- Failed verifications are recorded as security events; repeated failures increase risk assessment.

## Swift API

```swift
let pop = await manager.provision.devices   // APDeviceTrustManager
let challenge = try await pop.requestChallenge(context: context, purpose: "session_binding")
let response = try await pop.respond(to: challenge, context: context)
let verification = try await pop.verifyProofOfPossession(context: context, purpose: "sensitive_operation")
if verification.verified {
    // The server verified possession of this installation's key.
}
```

Standalone managers:

```swift
let keyManager = APDeviceKeyManager(store: secureStore) // uses default Keychain-backed secure store
let publicKey = try keyManager.publicKeyBase64()
let manager = APProofOfPossessionManager(configuration: configuration, keyManager: keyManager, apiClient: apiClient)
let challenge = try await manager.requestChallenge(context: context)
let response = try await manager.respond(to: challenge, context: context)
```

Types: `APDeviceKeyManager`, `APDeviceTrustManager`, `APProofOfPossessionManager`, `APChallenge`, `APChallengeResponse`, `APDeviceTrustState`, `APDeviceIntegrityProvider`.

## Limitations and notes

- The optional `requireProofOfPossession` access-request setting requires a registered key before submitting a request.
- Profile flag `proofOfPossessionRequired` expresses a requirement; the SDK does not block locally without a server-evaluated session, and your backend should enforce PoP for sensitive endpoints it owns.
- App Attest is separate from PoP and its server-side verification is not implemented; see [DeviceTrust.md](DeviceTrust.md) and [InfrastructureLimitations.md](InfrastructureLimitations.md).

Related: [DeviceTrust.md](DeviceTrust.md), [Devices.md](Devices.md), [Sessions.md](Sessions.md), [SecurityCenter.md](SecurityCenter.md).
