# Architecture

AppProvisionKit is a self-contained application-provisioning system. It has three parts:

1. **Swift package** (`Sources/AppProvisionKit`) - an Apple-platform SDK with no UI. Apps embed it to fetch policy, redeem access codes, keep a Keychain-backed authorization session, and evaluate offline access.
2. **Console** (`Console/`) - a Next.js 16 application that serves the public HTTP API, the administrator API, and a browser console. It uses Vercel Blob as its only persistent store.
3. **Operations assets** - `Scripts/` for generating secrets and keys and running verification, `Examples/Integration/` for a reference app-side wrapper, and this `Documentation/` folder.

## Data flow

```text
┌──────────────────────┐        HTTPS + JSON         ┌──────────────────────────────┐
│ Apple app            │ ──────────────────────────► │ Console (Next.js route       │
│ APProvisionManager   │ ◄────────────────────────── │ handlers, server-only)       │
│  - Keychain store    │   policy / authorization    │  - public API  /api/v1/*     │
│  - ES256 verifier    │   tokens (compact JWS)      │  - admin API   /api/v1/admin │
│  - policy evaluator  │                             │  - auth        /api/auth     │
└──────────────────────┘                             └──────────────┬───────────────┘
                                                                    │ private access
                                                                    ▼
                                                     ┌──────────────────────────────┐
                                                     │ Vercel Blob (private store)  │
                                                     │ app-provision-kit/v1/...     │
                                                     └──────────────────────────────┘
```

The console never exposes the Blob token, the signing private key, the administrator password hash, or the session/code secrets to the browser. All public responses are signed tokens or plain JSON status payloads. All admin responses are safe views.

## Swift package layout

| Folder | Responsibility |
| --- | --- |
| `Core` | `AppProvisionKit` identity constants and the optional `APAccessManager` Observation model. |
| `Configuration` | `APConfiguration`, `APTrustedSigningKey`, validation, defaults, environment handling. |
| `Authorization` | `APCodeValidator`, authorization status/result/failure models, code metadata. |
| `Provisioning` | `APProvisionManager` actor: initialization, redeem, refresh, clear, state streams. |
| `Policies` | `APAccessPolicy`, `APPolicyEvaluator`, `APVersionComparison`, policy manager and storage. |
| `Devices` | Installation identity, device registration, revocation status, `APDeviceManager`. |
| `Sessions` | Session models, validation and Keychain-backed persistence. |
| `Security` | JWS verification (ES256 / P-256), claims validation, integrity validator and hooks. |
| `Networking` | `APAPIEndpoint`, `APHTTPTransport`, `APURLSessionTransport`, request builder, retry policy. |
| `Persistence` | `APSecureStore` protocol, `APKeychainManager`, namespaced `APPersistenceManager`. |
| `Diagnostics` | Bounded, redacted in-memory diagnostic events and health status. |
| `Models` | Public core models, API payload/response models, token claims. |
| `Errors` | `APError` and typed sub-errors with safe user-facing messages. |
| `Utilities` | Clock, secure random, version helpers, redaction. |

The package has no third-party dependencies. It uses Foundation, CryptoKit, Security/Keychain, OSLog (where available) and Observation. Swift tools version is 6.0; supported platforms are iOS 17+, macOS 14+, macCatalyst 17+, tvOS 17+, watchOS 10+ and visionOS 1+.

## Console layout

| Path | Responsibility |
| --- | --- |
| `Console/app/api/v1/*` | Public API: health, policy, code redemption, device registration, session verify/refresh/revoke. |
| `Console/app/api/v1/admin/*` | Administrator API, protected by cookie session + CSRF header. |
| `Console/app/api/auth/*` | Login, logout, session view. |
| `Console/app/(pages)` | Console UI: login, dashboard, applications, codes, devices, sessions, policies, activity, settings. |
| `Console/lib/server` | Config, crypto, signing, Blob driver, storage manager, repositories, service layer, auth, HTTP helpers. |
| `Console/lib/client` | Fetch wrapper for the browser. |
| `Console/tests` | Vitest server, route and UI tests. |
| `Console/middleware.ts` | Redirects unauthenticated page requests to `/login`. |

Route handlers are thin. They parse input, call `ProvisioningService`, and map errors to a consistent JSON envelope. Business rules live in the service and repositories so they can be tested without Next.js.

## Token model

- **Policy token**: compact JWS, `ES256`, header `kid` identifying the signing key, payload `typ: "ap-policy"` with the full policy and an expiry of 7 days from issue.
- **Authorization token**: compact JWS, `ES256`, payload `typ: "ap-authorization"` with application, environment, authorization ID, session ID, installation ID, device binding flag, issue/expiry times, policy revision and authorization generation.

Signatures use IEEE P1363 raw `r||s` encoding (64 bytes), which matches CryptoKit's `P256.Signing.ECDSASignature.rawRepresentation`. Keys are P-256. The private key stays on the server in PKCS#8 DER base64; apps embed only the uncompressed 65-byte public point in base64.

## Storage model

Vercel Blob is object storage. The console wraps it in `BlobStorageManager`, which provides:

- atomic create with `allowOverwrite: false`,
- optimistic concurrency with ETag `ifMatch` conditional writes,
- bounded retry loops for read-modify-write updates,
- prefix listing with cursor pagination.

All records live under the `app-provision-kit/v1` namespace. Paths and record formats are described in [BlobStorage.md](BlobStorage.md). There is no relational database, no local disk fallback, and no in-memory fallback in production. The in-memory Blob driver exists only in tests.

## Trust boundaries

- **App binary**: untrusted. It holds public keys and no secrets. Client-side enforcement is a product feature, not a security barrier.
- **Console server**: trusted. It holds all secrets, signs tokens, and validates every request against Blob state.
- **Vercel Blob**: trusted private storage. Read/write token is server-only.
- **Administrator browser**: trusted after authentication. Session is an HttpOnly cookie; every mutation requires a CSRF header. Admin responses omit digests and secrets.

See [SecurityModel.md](SecurityModel.md) and [ThreatModel.md](ThreatModel.md) for the full analysis.
