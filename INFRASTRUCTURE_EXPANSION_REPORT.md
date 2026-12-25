# AppProvisionKit — Infrastructure Expansion Report

Date: 2026-12-25. This report describes the expansion of AppProvisionKit into a headless provisioning, application-control, security, and governance platform, plus the developer-owned Vercel Integration Manager and self-hosted onboarding.

No commit was created. All changes are in the working tree on branch `freebuff/bc6130c3d3b9c9af9abe71fa`.

## 1. Existing functionality preserved

- The Swift package is still one product (`AppProvisionKit`), Swift 6, no third-party dependencies, and no SwiftUI/UIKit/AppKit views, view controllers, or windows (`grep` check of `Sources/AppProvisionKit` returned no matches).
- Existing `APProvisionManager` APIs still exist: `initialize`, `redeemCode`, `refreshAccess`, `clearAuthorization`, `health`, `states`, `summaries`, device registration, and session verify/refresh.
- Existing console flows are unchanged in behavior: access-code generation/custom codes, redemption, device binding, signed authorization/policy tokens, sessions, policy updates, audit log, and the original admin routes.
- Vercel Blob is still the only persistent store. There is no other database. Storage stays under the versioned namespace `app-provision-kit/v1/`.
- The console still runs locally without a custom domain and is not deployed automatically. No third-party QR service or external infrastructure is called.
- The original 40 console tests still pass unchanged.

## 2. New functionality implemented

### Swift SDK (`Sources/AppProvisionKit`)

| Area | Main types | Files |
| --- | --- | --- |
| Provisioning profiles | `APProvisioningProfile`, `APProvisioningProfileManager`, `APProvisioningProfileConfiguration`, `APProvisioningProfileAssignment`, `APProvisioningProfileEvaluator`, `APProvisioningProfileState` | `Profiles/APProfiles.swift` |
| Access groups | `APAccessGroup`, `APAccessGroupManager`, `APAccessGroupMembership`, `APAccessGroupPolicy`, `APAccessGroupEvaluator` | `AccessGroups/APAccessGroups.swift` |
| Capabilities | `APCapability`, `APCapabilityManager`, `APCapabilitySet`, `APCapabilityGrant`, `APCapabilityPolicy`, `APCapabilityEvaluator`, `APCapabilityStatus`, `APCapabilityID` (`cloudSync`, `developerTools`, …) | `Capabilities/APCapabilities.swift` |
| Advanced access codes | `APCodeTemplate`, `APCodeCampaign`, `APCodeScope`, `APCodeDependency`, `APCodeUpgradePolicy`, `APCodeRotationPolicy`, `APCodeAssignment`, `APProvisioningLink`, `APAccessCodeQR` (CoreImage, local only) | `AccessCodes/APAdvancedAccessCodes.swift` |
| Access requests | `APAccessRequest`, `APAccessRequestManager`, `APAccessRequestConfiguration`, `APAccessRequestStatus`, `APAccessRequestResult`, `APAccessRequestPolicy` | `AccessRequests/APAccessRequests.swift` |
| Feature flags | `APFeatureManager`, `APFeatureFlag`, `APFeatureFlagID`, `APFeatureFlagValue`, `APFeatureFlagEvaluator`, `APFeatureFlagContext`, `APFeatureFlagSnapshot`, `APFeatureFlagAssignment`, `APFeatureFlagUpdate` | `FeatureFlags/APFeatureFlags.swift` |
| Remote configuration | `APRemoteConfigurationManager`, `APRemoteConfiguration`, `APConfigurationKey`, `APConfigurationValue`, `APConfigurationSnapshot`, `APConfigurationSchema`, `APConfigurationValidator`, `APConfigurationUpdate` | `RemoteConfiguration/APRemoteConfiguration.swift` |
| Releases | `APReleaseManager`, `APReleaseChannel`, `APReleaseChannelID`, `APReleaseConfiguration`, `APReleaseMetadata`, `APReleasePolicy` | `Releases/APReleases.swift` |
| Updates | `APUpdateManager`, `APUpdatePolicy`, `APUpdateState`, `APUpdateRequirement`, `APVersionComparator`, `APUpdateMetadata` | `Updates/APUpdates.swift` |
| Rollouts | `APRolloutManager`, `APRollout`, `APRolloutPolicy`, `APRolloutAssignment`, `APRolloutEvaluator`, `APRolloutBucket` | `Rollouts/APRollouts.swift` |
| Maintenance | `APMaintenanceManager`, `APMaintenancePolicy`, `APMaintenanceState`, `APEmergencyPolicy`, `APEmergencyAccessController` | `Maintenance/APMaintenance.swift` |
| Announcements | `APAnnouncementManager`, `APAnnouncement`, `APAnnouncementPriority`, `APAnnouncementAudience`, `APAnnouncementState` | `Announcements/APAnnouncements.swift` |
| Scheduling | `APSchedule`, `APScheduledOperation`, `APScheduleManager`, `APScheduleEvaluator`, `APScheduleState` | `Scheduling/APScheduling.swift` |
| Device trust / PoP | `APDeviceKeyManager`, `APDeviceTrustManager`, `APProofOfPossessionManager`, `APChallenge`, `APChallengeResponse`, `APDeviceTrustState`, `APDeviceIntegrityProvider`, optional App Attest wrapper | `Devices/APDeviceProofOfPossession.swift`, `Integrity/APDeviceIntegrity.swift` |
| Native integrations | `APBiometricAuthorizer` (LocalAuthentication), `APNetworkInspector` (Network), `APBackgroundRefresh` (BackgroundTasks hooks), `APAppIntentBridge`, `APObservableState` | `Integrations/APNativeIntegrations.swift` |
| Security | `APSecurityCenter`, `APSecurityEvent`, `APSecurityEventType`, `APSecuritySeverity`, `APSecurityPolicy`, `APSecurityAssessment`, `APSecurityDiagnostics` | `Security/APSecurityCenter.swift` |
| Events | `APEventManager`, `APEvent`, `APEventSubscription`, `APEventType` | `Events/APEvents.swift` |
| Snapshots | `APApplicationSnapshot`, `APApplicationStateManager`, `APSnapshotRevision`, `APSnapshotValidator` | `Snapshots/APSnapshots.swift` |
| Diagnostics | `APDiagnosticsManager`, `APIntegrationInspector`, `APConfigurationValidator`/`APConfigurationDiagnostics`, `APSecurityDiagnostics`, `APNetworkInspector`, `APStorageDiagnostics`, `APPolicySimulator`, `APEnvironmentInspector`, `APDiagnosticReport` | `Diagnostics/APDeveloperDiagnostics.swift` |

