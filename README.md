# AppProvisionKit

Self-contained application provisioning for Apple platforms. A Swift 6 SDK with no UI, plus a Next.js administrator console and provisioning server that uses Vercel Blob as its only persistent store.

- **Swift SDK** (`Sources/AppProvisionKit`) - signed remote policy, access-code redemption, Keychain-backed sessions, device binding, offline authorization, observable access state, typed diagnostics. No third-party dependencies.
- **Console** (`Console/`) - public API, admin API, browser console, admin authentication, Vercel Blob persistence, tests.
- **Operations** (`Scripts/`, `Documentation/`, `Examples/`) - secret and key generation, verification script, full documentation, copyable `APManager.swift` example.

## Quick start

### 1. Console (local)

```bash
cd Console
npm install
cp .env.example .env.local
# Generate values from the repository root:
#   node Scripts/generate-secrets.mjs
#   node Scripts/generate-signing-keys.mjs key-2026-01
#   node Scripts/generate-admin-password-hash.mjs
# Fill .env.local with the outputs and a private Vercel Blob read/write token.
npm run dev
```

Open `http://localhost:3000`, sign in, register an application, and generate an access code.

### 2. SDK

```swift
import AppProvisionKit

let manager = APProvisionManager(configuration: APConfiguration(
    applicationID: "ap_app_...",
    bundleIdentifier: Bundle.main.bundleIdentifier ?? "com.example.app",
    environment: .production,
    serverURL: URL(string: "https://provision.example.com")!,
    trustedSigningKeys: [
        APTrustedSigningKey(keyID: "key-2026-01", publicKeyBase64: "BASE64_PUBLIC_KEY")
    ]
))

let state = await manager.initialize()
if state.requiresAccessCode {
    // Show your access-code UI, then:
    _ = try await manager.redeemCode("APP-XXXX-XXXX")
}
if state.allowsAccess {
    // Show protected content.
}
```

The package provides no UI. See `Examples/Integration/APManager.swift` for a complete `@Observable` wrapper and SwiftUI root-view example.

## Repository layout

| Path | Contents |
| --- | --- |
| `Package.swift`, `Sources/AppProvisionKit` | Swift package (iOS 17+, macOS 14+, macCatalyst 17+, tvOS 17+, watchOS 10+, visionOS 1+). |
| `Tests/AppProvisionKitTests` | Swift tests with injected transport, secure store and clock. |
| `Console/` | Next.js 16 console, public/admin APIs, UI, Vitest tests. |
| `Examples/Integration/` | `APManager.swift` reference integration and README. |
| `Scripts/` | Password hash, secrets, signing keys, `verify.sh`. |
| `Documentation/` | 18 guides: architecture, SDK, configuration, policies, codes, sessions, devices, offline, security, threats, console, APIs, storage, deployment, operations, testing, troubleshooting. |
| `SECURITY.md` | Security policy and reporting. |
| `CHANGELOG.md` | Release history. |
| `IMPLEMENTATION_REPORT.md` | What was delivered and exactly what was verified. |

## Documentation

Start with [Documentation/Architecture.md](Documentation/Architecture.md), then:

- [Swift SDK Guide](Documentation/SwiftSDK.md)
- [Configuration](Documentation/Configuration.md)
- [Access Policies](Documentation/AccessPolicies.md)
- [Access Codes](Documentation/AccessCodes.md)
- [Sessions](Documentation/Sessions.md)
- [Devices](Documentation/Devices.md)
- [Offline Authorization](Documentation/OfflineAuthorization.md)
- [Security Model](Documentation/SecurityModel.md) and [Threat Model](Documentation/ThreatModel.md)
- [Console Guide](Documentation/Console.md)
- [Public API](Documentation/APIReference.md) and [Admin API](Documentation/AdminAPI.md)
- [Blob Storage](Documentation/BlobStorage.md)
- [Deployment](Documentation/Deployment.md), [Operations](Documentation/Operations.md), [Testing](Documentation/Testing.md), [Troubleshooting](Documentation/Troubleshooting.md)

## Verify locally

```bash
./Scripts/verify.sh
```

Runs Swift build and tests, then console typecheck, lint, Vitest tests and a production Next.js build.

Individual commands:

```bash
swift build && swift test
cd Console && npm run typecheck && npm run lint && npm test && npm run build
```

## Security summary

- Vercel Blob is private and server-only. The Blob token, signing private key, password hash, session secret and code hash secret never reach the browser or an app.
- Access codes are stored only as a keyed HMAC lookup index and a salted scrypt digest. Plaintext is shown once at creation and never stored.
- Policy and authorization tokens are compact JWS ES256 signed by the server and verified with pinned public keys. Tokens carry application, environment, installation, expiry, policy revision and generation.
- Admin authentication uses a server-side session record behind an HttpOnly SameSite=Lax cookie, a CSRF header on every mutation, persistent login rate limiting and scrypt password hashing.
- Redemption limits and idempotency are enforced atomically with ETag conditional writes on the code record.
- There is no fake storage fallback, no placeholder API and no automatic deployment.

Read [SECURITY.md](SECURITY.md) and the [Threat Model](Documentation/ThreatModel.md) before deploying.

## Limits to know

- Vercel Blob is object storage, not a transactional database. Multi-object operations are sequences of conditional writes; see [Blob Storage](Documentation/BlobStorage.md).
- Client-side enforcement can be bypassed by a modified app. Protect valuable backend resources server-side.
- Offline devices learn about revocations at their next server contact; bound exposure with a short offline window.
- Live Vercel Blob persistence is not exercised by this repository's automated tests (they use an in-memory driver and a mocked Blob module). Verify it in a configured deployment.
- No deployment automation, CI workflow, native admin app or domain setup is included.
