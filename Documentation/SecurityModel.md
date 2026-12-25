# Security Model

This document describes the controls implemented in AppProvisionKit and the responsibilities that remain with the integrator. See [ThreatModel.md](ThreatModel.md) for adversarial scenarios.

## Assets and secrets

| Asset | Where it lives | Protection |
| --- | --- | --- |
| Signing private key (P-256) | Console server env `AP_SIGNING_PRIVATE_KEY` | Server-only; never returned by APIs, never logged, excluded from git. |
| Vercel Blob token | Server env `BLOB_READ_WRITE_TOKEN` | Server-only; Blob driver reads it from config. |
| Admin password hash | Server env `AP_ADMIN_PASSWORD_HASH` | scrypt with random salt, constant-time verification. Plaintext is never stored. |
| Admin session ID | HttpOnly cookie, hashed (SHA-256) as the storage key | Server-side session record in Blob; random 256-bit ID; 8-hour TTL. |
| CSRF token | Returned in `/api/auth/session` and login response | Compared in constant time on every non-GET admin/auth request. |
| `AP_SESSION_SECRET` | Server env | Keys admin session ID hashing. 32+ chars enforced. |
| `AP_CODE_HASH_SECRET` | Server env | Keys the HMAC lookup index for access codes. 32+ chars enforced. |
| Access-code plaintext | Shown once at creation; never stored | Salted scrypt digest + keyed lookup hash only. |
| Authorization/policy tokens | Client Keychain + network | ES256 signed; verified against pinned public keys. |
| Signing public key | App configuration and console API | Public by design. |

Secret values are never returned by any API. Tests assert this for admin settings, code views and stored Blob objects.

## Authentication and session security

- Login compares the username using SHA-256 + constant-time comparison and verifies the password with scrypt (parameters read from the stored hash, bounded to prevent abuse).
- Failed logins are rate limited persistently in Blob: 10 attempts per IP per 10 minutes. Attempts increment a counter atomically with ETag conditional writes; the limit is enforced across server instances that share the Blob store. Successful login resets the counter.
- Sessions are stored server-side keyed by `sha256(sessionId)`; the raw ID is only in the cookie. Forging or replaying the key requires access to Blob plus the raw cookie.
- Cookie attributes: `HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`, plus `Secure` when `NODE_ENV=production` or `AP_SERVER_URL` is HTTPS. The app sets `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and a restrictive `Permissions-Policy` on all responses.
- CSRF: non-GET requests to admin/auth endpoints require `x-ap-csrf` matching the session record; missing or wrong token returns `403 csrf_failed`.
- Logout deletes the server-side session and clears the cookie. Sessions expire after 8 hours; expired records are deleted when encountered.
- `middleware.ts` redirects page requests without a session cookie to `/login`. The API independently verifies the session; middleware is not the security boundary.

## Authorization boundaries

- **Public API**: only accepts application ID, environment and device-supplied context. It never exposes lists, records or administrative data. It returns signed tokens or status payloads. Errors use `{ "error": { "code", "message", "requestId" } }` with generic messages and no internal details.
- **Admin API**: every handler calls `requireAdmin` through `requireAdminRoute`; mutations require CSRF. Application-scoped routes validate IDs and environment values. Admin views use safe view mappers that omit digests and internal fields.
- **Storage paths**: identifiers are validated against `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` and `..` is rejected before any Blob path is built. Public installation IDs are further restricted to `[A-Za-z0-9_-]`.

## Cryptography

- **Tokens**: compact JWS, `alg: ES256` with P-256 keys and raw 64-byte `r||s` signatures (CryptoKit compatible). Verification checks the algorithm, known `kid`, signature, `typ`, required claims, application/environment binding, and expiry with a 60-second clock-skew allowance. Unsigned (`alg: none`), HMAC or unknown-key tokens are rejected.
- **Access codes**: lookup uses HMAC-SHA256 with `AP_CODE_HASH_SECRET` over the normalized code and scope. Verification uses scrypt (N=16384, r=8, p=1, 64-byte output) with a per-record random 16-byte salt and constant-time comparison. Both are checked: a wrong key does not find the file, and a mismatched digest fails even if a file is found.
- **Code generation**: `crypto.randomInt` for each character; minimum 24 bits of entropy enforced, warning below 48 bits.
- **ID generation**: `crypto.randomBytes`; admin session IDs are 32 random bytes base64url.
- **Timing**: credential, CSRF and digest comparisons use `crypto.timingSafeEqual` on equal-length buffers.
- **Password hashing**: scrypt N=16384, r=8, p=1, 64-byte output, 16-byte salt, format `scrypt$N$r$p$saltHex$hashHex`. Verification rejects malformed or out-of-range parameters.

## Transport and browser security

- Production requires HTTPS (`AP_SERVER_URL` https). The only exception is `allowsInsecureHTTP: true` for local development.
- The console UI never uses `dangerouslySetInnerHTML` for user data (the only inline script is a fixed theme initializer). React escapes rendered strings. Codes and metadata are rendered as text.
- Plaintext codes live only in React component state for the one-time result panel and are cleared on dismissal; they are not written to localStorage, cookies or logs. The console stores only non-sensitive preferences (theme, selected application, environment) in localStorage.
- URLs for admin fetch calls are built with `encodeURIComponent` on IDs.

## Client-side SDK protections

- Keychain storage with device-only accessibility where available; namespace includes application ID and environment; clearing authorization removes local tokens and best-effort revokes remotely.
- Policy and authorization tokens verified before use; token claims must match the expected application/environment/installation and response IDs.
- Access codes validated for shape before sending; codes and tokens are excluded from logs and diagnostics; diagnostics are bounded (200 events) and redacted.
- No client secret exists. The app can verify tokens but cannot mint them.
- Optional integrity hook (`APIntegrityProviding`); not required and not a substitute for server-side protection.

## Fail-closed behavior

- Missing configuration returns `503 configuration_error`; there is no fake storage or default credential.
- Blob errors surface as `503 storage_unavailable` or typed conflicts; requests are never silently accepted.
- Redemption claims that cannot be recorded or retried return `409`; limits are never exceeded under concurrency. A claim whose session creation fails is not rolled back, so the limit fails closed.
- Code revocation that fails to apply returns an error instead of a success response.
- Health reports `degraded` / `503` when storage is unreachable.

## Integrator responsibilities

- Keep all server secrets in environment variables or a secret manager; rotate on exposure.
- Use HTTPS in production and never enable `allowsInsecureHTTP` in released apps.
- Protect valuable backend resources with server-side authentication. Client-side gating is not a security boundary.
- Choose policy modes, offline windows and redemption limits appropriate to the value of the protected content.
- Do not log access codes, tokens or admin credentials in the app or in proxy logs.
- Review [ThreatModel.md](ThreatModel.md) before deploying.
