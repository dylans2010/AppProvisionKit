# ``AppProvisionKit``

Application provisioning for Apple platforms: signed remote policy, access codes, Keychain-backed authorization sessions, offline rules and a Vercel Blob-backed console.

## Overview

AppProvisionKit has two cooperating parts:

- An Apple-platform Swift SDK with no UI and no third-party dependencies.
- A Next.js console that serves the provisioning API and an administrator interface, using Vercel Blob as its only persistent store.

The SDK fetches a signed policy from the console, verifies it against pinned P-256 public keys, and lets users authorize with access codes. The console issues compact JWS ES256 tokens for policies and authorization sessions. Session and policy state is enforced by the server and evaluated locally by the SDK, including bounded offline authorization.

Client-side checks are a product feature, not a security boundary. Protect valuable server-side resources with your own server authentication.

## Getting started

Create one ``APProvisionManager`` per application and environment:

```swift
import AppProvisionKit

let configuration = APConfiguration(
    applicationID: "ap_app_...",
    bundleIdentifier: "com.example.app",
    environment: .production,
    serverURL: URL(string: "https://provision.example.com")!,
    trustedSigningKeys: [
        APTrustedSigningKey(keyID: "key-2026-01", publicKeyBase64: "BASE64_PUBLIC_KEY")
    ]
)
let manager = APProvisionManager(configuration: configuration)
let state = await manager.initialize()
```

Gate protected content on `state.allowsAccess`. Show code entry when `state.requiresAccessCode`. Redeem codes with ``APProvisionManager/redeemCode(_:)`` and re-check with ``APProvisionManager/refreshAccess()``.

The optional ``APAccessManager`` wraps the manager's state stream for SwiftUI observation. See `Examples/Integration/APManager.swift` for a copyable integration.

## Topics

### Essentials

- ``APProvisionManager``
- ``APConfiguration``
- ``APTrustedSigningKey``
- ``APAccessState``
- ``APAccessSummary``
- ``APAccessManager``

### Policies and authorization

- ``APAccessPolicy``
- ``APPolicyMode``
- ``APPolicyEvaluator``
- ``APPolicyEvaluation``
- ``APPolicyOutcome``
- ``APCodeValidator``
- ``APAuthorizationStatus``

### Networking and errors

- ``APAPIEndpoint``
- ``APNetworkConfiguration``
- ``APRetryPolicy``
- ``APHTTPTransport``
- ``APURLSessionTransport``
- ``APError``
- ``APConfigurationError``
- ``APNetworkError``
- ``APSecurityError``
- ``APAuthorizationError``
- ``APPolicyError``

### Diagnostics

- ``APHealthStatus``
- ``APDiagnosticEvent``
- ``APLogConfiguration``

### Security and storage

- ``APIntegrityProviding``
- ``APSecurityEngine``
- ``APTokenVerifier``
- ``APSecureStore``
- ``APKeychainManager``
- ``APPersistenceManager``

## Subsystems

`APProvisionManager` exposes every subsystem directly. Developers do not initialize subsystems manually:

```swift
let enabled = await manager.features.isEnabled("new.search.engine", default: false)
let interval = await manager.remoteConfiguration.integer("refresh.interval", default: 60)
let permitted = await manager.hasCapability("experimental.features")
let updateState = await manager.updates.currentState
```

A verified, signed ``APApplicationSnapshot`` (fetched during ``APProvisionManager/initialize()``, ``APProvisionManager/redeemCode(_:)``, and ``APProvisionManager/refreshAccess()``) feeds feature flags, remote configuration, capabilities, profiles, groups, releases, updates, maintenance, and announcements. When the snapshot endpoint is unavailable, the existing policy and session flows keep working and subsystem reads return their caller defaults.

```swift
for await event in manager.events {
    switch event {
    case .accessStateChanged(let state):
        // Update developer-owned UI.
    case .featureFlagsUpdated:
        break
    case .remoteConfigurationUpdated:
        break
    case .authorizationRevoked:
        // Restrict application access.
    default:
        break
    }
}
```

### Provisioning profiles and groups

- ``APProvisioningProfile``
- ``APProvisioningProfileManager``
- ``APProvisioningProfileConfiguration``
- ``APProvisioningProfileAssignment``
- ``APProvisioningProfileEvaluator``
- ``APProvisioningProfileState``
- ``APProvisioningProfileResolution``
- ``APAccessGroup``
- ``APAccessGroupManager``
- ``APAccessGroupMembership``
- ``APAccessGroupPolicy``
- ``APAccessGroupEvaluator``

