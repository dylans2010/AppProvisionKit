# Infrastructure Limitations

This page lists what AppProvisionKit does **not** do or guarantee. It is intentionally blunt so no integrator relies on a property the platform does not provide.

## Verification and environment limits

- **Swift build and tests were not run in the Linux build environment used for this expansion.** Apple SDK frameworks (CryptoKit, Security, OSLog, DeviceCheck, LocalAuthentication, Network, BackgroundTasks, AppIntents, CoreImage) are unavailable there. Swift sources and tests were syntax-checked with `swiftc -parse`; a subset was typechecked against local stubs. Treat Apple builds as unverified until compiled and tested in Xcode / on Apple platforms.
- **Apple device features are not verified here:** Keychain access, Secure Enclave–backed keys, LocalAuthentication prompts, NWPathMonitor, background task scheduling, CoreImage QR rendering, and App Attest behavior require real Apple hardware and OS versions.
- **Live Vercel OAuth and Blob API calls were not exercised.** The Vercel Integration Manager was tested with a mocked `fetch`; Vercel Blob persistence in tests uses an in-memory driver and a mocked `@vercel/blob` module. Validate both against your own Vercel account and Blob store.
- **App Attest server-side verification is NOT implemented.** The Swift package can produce App Attest attestation/assertion data through `APAppAttestService`, but the console has no endpoint that verifies Apple attestation. Do not treat attestation as server-verified trust. Unsupported platforms are never automatically trusted.
- **No live external cron or background worker is deployed.** Scheduled operations that need a worker and webhook retries run only when triggered (console button or `POST /api/v1/admin/system/scheduler/run` / `POST /api/v1/admin/system/webhooks/process`).
- **No interactive browser review was done here.** Console pages were verified by typecheck, lint, unit tests, production build, and a basic `next start` smoke check; interactions were not exercised in a real browser.

## Storage and consistency

- **No multi-record transactions.** Vercel Blob provides per-object atomicity only. Cross-record workflows are sequences of conditional writes with idempotency or fail-closed behavior; see [StorageArchitecture.md](StorageArchitecture.md).
- **Derived counters are not authorization truth.** Rollout adoption observations are advisory. Configured rollout percentages are not usage statistics.
- **No cross-region or cross-store replication.** One Blob store per deployment.
- **Backups and retention are your responsibility** (aside from webhook event cap and manual security-event pruning).
- **Withdrawals are not cascaded automatically across subsystems** except where implemented (for example code revocation can invalidate sessions, emergency policy can revoke sessions and bump authorization generation; device revocation blocks sessions). Deleting a profile does not rewrite existing code records.

## Local server limits

- The console is a single Next.js process. If the computer or server is off, **nothing runs**: no webhook deliveries or retries, no worker-required schedule execution, no background pruning. Time-based effective state (code expiry, announcement/maintenance windows, staged configuration publication, flag activation/expiry, scheduled rollout changes evaluated at time) is computed from server timestamps when the server is available.
- **Offline client apps cannot receive immediate revocation or maintenance updates.** Enforced restrictions apply when the client next contacts the server or receives a signed snapshot; offline access can continue until the cached session/offline window ends. See [OfflineAuthorization.md](OfflineAuthorization.md).
- **Local console cannot guarantee background execution.** Do not rely on it for time-critical revocation.

## Delivery guarantees

- **Webhooks are at-least-once attempts, not exactly-once.** Deliveries are persisted, signed, retried with bounded attempts, and may be duplicated. Receivers must deduplicate by event ID. The first attempt runs during the emitting request; later retries only when the queue is processed. The queue cannot deliver while the server is offline. Auto-disable after repeated consecutive failures stops delivery attempts; manual retry or re-enable is required.
- **Email, SMS, push notifications, and announcement display are not provided.** The SDK exposes data; your app renders UI and decides how to notify users.

## Security and privacy limits

- **Heuristic risk assessment is not fraud detection.** `APSecurityCenter.assess` / `GET .../security/assess` apply documented deterministic thresholds to persisted events; they do not guarantee detection of fraud or attacks.
- **No public multi-tenant registration.** One deployment has one administrator namespace and one shared credential set. Additional administrators are created by an owner; there is no self-service signup, tenant isolation, or account recovery workflow.
- **No device fingerprint collection.** Security events store installation IDs, hashed IP addresses, and bounded metadata only; no hardware fingerprints or contact data are collected by the SDK. Access-request personal fields are collected only when explicitly configured.
- **Client-side SDK policy is not a security boundary.** A modified app can bypass local checks; enforce valuable backend resources on your own server as well.
- **No custom cryptography.** Cryptography uses Keychain, CryptoKit/Node crypto primitives (ES256, AES-256-GCM, SHA-256, HMAC, scrypt) and standard TOTP (RFC 6238). Hardware-backed protection is claimed only when the key was actually created with hardware backing (`hardwareBacked` / `isHardwareBacked`).
- **Snapshots are cached until refreshed.** A stale snapshot never overrides a newer verified revocation/security timestamp, but a client that stays offline cannot know about new revocations.

## Product and distribution limits

- **No UI in the Swift package.** No SwiftUI views, UIKit controllers, AppKit windows, banners, alerts, or modals are created. Biometric prompts happen only on an explicit developer call. Update presentation, maintenance screens, announcements, and access-code entry are yours.
- **No automatic update installation, downloading, or binary distribution.**
- **Remote configuration cannot execute code and must not store credentials.** Secret-looking keys and PEM private keys are rejected; values are data for predefined functionality only.
- **Feature flags never grant capabilities.** Capability evaluation is independent and explicit deny wins.
- **Push/AppIntents/BackgroundTasks identifiers are not registered automatically.** You configure entitlements and task identifiers in your app.
- **QR generation** is local: CoreImage on Apple platforms in the SDK, and a pure TypeScript encoder in the browser in the console. No external QR service is called. The SDK has no QR scanner.
- **No automatic deployment, custom domain requirement, or external database.** The console runs locally or on infrastructure you choose.
- **Compliance with Apple distribution guidelines is your responsibility.** AppProvisionKit is not Apple code-signing entitlements, and feature flags/remote configuration/access codes must not be used to download executable code or circumvent platform purchase rules.

## Unfinished or partial items

- Attestation verification endpoint (see above).
- Configuration index reconstruction is manual.
- Apple-platform compile/test results are pending.
- Live Vercel end-to-end verification is pending.

See [VercelIntegration.md](VercelIntegration.md), [SelfHosting.md](SelfHosting.md), [Webhooks.md](Webhooks.md), [ScheduledOperations.md](ScheduledOperations.md), [SecurityCenter.md](SecurityCenter.md), and [StorageArchitecture.md](StorageArchitecture.md).
