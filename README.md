# AppProvisionKit

Self-contained, developer-owned application provisioning and remote application control for Apple platforms. A headless Swift 6 SDK (no UI, no third-party dependencies) plus a Next.js administrator console and server that uses **your own private Vercel Blob store** as its only persistent store.

- **Swift SDK** (`Sources/AppProvisionKit`, imported as `import AppProvisionKit`) — signed remote policy, access codes, access requests, provisioning profiles, access groups, custom capabilities, feature flags, typed remote configuration, release channels, update policies, deterministic rollouts, maintenance and emergency controls, announcements, scheduling evaluation, device proof of possession, application snapshots, event observation, security center view, and developer diagnostics.
- **Console** (`Console/`) — public API, admin API, grouped web console, first-launch onboarding, Vercel Integration Manager, webhooks, security center, admin roles and optional TOTP, Vercel Blob persistence, tests.
- **Operations** (`Scripts/`, `Documentation/`, `Examples/`) — secret and key generation, verification script, full documentation, copyable `APManager.swift` example.

AppProvisionKit is self-hosted: every developer owns and pays for their own Vercel account, project, private Blob store, credentials, and deployment. Nothing in the Swift package contacts infrastructure owned by the creator of AppProvisionKit.

## Platform capabilities

| Area | What you get | Guide |
| --- | --- | --- |
| Provisioning profiles | Reusable policy/entitlement bundles with deterministic precedence; explicit deny wins. | [ProvisioningProfiles.md](Documentation/ProvisioningProfiles.md) |
| Access groups | Application/organization groups with capabilities, profiles, restrictions, targeting, memberships. | [AccessGroups.md](Documentation/AccessGroups.md) |
| Capabilities | Custom capability identifiers (not Apple entitlements), grants, expiry, dependencies, deny precedence. | [Capabilities.md](Documentation/Capabilities.md) |
| Advanced access codes | Templates, campaigns, universal codes, upgrades, dependencies, rotation, QR (local), provisioning links, exports. | [AdvancedAccessCodes.md](Documentation/AdvancedAccessCodes.md) · [CodeTemplates.md](Documentation/CodeTemplates.md) · [CodeCampaigns.md](Documentation/CodeCampaigns.md) · [UniversalAccessCodes.md](Documentation/UniversalAccessCodes.md) |
| Access requests | Code-less request, admin approval/denial/revocation, one-time installation-bound claim. | [AccessRequests.md](Documentation/AccessRequests.md) |
| Feature flags | Typed remote flags with targeting, rollouts, expiry, explicit defaults; never grant capabilities. | [FeatureFlags.md](Documentation/FeatureFlags.md) |
| Remote configuration | Typed, validated, revisioned configuration with drafts, staged publish, rollback, comparison; no executable code or secrets. | [RemoteConfiguration.md](Documentation/RemoteConfiguration.md) |
| Release channels | Built-in and custom channels, restrictions, overrides, promotion (no secrets copied). | [ReleaseChannels.md](Documentation/ReleaseChannels.md) |
| Update policies | Headless update requirements, platform/channel policies, version comparator. | [UpdatePolicies.md](Documentation/UpdatePolicies.md) |
| Gradual rollouts | Deterministic SHA-256 bucket assignment, scheduled changes, suspension/cancellation; adoption is advisory. | [GradualRollouts.md](Documentation/GradualRollouts.md) |
| Maintenance & emergency | Scoped maintenance windows, restricted access, emergency revocation/suspension. | [Maintenance.md](Documentation/Maintenance.md) |
| Announcements | Targeted, time-windowed messages with local dismissal; your app renders UI. | [Announcements.md](Documentation/Announcements.md) |
| Scheduled operations | Time-based effective state vs worker-required execution; explicit scheduler endpoint. | [ScheduledOperations.md](Documentation/ScheduledOperations.md) |
| Device trust & PoP | Installation keys (Keychain), challenge-response P-256 PoP, replay protection, optional App Attest hooks. | [DeviceTrust.md](Documentation/DeviceTrust.md) · [ProofOfPossession.md](Documentation/ProofOfPossession.md) |
| Native integrations | Keychain, CryptoKit, LocalAuthentication (explicit), Network, Observation, OSLog, BackgroundTasks hooks, AppIntents bridge, local CoreImage QR. | [NativeIntegrations.md](Documentation/NativeIntegrations.md) |
| Security Center | Persisted security events with redaction, security policy, deterministic (non-fraud) risk assessment. | [SecurityCenter.md](Documentation/SecurityCenter.md) |
| Webhooks | Signed deliveries, SSRF protection, bounded retries, secret rotation, redaction, delivery log. | [Webhooks.md](Documentation/Webhooks.md) |
| Snapshots & events | Single signed snapshot (public/authorized sections), monotonic revocation guard, unified event stream. | [ApplicationSnapshots.md](Documentation/ApplicationSnapshots.md) · [EventObservation.md](Documentation/EventObservation.md) |
| Diagnostics | Structured redacted reports, inspectors, test-only policy simulator. | [Diagnostics.md](Documentation/Diagnostics.md) |
| Storage | Versioned `app-provision-kit/v1/` per-record JSON objects, ETag concurrency, additive migrations. | [StorageArchitecture.md](Documentation/StorageArchitecture.md) |
| Developer-owned Vercel | Console Vercel Integration Manager (OAuth or manual token), onboarding wizard, local or deployed console. | [VercelIntegration.md](Documentation/VercelIntegration.md) · [SelfHosting.md](Documentation/SelfHosting.md) |