- `APProvisionManager` exposes lazy subsystem accessors: `features`, `remoteConfiguration`, `capabilities`, `profiles`, `groups`, `releases`, `updates`, `rollouts`, `announcements`, `maintenance`, `accessRequests`, `devices`, `sessions`, `state`, `events`, `diagnostics`, `security`, `networkInspector`, plus `hasCapability(_:)` and `activeCapabilities`.
- `initialize`, `redeemCode`, `refreshAccess`, and `clearAuthorization` fetch and verify the signed snapshot when the server provides it, publish compatible data atomically, and ignore snapshot failures so older servers and existing test fakes still work.
- `Examples/Integration/APManager.swift` is rewritten to the requested shape (`let provision`, `accessState`, `init()`, `initialize()`, `redeem(_:)`, `refresh()`, subsystem access examples). It is developer-owned sample code, not part of the package product.
- All cross-platform code uses `#if canImport(...)` and availability checks. Additive public API changes only (for example `APDeviceRegisterPayload.publicKey`, snapshot endpoints, new error case).

### Console server (`Console/lib/server`)

- New services: `advanced-service.ts` (profiles, groups, capabilities, code templates/campaigns, universal codes, rotation, access requests, maintenance, emergency controls, announcements, schedules, audit), `app-control-service.ts` (feature flags, remote configuration, release channels, update policies, rollouts, signed snapshots, security overview, signing keys, integrity), `security-center.ts`, `webhooks.ts`, `vercel.ts`, `entitlements.ts` (effective state, code dependencies, merge, maintenance helpers), `device-pop.ts` (challenge/verify, proof tokens), `admin-trust.ts` (roles, TOTP, stored administrators), `setup-service.ts` (onboarding, credential generation, migrations, storage summary), `admin-router.ts` and `public-api.ts` (route dispatch).
- Existing `service.ts` redemption now enforces universal scope, campaign state, rotation transition deadlines, code dependencies, upgrade merge (`additive` / `replace` / `reject`), entitlements, emergency suspension, and maintenance, and records security events. Session verify/refresh enforce emergency revocation cutoffs and maintenance.
- Public API: `GET /api/v1/snapshot`, `/features`, `/configuration`, `/releases/current`, `/updates`, `/announcements`; `POST /api/v1/access-requests`, `GET|DELETE /api/v1/access-requests/:id`, `POST .../claim`; `POST /api/v1/devices/challenge`, `/devices/verify`; `/devices/register` accepts optional `publicKey` (P-256 SPKI DER or x9.63, base64).
- Admin API: app-scoped catch-all `/api/v1/admin/apps/:id/{resource...}` and system catch-all `/api/v1/admin/system/{resource...}` covering every subsystem, setup, Vercel, webhooks, security, administrators, admin sessions, scheduler, and storage. Runtime validation, standard `{error:{code,message,requestId}}` envelope.

