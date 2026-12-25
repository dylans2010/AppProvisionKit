# Security Policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to the repository maintainer through GitHub's private vulnerability reporting for `dylans2010/AppProvisionKit`, or open a draft security advisory. Do not open a public issue with exploit details, secrets, tokens or access codes.

Include: affected component (Swift SDK or console), version or commit, reproduction steps, impact, and any suggested fix. Do not include real credentials or production data.

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x | Yes |

## Secrets

Never commit or share:

- `BLOB_READ_WRITE_TOKEN`
- `AP_ADMIN_PASSWORD_HASH` (and the plaintext password)
- `AP_SESSION_SECRET`
- `AP_CODE_HASH_SECRET`
- `AP_SIGNING_PRIVATE_KEY`
- `.env`, `.env.local` or any populated environment file

The root `.gitignore` excludes `.env*`, keys, certificates and build output. Only `Console/.env.example` with empty placeholders is tracked.

The signing **public** key, signing key ID, server URL, application ID and bundle identifier are not secrets and are safe to embed in apps.

If a secret is exposed: rotate it immediately. Rotating `AP_SESSION_SECRET` invalidates all admin sessions. Rotating `BLOB_READ_WRITE_TOKEN` requires updating the deployment environment. Rotating the signing key follows the rotation procedure in `Documentation/Deployment.md`. Rotating `AP_CODE_HASH_SECRET` invalidates lookup hashes for existing codes; issue new codes.

## Implemented security controls

- **Server-only secrets**: missing configuration returns `503 configuration_error`; no default credentials, no fake storage, no local fallback.
- **Admin authentication**: scrypt password hash, constant-time verification, server-side session records keyed by SHA-256 of a random session ID, HttpOnly SameSite=Lax cookie (Secure in production/HTTPS), 8-hour TTL, persistent login rate limit (10 failures per IP per 10 minutes).
- **CSRF**: per-session token required in `x-ap-csrf` on every non-GET admin/auth request; constant-time comparison.
- **Access codes**: stored only as keyed HMAC lookup index and salted scrypt digest; plaintext returned once; admin views and stored records never contain plaintext, and admin responses never include the digest.
- **Tokens**: compact JWS ES256 with pinned P-256 public keys; algorithm, key ID, type, signature, claims, application/environment/installation binding and expiry are verified.
- **Optimistic concurrency**: ETag conditional writes for redemption limits, idempotency, policy updates and admin sessions.
- **Input validation**: identifiers restricted to safe path segments; all request fields validated for type, length and range; errors use generic messages with request IDs.
- **Headers**: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` restrictions.
- **No secret logging**: unhandled errors log only the error name; audit details exclude secrets.

Details: `Documentation/SecurityModel.md` and `Documentation/ThreatModel.md`.

## Known limitations

- Client-side enforcement (the SDK) is a product feature, not a security boundary. A modified app can bypass it. Protect valuable backend resources with server-side authentication.
- Offline devices do not learn about revocations until they reach the server; bounded by the policy offline window and session expiry.
- Single administrator account; no MFA, roles or account recovery beyond environment changes.
- Login and redemption rate limits use the client IP from `x-forwarded-for` / `x-real-ip`; deploy behind a trusted proxy and add platform-level rate limiting for internet-facing use.
- Vercel Blob is not transactional. Redemption claims fail closed if session creation later fails, which can consume a slot.
- Automated tests exercise an in-memory Blob driver and a mocked `@vercel/blob` module, not live Vercel Blob.

## Security checklist for deployments

- [ ] All nine required environment variables set with generated high-entropy values.
- [ ] `AP_SERVER_URL` uses HTTPS; `allowsInsecureHTTP` is false in released apps.
- [ ] Blob store is private and its token is limited to the intended project.
- [ ] Signing key rotation plan includes old public keys on both sides before switching.
- [ ] Policies reviewed: mode, offline window, device binding, revalidation and version minimums.
- [ ] Valuable backend resources protected independently of the SDK.
- [ ] `./Scripts/verify.sh` passes.
- [ ] Live storage health check passes on the deployed instance.
- [ ] No secrets are present in git history or build output.
