# Webhooks and Event Infrastructure

The console records events and delivers them to your HTTPS webhook endpoints with signed payloads, bounded retries, SSRF protection, and redaction. There is no separate message broker or database; events and deliveries are persisted as JSON objects in Vercel Blob.

## Event types

`application.created`, `application.updated`, `application.archived`, `authorization.granted`, `authorization.denied`, `authorization.expired`, `authorization.revoked`, `code.created`, `code.redeemed`, `code.disabled`, `code.revoked`, `code.expired`, `access_request.created`, `access_request.approved`, `access_request.denied`, `device.registered`, `device.revoked`, `session.created`, `session.expired`, `session.revoked`, `policy.updated`, `policy.activated`, `capability.granted`, `capability.revoked`, `feature.created`, `feature.updated`, `feature.enabled`, `feature.disabled`, `configuration.published`, `configuration.rolled_back`, `rollout.started`, `rollout.updated`, `rollout.completed`, `maintenance.started`, `maintenance.ended`, `security.alert`, plus `webhook.test` for test deliveries.

## Delivery model and guarantees

- **At-least-once attempts, not exactly-once.** Deliveries can be duplicated (for example after a timeout where the receiver processed the request). Receivers must deduplicate using the `X-AppProvisionKit-Delivery` / event `id` field. Never claim exactly-once delivery.
- **First attempt** is made during the request that emits the event (best-effort; a slow or failed webhook does not fail the primary operation).
- **Retries** are persisted with `nextAttemptAt` and processed only when the delivery queue is processed: automatically during other emissions or when the queue is triggered — **Webhooks → Process queue** or `POST /api/v1/admin/system/webhooks/process`. Retry schedule: up to `MAX_DELIVERY_ATTEMPTS = 3` attempts total with backoff delays `[0, 60, 300]` seconds. `manualRetry(deliveryId)` retries a delivery explicitly.
- **The local server cannot deliver queued webhooks while it is offline.** After downtime, process the queue manually or from a scheduler you configure after deployment. There is no automatic external cron configuration.
- **Auto-disable:** after 10 consecutive failed deliveries a subscription is disabled with a recorded reason. Re-enable it via update (which resets the failure counter) or rotate/replace endpoints. Manual retry can still be used for individual deliveries.
- **Subscription scope:** optional `applicationId` limits the subscription to events for that application. All matching enabled subscriptions receive each event.
- **Event retention:** the persisted event log is capped at 1,000 records; the oldest events are removed first.

## Subscription and delivery records

- `webhooks/subscriptions/{id}.json`: `name`, `url`, `description`, `events[]`, `enabled`, `secret` (never returned after creation/rotation), `previousSecret` and `previousSecretExpiresAt` (24-hour rotation grace), `applicationId`, `disabledReason`, `consecutiveFailures`, timestamps, `updatedBy`.
- `webhooks/deliveries/{id}.json`: `id`, `eventId`, `eventType`, `subscriptionId`, `url`, `status` (`pending` / `delivered` / `failed` / `exhausted` / `disabled` depending on state), `attempts`, `nextAttemptAt`, `lastAttemptAt`, `lastStatusCode`, `lastError`, response details, timestamps.
- `events/{timestamp}-{eventId}.json`: persisted event envelope (`id`, `type`, `timestamp`, redacted `payload`, application/environment).

## Payloads and signing

Request headers:

- `Content-Type: application/json`
- `X-AppProvisionKit-Event: <event type>`
- `X-AppProvisionKit-Event-ID: <event id>`
- `X-AppProvisionKit-Delivery: <delivery id>`
- `X-AppProvisionKit-Timestamp: <unix seconds>`
- `X-AppProvisionKit-Signature: t=<unix>,v1=<hex hmac-sha256>,v1_old=<hex hmac-sha256>` (the `v1_old` component is included only while a rotated previous secret is within its 24-hour grace window).

Signature calculation:

```text
signed_payload = "<timestamp>." + raw_request_body
v1 = hex( HMAC-SHA256(secret, signed_payload) )
```

Verify on your server using the **raw body bytes** before JSON parsing:

1. Parse the signature header; reject if the timestamp is outside your tolerance (the SDK-side verifier default is 300 seconds and rejects clock skew in both directions).
2. Compute the expected HMAC with the current secret; accept if it matches. During rotation also accept the previous secret's `v1_old` value until the grace window ends.
3. Compare using a constant-time comparison.