### Console UI (`Console/app`, `Console/components`)

- Grouped sidebar sections exactly as requested: Overview, Provisioning, Application Control, Security, Developer Infrastructure (36 pages total).
- New pages: `/onboarding`, `/system-health`, `/code-templates` (with universal codes, local QR, one-time plaintext), `/code-campaigns`, `/profiles`, `/groups`, `/capabilities`, `/access-requests`, `/feature-flags`, `/remote-configuration`, `/release-channels`, `/update-policies`, `/rollouts`, `/maintenance` (with emergency controls), `/announcements`, `/scheduled-operations`, `/security-center`, `/security-policies`, `/signing-keys`, `/admin-sessions`, `/webhooks`, `/api-credentials`, `/sdk-integration`, `/api-documentation` (+ `Console/public/openapi.yaml`, 21 path entries, 404 lines), `/storage-management`, `/settings/vercel`.
- Reusable `ResourceManager` (list/create/edit/delete/row actions with confirmation, read-only gating for viewers), `CopyBlock`, `QrCode`, `AccountSecurity` (password change, TOTP setup), pure-TS local QR encoder `Console/lib/qr.ts`.
- Existing pages updated: login (TOTP when `mfa_required`), codes (plaintext CSV/JSON/TXT export with warning, safe metadata export via API, local QR gallery), dashboard (setup banner), settings (links and account security). Every visible action calls a real endpoint; loading, empty, error, and permission-denied states exist.

### Vercel Integration Manager and self-hosted onboarding

- `VercelManager` in `Console/lib/server/vercel.ts`: OAuth start/callback (`/api/v1/admin/vercel/callback`) using Vercel's OAuth authorize/token endpoints when the developer sets `AP_VERCEL_CLIENT_ID`/`AP_VERCEL_CLIENT_SECRET`; manual access-token connection as fallback; scope (personal/team), project list/create (explicit `confirm: true`), Blob store list/create (private, explicit `confirm: true`), store selection, validation (marks invalid on 401/403), disconnect, project `BLOB_READ_WRITE_TOKEN` status check.
- Tokens are encrypted at rest with AES-256-GCM using a key derived from `AP_SESSION_SECRET`; only a fingerprint and safe connection view reach the browser. No creator-owned account, URL, or ID is used or hardcoded.
- Onboarding wizard on `/onboarding` uses the real 8-step checklist and actions: connect Vercel, scope, project, Blob store, generate security credentials (shown once, never stored), verify storage, register first application, APManager.swift snippet. "Skip for now" is available.

## 3. Public API additions (summary)

- Swift: all types listed in section 2, plus `APJSONValue`, `APProvisioningProfileResolution`, `APSnapshotError`, optional `APAppAttestService`, `APBiometricAuthorizer`, `APDiagnosticCheck`, `APSimulationScenario`, `APSimulationResult`.
- `APRemoteConfigurationManager` typed reads (for example `integer(_:default:)`, `decode(_:as:default:)`), `APFeatureManager.isEnabled(_:default:)`, `string(_:default:)`, `APUpdateManager.currentState`, `APAnnouncementManager.active`, `APEventManager` async stream, `APProvisionManager` subsystem properties.
- HTTP endpoints: see `Documentation/APIReference.md`, `Documentation/AdminAPI.md`, and `Console/public/openapi.yaml`.