### Capabilities

- ``APCapabilityID``
- ``APCapability``
- ``APCapabilityManager``
- ``APCapabilitySet``
- ``APCapabilityGrant``
- ``APCapabilityPolicy``
- ``APCapabilityEvaluator``
- ``APCapabilityStatus``

Capabilities are application-defined privileges, not Apple code-signing entitlements. Explicit denies always win.

### Advanced access codes

- ``APCodeTemplate``
- ``APCodeCampaign``
- ``APCodeScope``
- ``APCodeDependency``
- ``APCodeUpgradePolicy``
- ``APCodeRotationPolicy``
- ``APCodeAssignment``
- ``APProvisioningLink``
- ``APAccessCodeQR``

### Access requests

- ``APAccessRequest``
- ``APAccessRequestManager``
- ``APAccessRequestConfiguration``
- ``APAccessRequestStatus``
- ``APAccessRequestResult``
- ``APAccessRequestPolicy``

### Feature flags

- ``APFeatureManager``
- ``APFeatureFlag``
- ``APFeatureFlagID``
- ``APFeatureFlagValue``
- ``APFeatureFlagEvaluator``
- ``APFeatureFlagContext``
- ``APFeatureFlagSnapshot``
- ``APFeatureFlagAssignment``
- ``APFeatureFlagUpdate``

### Remote configuration

- ``APRemoteConfigurationManager``
- ``APRemoteConfiguration``
- ``APConfigurationKey``
- ``APConfigurationValue``
- ``APConfigurationSnapshot``
- ``APConfigurationSchema``
- ``APConfigurationValidator``
- ``APConfigurationUpdate``

### Releases, updates, and rollouts

- ``APReleaseManager``
- ``APReleaseChannel``
- ``APReleaseChannelID``
- ``APReleaseConfiguration``
- ``APReleaseMetadata``
- ``APReleasePolicy``
- ``APUpdateManager``
- ``APUpdatePolicy``
- ``APUpdateState``
- ``APUpdateRequirement``
- ``APVersionComparator``
- ``APUpdateMetadata``
- ``APRolloutManager``
- ``APRollout``
- ``APRolloutPolicy``
- ``APRolloutAssignment``
- ``APRolloutEvaluator``
- ``APRolloutBucket``

### Maintenance, announcements, and scheduling

- ``APMaintenanceManager``
- ``APMaintenancePolicy``
- ``APMaintenanceState``
- ``APEmergencyPolicy``
- ``APEmergencyAccessController``
- ``APAnnouncementManager``
- ``APAnnouncement``
- ``APAnnouncementPriority``
- ``APAnnouncementAudience``
- ``APAnnouncementState``
- ``APSchedule``
- ``APScheduledOperation``
- ``APScheduleManager``
- ``APScheduleEvaluator``
- ``APScheduleState``

### Device trust and proof of possession

- ``APDeviceTrustManager``
- ``APDeviceKeyManager``
- ``APProofOfPossessionManager``
- ``APAppAttestService``
- ``APDeviceIntegrityProvider``
- ``APChallenge``
- ``APChallengeResponse``
- ``APDeviceTrustState``
- ``APBiometricAuthorizer``
- ``APBackgroundRefresh``

### Security, events, and snapshots

- ``APSecurityCenter``
- ``APSecurityEvent``
- ``APSecurityEventType``
- ``APSecuritySeverity``
- ``APSecurityPolicy``
- ``APSecurityAssessment``
- ``APSecurityDiagnostics``
- ``APEventManager``
- ``APEvent``
- ``APEventSubscription``
- ``APEventType``
- ``APApplicationSnapshot``
- ``APApplicationStateManager``
- ``APSnapshotRevision``
- ``APSnapshotValidator``
- ``APSnapshotError``
- ``APObservableState``
- ``APAppIntentBridge``

### Developer diagnostics

- ``APDiagnosticsManager``
- ``APIntegrationInspector``
- ``APConfigurationValidator``
- ``APSecurityDiagnostics``
- ``APNetworkInspector``
- ``APStorageDiagnostics``
- ``APPolicySimulator``
- ``APEnvironmentInspector``
- ``APDiagnosticCheck``
- ``APDiagnosticReport``
- ``APSimulationScenario``

## Documentation

The repository `Documentation/` folder contains full guides: architecture, configuration, policies, access codes, sessions, devices, offline authorization, security model, threat model, console guide, API references, Blob storage, deployment, operations, testing and troubleshooting.