## Quick start

### 1. Your Vercel Blob store

Create a **private** Vercel Blob store in **your own** Vercel account and copy its read/write token (`BLOB_READ_WRITE_TOKEN`). You can also connect via **Settings → Vercel Integration** in the console (OAuth with your own integration credentials, or manual token). See [VercelIntegration.md](Documentation/VercelIntegration.md).

### 2. Console (local)

```bash
cd Console
npm ci
cp .env.example .env.local
# From the repository root:
#   node Scripts/generate-secrets.mjs
#   node Scripts/generate-signing-keys.mjs key-2026-01
#   node Scripts/generate-admin-password-hash.mjs
# Fill .env.local with the outputs and your BLOB_READ_WRITE_TOKEN.
npm run dev
```

Open `http://localhost:3000`, sign in, and follow the first-launch **Onboarding** wizard (`/onboarding`) or skip it: connect Vercel (optional), verify storage, register an application, and copy your `APManager.swift` snippet. See [SelfHosting.md](Documentation/SelfHosting.md).

The console can also generate fresh security credentials once (**Developer Infrastructure → API Credentials**), but it never stores them.

### 3. Swift SDK

```swift
import AppProvisionKit

let configuration = APConfiguration(
    applicationID: "ap_app_...",
    bundleIdentifier: Bundle.main.bundleIdentifier ?? "com.example.app",
    environment: .production,
    serverURL: URL(string: "https://provision.example.com")!, // your backend
    trustedSigningKeys: [
        APTrustedSigningKey(keyID: "key-2026-01", publicKeyBase64: "BASE64_PUBLIC_KEY")
    ]
)
let manager = APProvisionManager(configuration: configuration)
let state = await manager.initialize()
if state.requiresAccessCode {
    _ = try await manager.redeemCode("APP-XXXX-XXXX")
}
if state.allowsAccess {
    let enabled = await manager.features.isEnabled("new.search.engine", default: false)
    let interval = await manager.remoteConfiguration.integer("refresh.interval", default: 60)
    let permitted = await manager.hasCapability(.developerTools)
    _ = (enabled, interval, permitted)
}
```

The package provides no UI. See `Examples/Integration/APManager.swift` for a complete `@Observable` wrapper and [SwiftSDK.md](Documentation/SwiftSDK.md) for subsystem access (`manager.provision.features`, `.remoteConfiguration`, `.capabilities`, `.profiles`, `.groups`, `.releases`, `.updates`, `.announcements`, `.maintenance`, `.rollouts`, `.accessRequests`, `.devices`, `.sessions`, `.state`, `.events`, `.diagnostics`, `.security`).

## Repository layout

| Path | Contents |
| --- | --- |
| `Package.swift`, `Sources/AppProvisionKit` | Swift package (iOS 17+, macOS 14+, macCatalyst 17+, tvOS 17+, watchOS 10+, visionOS 1+). |
| `Tests/AppProvisionKitTests` | Swift tests with injected transport, secure store and clock. |
| `Console/` | Next.js 16 console, public/admin APIs, UI, Vercel Integration Manager, Vitest tests, `public/openapi.yaml`. |
| `Examples/Integration/` | `APManager.swift` reference integration and README. |
| `Scripts/` | Password hash, secrets, signing keys, `verify.sh`. |
| `Documentation/` | 46 guides covering architecture, SDK, configuration, policies, codes, sessions, devices, offline use, security, threats, console, APIs, storage, deployment, operations, testing, troubleshooting and every new subsystem. |
| `SECURITY.md` | Security policy, controls and known limitations. |
| `CHANGELOG.md` | Release history. |
| `IMPLEMENTATION_REPORT.md` / `INFRASTRUCTURE_EXPANSION_REPORT.md` | What was delivered and exactly what was verified. |

## Documentation index

Start with [Architecture](Documentation/Architecture.md), [Self-Hosting](Documentation/SelfHosting.md), and the [Swift SDK Guide](Documentation/SwiftSDK.md).