## 4. Console additions

See section 2 (Console UI). It was verified by typecheck, lint, unit tests, production build, and an HTTP smoke check. A later browser walkthrough through the main flows and the bugs it found are in section 15.

## 5. Storage changes

- New per-record JSON prefixes under `app-provision-kit/v1/`:
  - Application level: `applications/{appId}/profiles/`, `profile-assignments/`, `capabilities/`, `capability-grants/`, `groups/`, `group-memberships/`, `code-templates/`, `code-campaigns/`, `releases/`.
  - Environment level: `applications/{appId}/environments/{env}/feature-flags/`, `configuration/`, `release-metadata/`, `update-policy.json`, `rollouts/`, `rollout-observations/`, `maintenance/`, `announcements/`, `schedules/`, `access-requests/`, `security/events/`, `device-challenges/`.
  - Global: `webhooks/subscriptions/`, `webhooks/deliveries/`, `events/`, `security/events/`, `system/vercel/`, `system/administrators/`, `system/admin-sessions/`, `system/setup/checklist.json`, `system/migrations/v1.json`, `system/security/policy.json`.
- Each record is a separate object with `schemaVersion: 1`; no single continuously rewritten application object. Large collections use pagination (`listJson` pages) and list views use scoped prefixes.
- `BlobStorageManager` gained `put` (singleton overwrite) and `putRecordIfExists` (ETag conditional overwrite) next to existing `createJson`, `updateJson`, and ETag delete checks.
- Single-record updates use ETag conditional writes with bounded retries. There is no multi-record transaction; cross-record flows use idempotency keys or fail closed (for example code redemption claim, access request claim, one-time challenge consume).
- Derived rollout observations are advisory only and never used as authorization truth.

## 6. Migration procedures

- Schema stays compatible: all new record fields are additive and optional on existing records (`CodeRecord`, `SessionRecord`, `DeviceRecord`, `AdminSessionRecord`).
- `GET/POST /api/v1/admin/system/setup/migrations` (also on Storage Management and System Health pages) validates application metadata and policy records, reports invalid records, and writes `system/migrations/v1.json` idempotently. No destructive transform is needed for existing v1 data.
- Backups/exports: approved configuration export/import, code metadata export, and raw Blob-store backup remain the developer's responsibility (documented in `Documentation/StorageArchitecture.md`).
- Retention: `POST /api/v1/admin/system/security/prune` prunes old security events; webhook events are capped at 1000 records.

## 7. Security improvements

- Admin roles: `owner` > `admin` > `operator` > `viewer`. Every admin route runs `requireAdminRoute`, which checks the server-side session, idle timeout (2 h), role from stored record or `AP_ADMIN_ROLE`, and CSRF token. Viewer mutations are rejected with `permission_denied`.
- Optional TOTP (RFC 6238, SHA-1, 6 digits, 30 s, ±1 window) with encrypted secret at rest; login returns `mfa_required` when a code is needed; `requireAdminMFA` policy blocks non-enrolled owner/admin logins. Additional administrators can be stored (scrypt password hashes). Self-service password rotation, MFA setup/disable, session list with hashed keys, and session revocation are implemented.
- Sensitive operations require `confirm: true` when `sensitiveOperationConfirmation` is enabled (access request approve/deny/revoke, emergency controls, rollout cancel is audited, channel promotion, project/Blob store creation, installation revocation, configuration rollback/import).
- Device proof of possession: P-256 ECDSA over a single-use, short-lived, installation/application/environment/purpose-bound challenge; DER or P1363 signatures; atomic challenge consume; replay attempts and failed verifications recorded as security events; trust state transitions `unverified` → `pos_verified` / `invalid`; short-lived `ap-pop` proof token (JWS ES256) bound to app/env/installation.
- Webhooks: HTTPS only, no redirects, DNS resolution with private/loopback/link-local/metadata blocking, custom port and credentials rejected, `t=...,v1=...,v1_old=...` HMAC-SHA256 signature with 300 s tolerance and 24 h rotation grace, payload redaction of sensitive keys and token-like strings, bounded retries (3 attempts, backoff 0/60/300 s), auto-disable after 10 consecutive failures, manual retry, test delivery, secret rotation, persisted delivery log.
- Snapshots are ES256 JWS tokens (`typ: "ap-snapshot"`) with public and authorized sections; authorized data requires a valid authorization token and is revalidated against session, device revocation, emergency cutoff, and policy generation in the server.
- Security events are sanitized (token-like strings and secret metadata redacted) and only real persisted events are shown. Risk assessment is deterministic heuristics with a disclaimer; it is not fraud detection.
- Secret scan of source/docs/tests found no real secrets; only test fixtures and `.env.example` placeholders exist. Vercel tokens are encrypted at rest and never returned in safe views.

