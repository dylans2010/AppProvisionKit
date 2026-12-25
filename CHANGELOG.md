# Changelog

All notable changes to AppProvisionKit are documented here.

## [1.1.0] - 2026-12-25

### Added — Advanced provisioning and application control

#### Swift package (headless, Swift 6, no third-party dependencies)

- **Provisioning profiles**: `APProvisioningProfile`, `APProvisioningProfileManager`, `APProvisioningProfileConfiguration`, `APProvisioningProfileAssignment`, `APProvisioningProfileEvaluator`, `APProvisioningProfileState`; deterministic precedence (higher precedence, ID tiebreak), explicit deny wins, example profile names as metadata only.
- **Access groups**: `APAccessGroup`, `APAccessGroupManager`, `APAccessGroupMembership`, `APAccessGroupPolicy`, `APAccessGroupEvaluator`; server-authoritative membership from verified snapshots/sessions.
- **Capabilities**: `APCapability`, `APCapabilityManager`, `APCapabilitySet`, `APCapabilityGrant`, `APCapabilityPolicy`, `APCapabilityEvaluator`, `APCapabilityStatus`, `APCapabilityID` (`cloudSync`, `developerTools`, `experimentalFeatures`, `advancedExport`, `earlyAccess`, `internalDiagnostics`, `applicationAccess`); `manager.hasCapability(_:)` and `activeCapabilities`.
- **Advanced access codes**: `APCodeTemplate`, `APCodeCampaign`, `APCodeScope`, `APCodeDependency`, `APCodeUpgradePolicy` (additive/replace/reject), `APCodeRotationPolicy`, `APCodeAssignment`, `APProvisioningLink` (untrusted-input parsing), `APAccessCodeQR` (local CoreImage PNG generation, no scanner).
- **Access requests**: `APAccessRequest`, `APAccessRequestManager`, `APAccessRequestConfiguration`, `APAccessRequestStatus`, `APAccessRequestResult`, `APAccessRequestPolicy`; request token stored in secure storage, sent in `x-ap-request-token`.
- **Feature flags**: `APFeatureManager`, `APFeatureFlag`, `APFeatureFlagID`, `APFeatureFlagValue`, `APFeatureFlagEvaluator`, `APFeatureFlagContext`, `APFeatureFlagSnapshot`, `APFeatureFlagAssignment`, `APFeatureFlagUpdate`; typed defaults, explicit fallbacks, cached reads.
- **Remote configuration**: `APRemoteConfigurationManager`, `APRemoteConfiguration`, `APConfigurationKey`, `APConfigurationValue`, `APConfigurationSnapshot`, `APConfigurationSchema`, `APConfigurationValidator`, `APConfigurationUpdate`; typed decode, validation, revisions.
- **Release channels, updates, rollouts**: `APReleaseManager`/`APReleaseChannel`/`APReleaseChannelID`/`APReleaseConfiguration`/`APReleaseMetadata`/`APReleasePolicy`; `APUpdateManager`/`APUpdatePolicy`/`APUpdateState`/`APUpdateRequirement`/`APVersionComparator`/`APUpdateMetadata`; `APRolloutManager`/`APRollout`/`APRolloutPolicy`/`APRolloutAssignment`/`APRolloutEvaluator`/`APRolloutBucket` (deterministic SHA-256 bucketing).
- **Maintenance, announcements, scheduling**: `APMaintenanceManager`/`APMaintenancePolicy`/`APMaintenanceState`/`APEmergencyPolicy`/`APEmergencyAccessController`; `APAnnouncementManager`/`APAnnouncement`/`APAnnouncementPriority`/`APAnnouncementAudience`/`APAnnouncementState`; `APSchedule`/`APScheduledOperation`/`APScheduleManager`/`APScheduleEvaluator`/`APScheduleState`.
- **Device trust and proof of possession**: `APDeviceKeyManager` (Keychain P-256, SPKI DER public key), `APDeviceTrustManager`, `APProofOfPossessionManager`, `APChallenge`, `APChallengeResponse`, `APDeviceTrustState`, `APDeviceIntegrityProvider`/`APAppAttestService` hooks.
- **Native integrations**: `APBiometricAuthorizer` (LocalAuthentication, explicit calls only), `APNetworkInspector` (NWPathMonitor, advisory), `APBackgroundRefresh` hooks, `APAppIntentBridge`, `APObservableState` (Observation), OSLog redacted logging.
- **Security, events, snapshots**: `APSecurityCenter`/`APSecurityEvent`/`APSecurityEventType`/`APSecuritySeverity`/`APSecurityPolicy`/`APSecurityAssessment`/`APSecurityDiagnostics`; `APEventManager`/`APEvent`/`APEventSubscription`/`APEventType` bounded multi-observer stream; `APApplicationSnapshot`/`APApplicationStateManager`/`APSnapshotRevision`/`APSnapshotValidator` with signed `ap-snapshot` verification and stale/revocation monotonic guard.
- **Diagnostics**: `APDiagnosticsManager`, `APIntegrationInspector`, `APConfigurationDiagnostics`, `APStorageDiagnostics`, `APEnvironmentInspector`, `APNetworkInspector`, `APPolicySimulator` (test-only simulations that never bypass production authorization).
- `APProvisionManager` exposes lazy subsystem accessors: `features`, `remoteConfiguration`, `capabilities`, `profiles`, `groups`, `releases`, `updates`, `announcements`, `maintenance`, `rollouts`, `accessRequests`, `devices`, `sessions`, `state`, `events`, `diagnostics`, `security`, `networkInspector`; fetches/verifies snapshots during initialize/redeem/refresh; `diagnosticReport()`, `deviceIdentity()`.
- Updated `Examples/Integration/APManager.swift` to the `let provision: APProvisionManager` + `accessState` pattern with event observation and subsystem access.
- New Swift tests (`AdvancedProvisioningTests`, `ApplicationControlTests`, `DeviceAndDiagnosticsTests`, plus support updates).

