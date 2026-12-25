# Testing

Two test suites cover the repository: Swift package tests for the SDK and Vitest tests for the console. Both run locally without network access or real credentials.

## One command

From the repository root:

```bash
./Scripts/verify.sh
```

This runs, in order: `swift build`, `swift test`, then in `Console`: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. It stops at the first failure.

## Swift package

```bash
swift build
swift test
```

The suite in `Tests/AppProvisionKitTests` injects a `MockTransport`, `InMemorySecureStore`, `TestClock`, `TestTokenFactory` and `FakeProvisionServer` through the package's internal dependency-injection initializer. No network or Keychain access is needed. Areas covered include:

- configuration validation and defaults,
- secure store persistence behavior,
- token security (ES256 verification, tampering, wrong keys, expiry),
- networking (request building, decoding, retry policy, error mapping),
- policy evaluation for every mode and version comparison,
- access state transitions and observation,
- session validation and persistence,
- offline authorization windows and limits,
- concurrent initialize/refresh and state streams.

The last recorded local run is 123 tests with 0 failures. Run `swift test` to confirm the current count.

## Console tests

```bash
cd Console
npm test
```

Vitest 5 runs in Node with jsdom used only for UI files (`// @vitest-environment jsdom`). Test files:

| File | Coverage |
| --- | --- |
| `tests/server/core.test.ts` | Service-level behavior against `MemoryBlobDriver`: application/policy isolation, code generation and formatting, digest-only storage, one-time plaintext, custom code validation and duplicates, scheduled/expired/disabled/revoked states, idempotency, atomic `maxRedemptions` under concurrent redemption, rate limits, session verify/refresh/revoke, tampered tokens, expiry, policy revision/generation/revalidation/maintenance/lockdown/private/public, version/account/device-binding/device revocation, code revocation with and without session invalidation, persistence across service re-instantiation, ETag conditional writes and listing pagination, admin login/logout/CSRF/rate limiting, secret redaction in stored Blob objects. |
| `tests/server/routes.test.ts` | Route handlers end to end with `@vercel/blob` mocked in memory and configuration supplied through environment variables: health, error envelope, unauthenticated admin calls, login/session/logout, CSRF failure, application create/detail/patch, code generate/list/get/patch/revoke, policy get/patch, public policy/redeem/verify/refresh/revoke, device register/revoke, session listings/revocation, overview, storage health, activity, settings (asserting no secrets), archive behavior, 503 configuration errors instead of fake storage, and storage failure health reporting. |
| `tests/ui/code-format.test.ts` | Generator alphabet building, entropy/formatting/preview, validation errors and warnings, custom code rules. |
| `tests/ui/components.test.tsx` | ConfirmDialog focus/Escape/busy/closed behavior, Modal close behavior, ErrorNotice retry, Badge/status tone mapping, LoginPage session check, form enablement and error display with a mocked fetch. |

The in-memory Blob driver and mocked `@vercel/blob` module implement the same conditional-write semantics as production (`allowOverwrite: false` creates, ETag `ifMatch` updates, 409/412 conflicts, cursor listing). This is a faithful simulation, not live Vercel Blob.

## Other checks

```bash
cd Console
npm run typecheck   # tsc --noEmit
npm run lint        # ESLint 9 with eslint-config-next flat config
npm run build       # Next.js production build (also type-checks and prerenders static pages)
```

## What is not covered by automated checks

- **Live Vercel Blob**: there is no token in this environment. Actual Blob write/read/list/delete and ETag conflict behavior of the real service is unverified here. Verify in a configured deployment using **Settings -> Check storage health** and a manual redemption smoke test.
- **Deployed smoke test**: no production deployment or domain is part of this repository.
- **Browser end-to-end testing**: UI components are tested in jsdom, but no Playwright/browser click-through runs automatically. UI pages were built and type-checked; interactive behavior in a real browser (layout, navigation, theme, clipboard/download) is not covered by automated tests.
- **Example app build**: `Examples/Integration/APManager.swift` is outside the package target. It was type-checked on macOS with `swiftc -typecheck -swift-version 6 -I .build/out/Products/Debug Examples/Integration/APManager.swift`, but it is not built by `swift build` and was not built inside an iOS app target.
- **Keychain on device**: Swift tests use an in-memory secure store; real Keychain accessibility is exercised only on Apple devices.

## Adding tests

- Server logic belongs in `core.test.ts` using `createTestHarness()`; route behavior belongs in `routes.test.ts`; pure formatting rules in `code-format.test.ts`; interactive components in `components.test.tsx`.
- Keep generated code counts small: scrypt digest creation and verification are intentionally expensive.
- Assert security properties directly (no plaintext in stored objects, no secrets in responses, one-time plaintext, atomic limit).