## 8. Performance improvements

- Swift reads feature flags, configuration, release channel, updates, maintenance, and announcements from one verified local snapshot instead of a request per value; cached snapshot stored securely; snapshot fetch failures degrade gracefully to cached/default behavior.
- Swift subsystems are initialized lazily through `APProvisionManager`; concurrent `initialize()` calls coalesce; events are bounded (newest buffer, no unbounded growth).
- Console uses per-record objects, scoped prefix listing, pagination, and ETag retry only on conflicts. No whole-application blob rewrites.
- Snapshot and section endpoints build state from one evaluation pass; rollout observations are written best-effort and never block snapshots.
- No speedup was measured; these are design changes only.

## 9. Build results

| Check | Result |
| --- | --- |
| Console `npx tsc --noEmit` | Passed, no errors (final run) |
| Console `npm run lint` | Passed, 0 errors, 0 warnings (final run) |
| Console `npm test` (`vitest run`) | Passed: 6 files, 69 tests |
| Console `npm run build` (Next.js 16) | Passed; all pages built (36 pages) |
| Console dev server smoke | `next dev` started; `GET /login` 200, `GET /api-documentation` 200 |
| Swift `swiftc -parse` over 51 `.swift` files (Sources, Examples, Tests) with Swift 6.0.3 Linux | Passed, exit 0, empty output |
| Swift full build/tests (`swift build`, `swift test`) | **Not run** — see blockers |
| Apple platform builds (iOS/macOS/tvOS/watchOS) | **Not run** — see blockers |
| Swift typecheck with local stub modules (reported by the Swift implementation pass) | 0 errors for all sources except Observation-macro/DeviceCheck/BackgroundTasks-gated code; stub modules are not real Apple frameworks |

Swift toolchain used for parse: `/tmp/swift/swift-6.0.3-RELEASE-ubuntu24.04` (Swift 6.0.3, Linux x86_64).

## 10. Test results

- Console: **69 tests passed** (6 files):
  - `tests/server/core.test.ts` — 23 existing tests, unchanged and passing.
  - `tests/server/routes.test.ts` — 5 existing tests, unchanged and passing.
  - `tests/server/advanced.test.ts` — 22 new tests: profiles precedence/deny, group membership, capability grants/expiry/revocation/deny, code templates/campaigns, universal code scope, dependencies, upgrades, rotation (immediate and transition deadline), access requests (approval, isolation, one-time claim, revocation, disabled state), feature flag targeting/default/disable, configuration validation/publish/rollback/compare/export/staged publish, release channels/version comparison/update policy/promotion, deterministic rollouts and observed adoption, maintenance and emergency suspension, announcements expiry, code expiry and scheduled worker execution, security event sanitization/assessment/policy, device PoP challenge/verify/replay/foreign scope, webhook signing/rotation tolerance/SSRF/redaction, admin roles/TOTP/password rotation/credential confidentiality, migrations/onboarding/storage summary, concurrent ETag updates, Vercel encryption and mocked-API flow, environment isolation.
  - `tests/server/routes-advanced.test.ts` — 7 new tests: auth/CSRF/RBAC, TOTP enrollment and login, app resource routes, public snapshot/sections signatures, public access request flow, device challenge/verify routes, setup/security/webhook/storage/system routes.
  - `tests/ui/components.test.tsx` — 7 existing tests.
  - `tests/ui/code-format.test.ts` — 5 existing tests.
- Swift: 178 XCTest functions exist across 13 test files (existing + new `AdvancedProvisioningTests.swift`, `ApplicationControlTests.swift`, `DeviceAndDiagnosticsTests.swift`). **They were not executed** here. Only syntax parse passed.
- Bugs found by the new tests and fixed during verification:
  - `evaluateCapabilities` compared `applicationId` with a non-existent `applicationScope` field, which dropped all grants that carried an application ID.
  - Universal code generation created separate random codes per target instead of storing one shared plaintext in every selected target.
  - Admin catch-all routes rejected `DELETE` requests without a JSON body.
  - Minor lint/type issues in service and test files.

