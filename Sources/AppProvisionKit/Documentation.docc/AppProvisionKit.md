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

## Documentation

The repository `Documentation/` folder contains full guides: architecture, configuration, policies, access codes, sessions, devices, offline authorization, security model, threat model, console guide, API references, Blob storage, deployment, operations, testing and troubleshooting.