#### Console and server

- **First-launch onboarding** (`/onboarding`) and setup service: onboarding steps, checklist, one-time credential generation, storage verification probe, `APManager.swift` snippet, baseline migrations (`system/migrations/v1.json`).
- **Vercel Integration Manager** (`/settings/vercel`): OAuth (developer-owned integration credentials; authorization code flow with single-use admin-bound state) and manual token fallback, scope/project/private Blob store selection and creation with explicit confirmation, validation, token-status check, disconnect; AES-256-GCM encrypted credentials never returned to the browser.
- **Admin security**: roles (`owner`, `admin`, `operator`, `viewer`) enforced per endpoint, optional TOTP MFA (RFC 6238) with encrypted secret, password rotation, MFA setup/disable, administrator management, administrative session listing/revocation, idle timeout, sensitive-operation confirmation (`confirm: true`).
- **Provisioning APIs and pages**: profiles (+ assignments, references, duplicate), groups (+ memberships, bulk, activity), capabilities (+ grants/denies), code templates, code campaigns (+ actions/codes), universal codes, code rotation, safe metadata export, local browser QR generation (`Console/lib/qr.ts`), access request config/submission/status/cancel/claim/decision, maintenance policies and emergency controls, announcements, schedules and scheduler run.
- **Application control**: feature flags (CRUD, actions, duplicate, history, preview), remote configuration (draft, validate, publish incl. staged `publishAt`, revisions, compare, rollback, export/import), release channels (+ promotion), update policies (+ evaluate), rollouts (+ actions, observed adoption), snapshot preview.
- **Security Center**: persisted sanitized security events, overview, deterministic risk assessment with disclaimer, policy configuration, signing key status, storage integrity, installation revocation, event pruning.
- **Webhooks**: subscriptions, event catalog, signed deliveries (`t=`, `v1=`, `v1_old=`), SSRF destination validation with DNS checks, bounded retries (3 attempts, backoff), manual retry, test delivery, secret rotation with 24h grace, auto-disable after consecutive failures, redacted payloads, delivery/event logs, queue processing.
- **Snapshots and public API**: `/api/v1/snapshot`, `/api/v1/features`, `/api/v1/configuration`, `/api/v1/releases/current`, `/api/v1/updates`, `/api/v1/announcements`, access request endpoints, device challenge/verify endpoints, public key registration on device register.
- **Expanded console navigation** with grouped sidebar sections (Overview, Provisioning, Application Control, Security, Developer Infrastructure) and pages for every subsystem, plus `Console/public/openapi.yaml`.
- New Vitest suites: `advanced.test.ts` (22 tests across all new server subsystems) and `routes-advanced.test.ts` (7 route-level tests for auth/RBAC/MFA/public APIs/onboarding/webhooks).

#### Documentation

- 28 new guides under `Documentation/` including `VercelIntegration.md`, `SelfHosting.md`, `StorageArchitecture.md`, `InfrastructureLimitations.md`, and subsystem references; updated README, existing guides, DocC article, SECURITY.md and this changelog.

### Known limitations of 1.1.0

- Swift build/tests and Apple-platform builds were not run in the Linux build environment; Swift sources were syntax-checked with `swiftc -parse` and a typecheck subset with local stubs.
- Live Vercel OAuth/Blob API calls were not exercised; tests mock the Vercel API and use an in-memory Blob driver.
- Server-side App Attest verification is not implemented; unsupported platforms are never auto-trusted.
- Webhooks are at-least-once attempts (no exactly-once delivery); queued retries and worker-required schedules run only while the console runs or when triggered manually or by your own scheduler.
- No multi-record transactions; heuristic risk assessment is not fraud detection; no public multi-tenant registration.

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
