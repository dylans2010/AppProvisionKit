# Access Requests and Manual Approval

Access requests let an installation **without an access code** ask an administrator for access. The administrator approves or denies in the console; an approved request can be claimed by the intended installation to obtain a normal signed authorization without entering a code.

## States

`APAccessRequestStatus`: `pending`, `approved`, `denied`, `expired`, `cancelled`, `revoked`.

- `pending` → administrator `approve` (with optional expiring approval window) or `deny`.
- `approved` → installation claims it (`completed` internally on the record); administrator may `revoke` an approved or claimed request.
- An approval whose `approvalExpiresAt` passes becomes `expired` and cannot be claimed.
- The installation can `cancel` a pending request (`DELETE /api/v1/access-requests/{id}`).

## Configuration (per application and environment)

`AccessRequestConfigurationRecord` (`GET/PUT /api/v1/admin/apps/{id}/access-requests/config?environment=`):

- `enabled` — requests are rejected when disabled.
- `collectDisplayName`, `collectEmail`, `collectReason`, `metadataFields` — **only these fields are collected**; unconfigured fields are ignored/rejected. Avoid unnecessary personal information.
- `requiresManualApproval`, `approvalExpirationSeconds` (default 86,400).
- `defaultProfileIds`, `defaultGroupIds`, `defaultCapabilityGrants`, `defaultAuthorizationDurationSeconds`.
- `requireProofOfPossession` — requires a registered device public key before requesting.
- `maxRequestsPerInstallationPerHour` (default 5), `maxRequestsPerIpPerHour` (default 20) — persistent fixed-window throttles.

## Public flow

1. **Submit:** `POST /api/v1/access-requests` with `{ "context": {...}, "reason": "...", "displayName": "...", "metadata": {...} }`. Returns `201 { requestId, status: "pending", requestToken, createdAt, message }`. The `requestToken` is a random 32-byte secret stored as SHA-256 on the server and **shown once**.
2. **Status:** `GET /api/v1/access-requests/{id}?applicationId=&environment=&bundleIdentifier=&appVersion=&buildNumber=&sdkVersion=&installationId=` with header `x-ap-request-token: <requestToken>`.
3. **Cancel:** `DELETE /api/v1/access-requests/{id}?<same context query>` with the same header. Only pending requests can be cancelled.
4. **Claim:** after approval, `POST /api/v1/access-requests/{id}/claim` with header `x-ap-request-token` and body `{ "context": {...} }`. The approved request is consumed atomically via ETag and returns `{ authorizationToken, authorizationId, sessionId, expiresAt, policyToken, status: "authorized" }` — the same shape as code redemption. A second claim fails (`409`). Pending/denied/expired/revoked requests cannot be claimed.

### Installation isolation

Every lookup requires both the correct request token (constant-time hash comparison) and the same `installationId` that submitted the request. A foreign installation receives a generic `404` regardless of token correctness, preventing status enumeration.

### Abuse protection

Submissions are rate limited per IP and per installation. Maintenance and emergency policies can suspend access requests (`423 access_requests_suspended`). Requests are audited (`access_request.*`) and emit webhooks `access_request.created`, `access_request.approved`, `access_request.denied`.

## Administrator workflow

**Provisioning → Access Requests** (`/access-requests`):

- Configure the collection fields and defaults.
- Filter by status and inspect request details and history.
- Add internal administrator notes (`action: "note"`).
- Approve with optional overrides (`capabilityGrants`, `profileIds`, `groupIds`, `authorizationDurationSeconds`), deny with reason, or revoke.
- Approve, deny, and revoke require `confirm: true` when `sensitiveOperationConfirmation` is enabled in the security policy.

Admin API (environment required):

| Method and path | Purpose |
| --- | --- |
| `GET/PUT /api/v1/admin/apps/{id}/access-requests/config?environment=` | Read/update configuration. |
| `GET /api/v1/admin/apps/{id}/access-requests?environment=&status=&search=` | List. |
| `GET /api/v1/admin/apps/{id}/access-requests/{requestId}?environment=` | Detail. |
| `POST /api/v1/admin/apps/{id}/access-requests/{requestId}/decide?environment=` | `{ action: "approve" \| "deny" \| "revoke" \| "note", confirm?, note?, reason?, capabilityGrants?, profileIds?, groupIds?, authorizationDurationSeconds? }`. |

Admin list/detail views never include the request token.

## Swift API

```swift
let configuration = await manager.provision.configuration
let identity = await manager.provision.deviceIdentity()
let context = APContextPayload(
    applicationID: configuration.applicationID,
    environment: configuration.environment,
    bundleIdentifier: configuration.bundleIdentifier,
    appVersion: configuration.appVersion,
    buildNumber: configuration.buildNumber,
    sdkVersion: configuration.sdkVersion,
    installationID: identity?.installationID ?? ""
)

let request = try await manager.provision.accessRequests.submit(
    context: context,
    reason: "Internal tester"
)
// request.requestToken is stored in secure storage by the SDK; it is not shown by your UI.

let status = try await manager.provision.accessRequests.status(requestID: request.requestID, context: context)
if status.status == .approved {
    let result = try await manager.provision.accessRequests.claim(requestID: request.requestID, context: context)
    if let token = result.authorizationToken {
        // Hand the token to the session manager, or use redeem/refresh flows.
    }
}
```

`APAccessRequestManager` exposes `submit(...)`, `status(requestID:context:)`, `cancel(...)`, `claim(...)`, `poll(...)`, `requestToken(for:)`, and `forget(requestID:)`. Request tokens live only in `APSecureStore` (Keychain on Apple platforms) and are sent only in the `x-ap-request-token` header. `APAccessRequestPolicy` controls `allowsSubmission`, `allowsCancellation`, `automaticallyClaimApproved`, and `pollInterval`. Types: `APAccessRequest`, `APAccessRequestResult`, `APAccessRequestConfiguration`, `APAccessRequestPolicy`, `APAccessRequestStatus`.

The server never exposes reusable administrator credentials or unrestricted approval tokens. The claimed session token is a normal signed authorization with the entitlements the administrator approved.

## Security notes

- Prefer collecting the minimum fields your workflow needs; `metadataFields` restricts custom metadata keys.
- Device proof of possession can be required before submitting (`requireProofOfPossession`); see [ProofOfPossession.md](ProofOfPossession.md).
- Offline clients cannot learn about approvals until they contact the server. See [InfrastructureLimitations.md](InfrastructureLimitations.md).

Related: [AccessGroups.md](AccessGroups.md), [ProvisioningProfiles.md](ProvisioningProfiles.md), [Capabilities.md](Capabilities.md), [APIReference.md](APIReference.md).