- **Core guides:** [Configuration](Documentation/Configuration.md), [Access Policies](Documentation/AccessPolicies.md), [Access Codes](Documentation/AccessCodes.md), [Sessions](Documentation/Sessions.md), [Devices](Documentation/Devices.md), [Offline Authorization](Documentation/OfflineAuthorization.md), [Security Model](Documentation/SecurityModel.md), [Threat Model](Documentation/ThreatModel.md).
- **Console & operations:** [Console Guide](Documentation/Console.md), [Public API](Documentation/APIReference.md), [Admin API](Documentation/AdminAPI.md), [Blob Storage](Documentation/BlobStorage.md), [Storage Architecture](Documentation/StorageArchitecture.md), [Vercel Integration](Documentation/VercelIntegration.md), [Self-Hosting](Documentation/SelfHosting.md), [Deployment](Documentation/Deployment.md), [Operations](Documentation/Operations.md), [Testing](Documentation/Testing.md), [Troubleshooting](Documentation/Troubleshooting.md), [Infrastructure Limitations](Documentation/InfrastructureLimitations.md).
- **Expanded subsystems:** [Provisioning Profiles](Documentation/ProvisioningProfiles.md), [Access Groups](Documentation/AccessGroups.md), [Capabilities](Documentation/Capabilities.md), [Advanced Access Codes](Documentation/AdvancedAccessCodes.md), [Code Templates](Documentation/CodeTemplates.md), [Code Campaigns](Documentation/CodeCampaigns.md), [Universal Access Codes](Documentation/UniversalAccessCodes.md), [Access Requests](Documentation/AccessRequests.md), [Feature Flags](Documentation/FeatureFlags.md), [Remote Configuration](Documentation/RemoteConfiguration.md), [Release Channels](Documentation/ReleaseChannels.md), [Update Policies](Documentation/UpdatePolicies.md), [Gradual Rollouts](Documentation/GradualRollouts.md), [Maintenance](Documentation/Maintenance.md), [Announcements](Documentation/Announcements.md), [Scheduled Operations](Documentation/ScheduledOperations.md), [Device Trust](Documentation/DeviceTrust.md), [Proof of Possession](Documentation/ProofOfPossession.md), [Native Integrations](Documentation/NativeIntegrations.md), [Security Center](Documentation/SecurityCenter.md), [Webhooks](Documentation/Webhooks.md), [Application Snapshots](Documentation/ApplicationSnapshots.md), [Event Observation](Documentation/EventObservation.md), [Diagnostics](Documentation/Diagnostics.md).

## Verify locally

```bash
cd Console && npm run typecheck && npm run lint && npm test && npm run build
# On macOS with Xcode:
swift build && swift test
```

`./Scripts/verify.sh` runs the Swift build/tests on macOS and the console checks. See [Testing.md](Documentation/Testing.md).

**Verification status of the current expansion:** the console (typecheck, lint, Vitest server/route/UI tests and production Next.js build) is verified locally. The Swift package and Apple-platform builds could **not** be compiled or tested in the Linux build environment used for this work; Swift sources were syntax-checked with `swiftc -parse`. Live Vercel OAuth/Blob calls were not exercised. See [INFRASTRUCTURE_EXPANSION_REPORT.md](INFRASTRUCTURE_EXPANSION_REPORT.md) and [InfrastructureLimitations.md](Documentation/InfrastructureLimitations.md) for exact results, unverified items, and remaining configuration.

## Security summary

- Vercel Blob is private and server-only. The Blob token, signing private key, password hashes, session secret, code hash secret, and Vercel access token never reach the browser or an app. Stored Vercel credentials are encrypted at rest (AES-256-GCM).
- Access codes are stored only as a keyed HMAC lookup index and salted scrypt digest. Plaintext is shown once (at creation or rotation) and never stored.
- Policy, authorization, snapshot, and proof tokens are compact JWS ES256 signed by the server and verified with pinned public keys, bound to application, environment, installation, expiry, and generation/revision.
- Admin authentication uses a server-side session behind an HttpOnly SameSite=Lax cookie, CSRF header on mutations, persistent login rate limiting, scrypt hashing, role-based permissions (`owner`/`admin`/`operator`/`viewer`), optional TOTP MFA (RFC 6238), and sensitive-operation confirmation (`confirm: true`).
- Redemption limits, idempotency, access-request claims, rate limits, and device challenge consumption use ETag conditional writes and fail closed.
- Webhooks are HTTPS-only with DNS/private-address SSRF blocking, signed payloads, secret rotation with grace window, redaction, and bounded retries.
- No fake storage fallback, no placeholder API, no automatic deployment.

Read [SECURITY.md](SECURITY.md) and the [Threat Model](Documentation/ThreatModel.md) before deploying.

## Limits to know

- Vercel Blob is object storage, not a transactional database. Multi-object operations are sequences of conditional writes; see [StorageArchitecture.md](Documentation/StorageArchitecture.md).
- Client-side enforcement can be bypassed by a modified app. Protect valuable backend resources server-side.
- Offline devices learn about revocations/maintenance at their next server contact; bound exposure with a short offline window.
- Webhooks are at-least-once attempts (not exactly-once) and queued deliveries/worker-required schedules run only while the console is running or when triggered.
- App Attest server-side verification is not implemented; unsupported platforms are never auto-trusted; heuristic risk assessment is not fraud detection.
- Live Vercel OAuth/API/Blob persistence and Apple-platform builds/tests are not exercised by this environment's automated checks.
- No deployment automation, external cron configuration, custom domain requirement, native admin app, or public multi-tenant registration is included.