## 11. Known limitations

- **App Attest server-side verification is not implemented.** The Swift package can produce App Attest attestation/assertion data through `APDeviceIntegrityProvider`/`APAppAttestService`, but the console has no endpoint that verifies Apple attestation. Unsupported platforms are never trusted, and the `minimumIntegrityLevel` profile field is stored/evaluated as metadata only; do not treat it as verified attestation.
- Webhooks deliver at-least-once attempts; there is no exactly-once guarantee. Queued retries are processed only when the console runs and an administrator presses "Process queue"/the scheduler endpoint runs, or when an external scheduler calls `POST /api/v1/admin/system/webhooks/process`. Duplicate deliveries are expected; consumers must deduplicate on event/delivery IDs.
- Time-based state (code activation/expiry, maintenance windows, announcement windows, feature activation/expiry, config `publishAt`, rollout changes) is computed from timestamps even when the console is off. Operations marked `requiresWorker` (`capability.grant.expire` and `POST .../schedules/run`) need an active console or external trigger. A local console cannot guarantee background execution when the computer/server is shut down.
- Offline clients cannot receive immediate revocation, emergency policy, or maintenance updates. Cached snapshots cannot override a newer verified revocation/security timestamp.
- Storage has single-record atomicity only (ETag conditional writes). Multi-record operations are not transactional; the code claim and request claim use conditional writes or fail closed.
- Risk assessment uses documented deterministic heuristics; it is not fraud detection and may miss abuse.
- Public multi-tenant registration is not implemented. There is one administrator namespace per deployment; roles are enforced per request.
- `security-center`/`security` events for offline clients, replay, etc. are recorded only when the corresponding request reaches the server.
- The built-in example profiles are metadata/names only and never auto-populate storage. Built-in release channels are lazily created by `listChannels`/first use.
- The "force update"/required update behavior is advisory metadata for the developer's UI; the SDK does not block app usage automatically except as documented in update state.
- Snapshot issuance adds one `/api/v1/snapshot` request to `initialize`/`redeem`/`refresh`; failures are ignored with a debug diagnostic.
- `openapi.yaml` is served at `/openapi.yaml`; the existing middleware redirects unauthenticated browser requests to `/login`.

## 12. Unverified functionality

- **Swift build, Swift tests, and Apple platform builds were not executed.** This environment is Linux with no Apple SDKs, no CryptoKit/Security/OSLog/DeviceCheck/LocalAuthentication/Network/BackgroundTasks/AppIntents frameworks, and no macOS; existing package files import Apple-only modules, so `swift build`/`swift test` cannot run here. Only `swiftc -parse` passed (51 files, exit 0). Runtime behavior of Swift crypto, Keychain, Secure Enclave, CoreImage QR, NWPathMonitor, Observation macro code, App Intents bridging, and BackgroundTasks hooks is unverified. Run `swift build` and `swift test` on macOS/Xcode before release.
- **Live Vercel API/OAuth and live Vercel Blob calls were not exercised.** Unit tests use an in-memory Blob driver with Vercel Blob conditional-write semantics and a mocked `fetch` for Vercel project/store endpoints. The actual Vercel OAuth exchange, team/project/store payload shapes, and `BLOB_READ_WRITE_TOKEN` environment behavior against a real account need verification with your own credentials.
- **The full UI was not reviewed page by page.** Section 15 lists the flows that were clicked through in a browser against a test Blob store and a fake Vercel API. Live Vercel OAuth and live Vercel Blob were still not exercised.
- Console routes that call external network (webhook destination DNS and delivery, Vercel API) were tested with fakes; real DNS/HTTP delivery was not tested.
- `next dev` generated `Console/AGENTS.md` during smoke testing; it was removed and is not part of the changes.

## 13. Remaining configuration requirements

Set these in `Console/.env.local` (template: `Console/.env.example`) or in your own deployment environment:

| Variable | Required | Notes |
| --- | --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Yes | Read/write token for **your** private Vercel Blob store. The console stores nothing outside Blob. The onboarding "generate security credentials" step does not create this; connect a Blob store in Vercel and paste/copy the token. |
| `AP_ADMIN_USERNAME`, `AP_ADMIN_PASSWORD_HASH` | Yes | Initial administrator. The hash is generated by the setup credential generator or `Scripts/`. |
| `AP_ADMIN_ROLE` | No | `owner` (default), `admin`, `operator`, or `viewer` for the environment administrator. |
| `AP_SESSION_SECRET` | Yes | At least 32 characters. Also keys admin session hashing and encryption of stored Vercel tokens/TOTP secrets. Changing it invalidates encrypted Vercel/TOTP data. |
| `AP_CODE_HASH_SECRET` | Yes | At least 32 characters. Keyed lookup hashes for access codes. |
| `AP_SIGNING_PRIVATE_KEY` (PKCS#8 DER base64), `AP_SIGNING_PUBLIC_KEY` (x9.63 base64), `AP_SIGNING_KEY_ID` | Yes | ES256 policy/authorization/snapshot/proof token signing key. |
| `AP_SERVER_URL` | Yes | Public base URL of your console (for example `http://localhost:3000`). Used in APManager snippets and OAuth redirect URI. |
| `AP_ADDITIONAL_PUBLIC_KEYS` | No | Previous public keys still trusted during rotation. |
| `AP_VERCEL_CLIENT_ID`, `AP_VERCEL_CLIENT_SECRET` | Only for OAuth | From an integration you register in your own Vercel account. Manual access-token connection works without them. |
| `AP_VERCEL_REDIRECT_URI` | No | Defaults to `{AP_SERVER_URL}/api/v1/admin/vercel/callback`; must be registered on your Vercel integration. |

Other remaining steps for a developer:

1. Create your own Vercel account, project, and private Blob store (or use the console's Vercel page to select/create them with confirmation), then set `BLOB_READ_WRITE_TOKEN` and restart the console.
2. Run the onboarding wizard at `/onboarding`, register the first application, and copy the generated `APManager.swift` configuration (`APConfiguration` with `applicationID`, `bundleIdentifier`, `environment`, `serverURL`, and trusted signing keys).
3. On Apple platforms, add the Keychain sharing/access capability as needed, configure App Transport Security exceptions only for local HTTP development (or set `allowsInsecureHTTP` for a local server and never in production), and register your own background task identifiers or App Intents if you use those hooks. The package does not modify entitlements or register identifiers automatically.
4. When you deploy the console later, set `AP_SERVER_URL` to your deployment URL, keep secrets only in server-side environment variables, and point `APConfiguration.serverURL` in your app at that URL. AppProvisionKit does not deploy infrastructure for you.
5. Review `Documentation/InfrastructureLimitations.md` and `Documentation/SelfHosting.md` before production use.

## 15. Browser walkthrough (2026-12-25)

A production build (`next build` + `next start`) was opened in the cloud browser at `/login` and driven through the main flows. Storage used the test-only file-backed driver (`AP_TEST_BLOB_DIR`) because no real Vercel account or Blob store is available here. Vercel calls used the test-only `AP_VERCEL_API_BASE_URL` override pointed at a local fake Vercel API.

### Bugs found and fixed

1. **Unquoted scrypt hash broke server configuration.** Next.js expands `$name` references in `.env` files, so `AP_ADMIN_PASSWORD_HASH=scrypt$16384$...` loaded as a 10-character string and every request returned `503 configuration_error`. Single quotes do not prevent expansion. Fixed the generator script (`Scripts/generate-admin-password-hash.mjs`), `.env.example`, the onboarding credential copy text (escapes `$` as `\$` and quotes values), and `Configuration.md`/`SelfHosting.md`/`Troubleshooting.md`.
2. **Onboarding links bounced back to `/onboarding`.** `AppShell` redirected every authenticated page to `/onboarding` while setup was incomplete, so "Open Vercel Integration", "Applications" and sidebar links could not be reached. Removed the global redirect; the login page now sends a first sign-in to `/onboarding` when setup is incomplete and not skipped, while pages stay reachable and the dashboard keeps its setup banner.
3. **MFA setup locked out the environment administrator.** Enabling TOTP created a stored administrator record with `passwordHash: null`, which shadowed `AP_ADMIN_PASSWORD_HASH`; the next login failed with "Invalid username or password". `AdministratorRepository.effective()` now uses the environment password hash when the stored record has a null hash and belongs to the environment administrator.
4. **Vercel OAuth default redirect URL was wrong.** `vercel.ts` defaulted to `/api/v1/admin/vercel/oauth/callback`, but the route is `/api/v1/admin/vercel/callback`. Fixed both OAuth code paths and `VercelIntegration.md`.
5. **Webhook status filter did not match real statuses.** The delivery filter offered `abandoned` but not `retrying` or `blocked`. Fixed the options and the badge tone for `blocked`.

### Flows tested in the browser

- Login: form sign-in, session cookie, redirect to onboarding on first sign-in; after TOTP setup, sign-out and sign-in with password only returns `mfa_required`, then password + 6-digit TOTP succeeds and the sidebar shows MFA.
- Onboarding: checklist loaded all 8 steps, Vercel steps turned done after the Vercel flow, "Verify persistent storage" passed, credential generation showed the escaped `.env.local` text once, first application registration (`Demo Notes`) succeeded, APManager step was marked, and "Finish setup" returned to the dashboard.
- Vercel connection (manual token against fake API): connect, secret not returned (fingerprint only), load scopes, select team, load projects, select project, load Blob stores, select store, check project Blob token, validate credentials. The fake API check blocked `https://localhost/...` and non-443 ports with the expected SSRF messages. OAuth was not configured (button and message shown); full OAuth exchange was not tested.
- Codes: generated 2 codes, 2 local SVG QR codes rendered, plaintext panel appeared once, downloaded `.txt`, plaintext CSV/JSON and metadata CSV/JSON. Metadata CSV contained hints only; plaintext JSON contained `plaintextCode` plus code metadata. QR codes were checked as valid SVG output, not scanned with a phone.
- Remote configuration: saved draft, validated draft ("Validation passed for draft revision 1"), published revision #1, published revision #2 with changed values, then rolled back to revision #1 (new revision #3, status `rolled_back`, `rollbackOf: 1`) and confirmed effective values returned to the first set.
- Webhooks: rejected `https://localhost:4010/hooks` (`port_not_allowed`) and `https://localhost/hooks` (`host_not_allowed`), created a subscription on `https://example.com/hooks/appprovision` with a one-time signing secret, ran a real test delivery (HTTP 405 recorded, status `retrying`, retry scheduled), used "Retry now" (new attempt, HTTP 405), "Process queue" (0 due, then 1 due processed, attempts 2, next attempt +300 s), rotated the secret (shown once, 24 h previous-secret notice), edited the subscription, and deleted it (delivery history stayed).

### Remaining unverified after the walkthrough

- Live Vercel OAuth and live Vercel Blob API calls; only the fake API and the file-backed test driver were used.
- Webhook delivery success path, because no public receiver was available; only the real failure path to `example.com` was exercised.
- Dev mode (`next dev`) behind the preview proxy stalled on hydration because its HMR WebSocket was blocked by the proxy; the production build worked. This is a preview-proxy limitation, not a console defect.

## 14. Documentation delivered

- New guides (28): `ProvisioningProfiles.md`, `AccessGroups.md`, `Capabilities.md`, `AdvancedAccessCodes.md`, `CodeTemplates.md`, `CodeCampaigns.md`, `UniversalAccessCodes.md`, `AccessRequests.md`, `FeatureFlags.md`, `RemoteConfiguration.md`, `ReleaseChannels.md`, `UpdatePolicies.md`, `GradualRollouts.md`, `Maintenance.md`, `Announcements.md`, `ScheduledOperations.md`, `DeviceTrust.md`, `ProofOfPossession.md`, `NativeIntegrations.md`, `SecurityCenter.md`, `Webhooks.md`, `ApplicationSnapshots.md`, `EventObservation.md`, `Diagnostics.md`, `StorageArchitecture.md`, `InfrastructureLimitations.md`, `VercelIntegration.md`, `SelfHosting.md`.
- Updated: `README.md`, `CHANGELOG.md` (1.1.0), `SECURITY.md`, existing `Documentation/*.md`, DocC `Sources/AppProvisionKit/Documentation.docc/AppProvisionKit.md`, and `Console/public/openapi.yaml`. `Console/.env.example` documents the new optional environment variables.
