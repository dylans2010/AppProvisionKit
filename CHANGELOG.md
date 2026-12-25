# Changelog

All notable changes to AppProvisionKit are documented here.

## [1.0.0] - 2026-12-25

### Added

#### Swift package

- Swift 6 package for iOS 17+, macOS 14+, macCatalyst 17+, tvOS 17+, watchOS 10+ and visionOS 1+; no UI and no third-party dependencies.
- `APProvisionManager` actor: shared initialization and refresh, code redemption with idempotency keys, session verification, policy refresh, local/remote authorization clearing, `AsyncStream` states and summaries, diagnostics.
- `APConfiguration` validation, trusted P-256 signing keys, environment selection, network/retry configuration, optional integrity provider hook.
- ES256 compact JWS verification with pinned keys and claim checks for policy and authorization tokens.
- Policy evaluator for all eight modes, version/build minimums, account restrictions, offline windows, revalidation and device binding.
- Keychain-backed secure store abstraction, namespaced persistence, installation identity management, device registration.
- Bounded, redacted diagnostics and health status.
- Dependency-injection initializer for tests; Swift suite with mock transport, in-memory store, test clock and signed token fixtures.

#### Console and server

- Next.js 16 / React 19 / TypeScript console with app shell, sidebar application and environment selectors, theme toggle, toasts, accessible dialogs and responsive layout.
- Pages: login, overview, applications, access codes (generate/custom with live format preview, one-time plaintext panel with copy and export, filters, edit, disable/reactivate, revoke with optional session invalidation), devices (revoke with session cascade), sessions (revoke), policies (all fields, confirmation for invalidating sessions), activity (scope toggle, local filter, pagination), settings (public config, storage health check, limitations).
- Admin authentication: scrypt password hash, server-side session records, HttpOnly SameSite=Lax cookie, CSRF header, persistent login rate limiting, logout, session view.
- Public API: health, policy, code redemption, device registration, session verify/refresh/revoke, with a consistent error envelope.
- Admin API: applications, codes (list/create/get/patch/revoke), policy, devices (list/revoke), sessions (list/revoke), activity, overview, storage health, settings.
- Vercel Blob driver (`@vercel/blob`, private access) with atomic creates, ETag conditional updates, bounded retries, cursor listing and health probe. No fallback storage; missing configuration fails with 503.
- Access code generation with CSPRNG, format validation, entropy floor and warnings; custom code rules; keyed HMAC lookup index and salted scrypt digest storage; one-time plaintext.
- Atomic redemption claims: max redemption limit, idempotency (last 20 keys per code, bound to installation), scheduled/expired windows, revoked/disabled blocks, device revocation block, per-IP and per-installation rate limits.
- Policy revision and authorization generation handling; session invalidation on generation changes; code revocation with optional session invalidation.
- Audit trail for admin actions and redemptions, with safe details and no secrets.
- Website security headers and login-page redirect middleware.

#### Tests

- Vitest server tests over an in-memory Blob driver with Vercel conditional-write semantics: isolation, codes, limits under concurrency, idempotency, sessions, policy modes, device revocation, persistence across service re-instantiation, ETag conflicts, pagination, admin auth and secret redaction.
- HTTP route tests with `@vercel/blob` mocked and environment-configured handlers: full admin and public flow, error envelope, CSRF, auth, configuration failures, storage failure health.
- Code-format unit tests and jsdom UI tests for dialogs, error notices, badges and the login page.

#### Operations and documentation

- `Examples/Integration/APManager.swift` and README.
- Scripts: `generate-admin-password-hash.mjs`, `generate-secrets.mjs`, `generate-signing-keys.mjs`, `verify.sh`.
- 18 documentation files under `Documentation/`, DocC catalog, README, this changelog, SECURITY.md and IMPLEMENTATION_REPORT.md.
- Console `.env.example`.