Helper functions exported from `Console/lib/server/webhooks.ts`: `signWebhookPayload`, `buildSignatureHeader`, `verifySignatureHeader` (returns boolean; handles rotation and tolerance).

```ts
import { verifySignatureHeader } from "./lib/server/webhooks";
const raw = await readRawBody(req);
const header = req.headers["x-appprovisionkit-signature"] as string;
if (!verifySignatureHeader(header, raw, [process.env.AP_WEBHOOK_SECRET!])) return res.status(401).end();
```

(For your receiver, store the subscription secret shown once in the console in your own secret manager.)

### Redaction

Payloads are passed through `redactPayload` before persistence and delivery:

- Keys matching sensitive names (`secret`, `token`, `authorization`, `password`, `code`, `signature`, private key, etc.) are replaced with `[redacted]`.
- Strings containing JWT-like triplets are replaced with `[redacted-token]`.
- Arrays are bounded to 100 items and strings to 4,000 characters; depth beyond 8 is `[truncated]`.
- Raw access codes, authorization tokens, private keys, device challenge signatures, and administrative credentials are **never** included in webhook payloads. Event payloads carry IDs and safe metadata (for example `codeId`, `installationId`, `reason`), not secrets.

## SSRF protection

`validateWebhookDestination(url)` is applied when creating or updating a subscription:

- **HTTPS only**, port 443 only, no embedded credentials, no redirects are followed.
- Rejects `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.home.arpa`, `metadata.google.internal`, and blocked IP literals.
- Resolves DNS (`dns.lookup` with `{ all: true }`) and rejects the destination if **any** resolved address is loopback, private (RFC 1918), link-local, CGNAT, multicast, unspecified, documentation/benchmark ranges, IPv6 unique-local/link-local, IPv4-mapped blocked addresses, or cloud metadata addresses (`isBlockedAddress`).
- DNS is re-checked at delivery time; failures are recorded and retried without leaking internal network details in responses.
- Unsafe destinations return `400 invalid_request` through the admin API with a generic reason.

## Console

**Developer Infrastructure → Webhooks** (`/webhooks`):

- List subscriptions, create (name, URL, event checkboxes, optional application, description), edit name/URL/events/enabled, delete.
- **Secret shown exactly once** at creation and rotation. Rotate secret (`POST webhooks/{id}/rotate`) — the previous secret stays valid for 24 hours for zero-downtime rotation.
- **Send test delivery** (`POST webhooks/{id}/test`).
- Delivery log with status, attempts, last error, and response status; **Retry** (`POST webhooks/retry` `{ deliveryId }`); **Process queue** (`POST webhooks/process`).
- Event log (`GET webhooks/events?type=`).
- The page states delivery guarantees accurately (no exactly-once, local queue processing only).

## Admin API

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/v1/admin/system/webhooks` | List (with `events` catalog) / create `{ name, url, events[], applicationId?, description? }` → returns `{ subscription, secret }`. |
| `GET/PATCH/DELETE /api/v1/admin/system/webhooks/{id}` | Read / update / delete. |
| `POST /api/v1/admin/system/webhooks/{id}/rotate` | Rotate secret (returns new secret once). |
| `POST /api/v1/admin/system/webhooks/{id}/test` | Send `webhook.test`. |
| `GET /api/v1/admin/system/webhooks/deliveries` | Delivery log (`subscriptionId`, `status`, `limit`, `cursor`). |
| `GET /api/v1/admin/system/webhooks/events` | Event log (`type`, `limit`, `cursor`). |
| `POST /api/v1/admin/system/webhooks/retry` `{ deliveryId }` | Manual retry. |
| `POST /api/v1/admin/system/webhooks/process` | Process due retries. |

Webhook administration requires the `admin` or `owner` role. All webhook secrets are returned only once and stored server-side (never exposed in list views or audit details).

## SDK-side event observation

The Swift SDK has a separate in-process event stream (`manager.provision.events`) for changes observed by the app. Webhooks are a server-to-server integration; the SDK does not receive or send webhooks. See [EventObservation.md](EventObservation.md).

Related: [SecurityCenter.md](SecurityCenter.md), [InfrastructureLimitations.md](InfrastructureLimitations.md), [StorageArchitecture.md](StorageArchitecture.md), [ScheduledOperations.md](ScheduledOperations.md).
