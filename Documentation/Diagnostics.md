# Developer Diagnostics

Diagnostics help developers understand SDK configuration, connectivity, authorization, and policy behavior without exposing secrets. The SDK includes **no diagnostic UI**; `APDiagnosticReport` is structured data for your own tools, logs, or debug screens.

## Report and checks

- `APDiagnosticReport` — `schemaVersion`, `generatedAt`, `sdkVersion`, `summary`, `checks: [APDiagnosticCheck]`, `recentDiagnosticEvents`, `health` (`APHealthStatus`).
- `APDiagnosticCheck` — `id`, `title`, `status` (`pass`, `warning`, `fail`, `unknown`, `skipped`), `detail`, `category`.
- `APDiagnosticsManager` — bounded in-memory event log (default capacity 200) plus timing notes: `record(...)`, `recordedEvents()`, `notePolicyFetch()`, `noteSessionVerify()`, `noteAccessState(_:offlineAuthorized:)`, `health()`, `clearEvents()`.

Generate a full report from the manager:

```swift
let report = await manager.provision.diagnosticReport()
// report.checks covers configuration, server connectivity, application registration,
// environment mismatch, signature verification, Keychain accessibility, authorization state,
// feature flag availability, configuration decoding, policy conflicts, capability evaluation,
// session expiration, device trust, offline behavior, and SDK compatibility.
for check in report.checks where check.status == .fail {
    print(check.category, check.title, check.detail)
}
```

## Components

- `APIntegrationInspector` — inspects configuration, server reachability, token verification state, and subsystem wiring (`inspect(...)`, `makeReport(checks:)`).
- `APConfigurationDiagnostics` (and `APConfigurationValidator` in the configuration subsystem) — checks configuration validity, decode failures, snapshot consistency, and missing keys (`inspect(snapshot:schema:)`, `checks(configuration:snapshot:)`).
- `APSecurityDiagnostics` (emitted by `APSecurityCenter.diagnostics()`) — local/server event counts, last event time, highest severity, snapshot authorization error, emergency revocation state, last assessment.
- `APStorageDiagnostics` — Keychain/secure-store accessibility checks (`inspect(store:)`, `check(store:)`).
- `APEnvironmentInspector` — detects mismatches between the app's configured environment, the policy/snapshot environment, and the server's response environment.
- `APNetworkInspector` — advisory connectivity snapshot and diagnostic check from `NWPathMonitor` (`check()`).
- `APPolicySimulator` — deterministic test-only simulations (see below).

## Test-only simulations

`APPolicySimulator.simulate(_:policy:configuration:now:)` evaluates a scenario **without network calls and without bypassing production authorization**. `APSimulationResult` includes `isTestOnly = true` and `bypassedProductionAuthorization = false`; it only produces a simulated `resultingState`, message, and never mutates real state, tokens, or policy. Scenarios (`APSimulationScenario`): `serverOutage`, `expiredAuthorization`, `revokedAuthorization`, `maintenanceMode`, `invalidSignature`, `missingConfiguration`, `disabledFeatures`, `unsupportedVersion`.

```swift
let simulation = APPolicySimulator.simulate(.revokedAuthorization, policy: currentPolicy, configuration: configuration)
// simulation.resultingState is a simulated APAccessState for tests/diagnostics only.
```

Use these in debug tooling and tests; they cannot grant access or alter the live manager.

## Redaction

Diagnostic events and reports redact sensitive data:

- Authorization tokens, policy tokens, codes, challenge signatures, and anything matching token-like patterns are removed/replaced before being recorded.
- Secrets received in configuration errors (for example accidental keys) are never echoed; `APLogConfiguration.redactSensitiveData` defaults to `true`.
- No diagnostic data leaves the device automatically. `manager.health()` returns status without uploading anything.

## Logging (OSLog)

`APLogConfiguration(level:subsystem:redactSensitiveData:)` configures structured logging through OSLog (`#if canImport(OSLog)`). Default level is `.warning` with redaction on. Messages are privacy-conscious; do not log tokens yourself even if redaction is enabled.

## Console diagnostics

The console has complementary diagnostics:

- **System Health** (`/system-health`): storage health probe, per-namespace object counts, storage integrity check, signing key fingerprints, migrations status, scheduler and webhook queue triggers.
- **SDK Integration** (`/sdk-integration`): the real `APManager.swift` configuration snippet for the selected application/environment and subsystem overview.
- **Storage Management** (`/storage-management`): summary, migrations, verification, security prune, scheduler and webhook queue actions.
- Server-side domain notes: `GET /api/v1/admin/system/security/integrity`, `GET /api/v1/admin/system/setup/onboarding`.

## Limits

- Diagnostics are local observations; they do not prove backend security or catch every misconfiguration.
- Simulation results are not a substitute for tests against real signed tokens; use the Swift test suite with injected transport/clock/store.
- Apple-keychain/network diagnostics were not executed on Apple platforms in the build environment used for this expansion. See [InfrastructureLimitations.md](InfrastructureLimitations.md).

Related: [NativeIntegrations.md](NativeIntegrations.md), [ProofOfPossession.md](ProofOfPossession.md), [Troubleshooting.md](Troubleshooting.md), [SecurityCenter.md](SecurityCenter.md).
