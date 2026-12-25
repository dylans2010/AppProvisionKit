# Threat Model

## Scope and assumptions

- The console server and Vercel Blob are trusted. If either is compromised, all server secrets and records are exposed; no client-side design can prevent that.
- The app binary and the user's device are untrusted. A determined user can modify the binary, hook the network, or preload a valid token.
- TLS is used between app and server in production. The administrator uses a browser over HTTPS.
- The administrator's browser and machine are trusted after login, subject to standard web threats (XSS, CSRF, session theft).

## Threats and mitigations

### 1. Code guessing or brute force

**Threat**: An attacker submits many possible codes to redeem an authorization.

**Mitigations**:
- Default generated codes carry 12 characters from a 34-character unambiguous alphabet (about 61 bits); the generator enforces at least 24 bits and warns below 48.
- Redemption is rate limited per IP (30 per 5 minutes) and per installation (20 per 10 minutes), persisted in Blob with conditional writes and shared across instances.
- Wrong codes return the same `401 invalid_code` as unknown codes.
- Failed lookups and invalid codes are not audited with the attempted value (no secret logging).
- Administrators can set `maxRedemptions`, `expiresAt` and shorter `authorizationDurationSeconds`.

**Residual risk**: An attacker with many IPs and installation IDs can attempt more guesses. Use custom codes of comparable entropy or add edge rate limiting at your hosting provider. The login IP key uses `x-forwarded-for`, which is only trustworthy behind your hosting proxy.

### 2. Access code leakage from storage or responses

**Threat**: Someone reads Blob records, admin API responses, logs or audit events to obtain valid codes.

**Mitigations**:
- Blob records store only an HMAC lookup hash (file name) and a salted scrypt digest. Plaintext is returned once at creation and never stored.
- Admin views (`CodeView`) omit the digest; audit details omit code values; API errors are generic.
- Blob is private (`access: "private"`, `useCache: false`) and its token is server-only.
- Plaintext codes appear only in the creation response and in-memory console state; no localStorage or logs.

**Residual risk**: A compromised server or a leaked `BLOB_READ_WRITE_TOKEN` plus `AP_CODE_HASH_SECRET` still does not reveal plaintext codes (only digests), but an attacker with both secrets could offline-crack weak custom codes and could mint admin sessions if they also had `AP_SESSION_SECRET`. Protect all server secrets.

### 3. Forged authorization or policy tokens

**Threat**: An attacker crafts a token granting access, or alters an existing one.

**Mitigations**:
- Tokens are compact JWS ES256. The app pins trusted public keys; `kid` must match a pinned key, `alg` must be `ES256`, `typ` must match, signature must verify, and claims must bind application, environment, installation (when bound) and response IDs.
- Expiry and not-before checks use a 60-second skew allowance.
- The private key exists only on the server.

**Residual risk**: A modified app can ignore token verification entirely. That is the core limit of all client-side gating; see threat 8.

### 4. Replay of a valid token on another device

**Threat**: A user copies a valid authorization token to a second installation.

**Mitigations**:
- `deviceBindingRequired: true` (default) binds sessions to the redeeming installation; verification compares token and context installation IDs.
- Administrator device revocation blocks all sessions for an installation.

**Residual risk**: When device binding is disabled on code and policy, a copied token works until expiry or revocation. Codes shared across installations rely on `maxRedemptions` and revocation.

### 5. Credential theft or admin account takeover

**Threat**: Attacker guesses, phishes or steals admin credentials or session cookies.

**Mitigations**:
- Passwords stored only as scrypt hashes; comparison is constant time. There is a single admin account defined by environment variables.
- Persistent rate limit on failed logins (10 per IP per 10 minutes).
- Session cookie is HttpOnly, SameSite=Lax, Secure in production; server stores only the SHA-256 of the session ID; 8-hour TTL.
- CSRF header required for every mutation; login and logout are covered.
- Security headers (frame deny, nosniff, referrer policy, permissions policy).
- Secrets never reach the browser; the admin API returns only safe views and public configuration.

**Residual risk**: No multi-factor authentication, no account recovery and no per-user accounts. Protect the admin password and deployment environment. Use Vercel's access controls for deployment secrets.

### 6. Cross-site request forgery and XSS

**Threat**: A hostile site triggers admin mutations using the victim's cookie, or injects script into the console.

**Mitigations**:
- Custom CSRF header (`x-ap-csrf`) with a per-session random token; browsers cannot set custom headers cross-origin without CORS approval, and no permissive CORS headers are issued.
- SameSite=Lax cookie limits cross-site sending on non-navigation requests.
- React escapes all rendered values; no raw HTML insertion of user data.
- Input validation and length limits on every field.

**Residual risk**: A same-site XSS or compromised dependency would bypass CSRF. Keep dependencies minimal and updated (`npm audit`).

### 7. Storage race conditions

**Threat**: Concurrent redemptions exceed `maxRedemptions`; concurrent admin edits overwrite each other; duplicate custom codes.

**Mitigations**:
- Code records are created with `allowOverwrite: false`, so duplicates fail with `409 duplicate_code`.
- Redemption claims and admin updates use read-modify-write with ETag `ifMatch` and bounded retries (8 attempts). Redemption decisions are made inside the conditional update, so only one writer can claim the final slot.
- Lowering `maxRedemptions` below the redemption count is rejected.
- Policy saves increment revision under conditional writes.

**Residual risk**: After a successful claim, creating the session and marking the device can fail (for example a transient Blob error). The code slot is not rolled back, so the limit fails closed with a lost slot. Session creation failure returns an error to the client; a retry with the same idempotency key gets `409 idempotency_conflict` because the session is missing. Administrators can raise `maxRedemptions` or create new codes.

### 8. Patching the client to bypass gating

**Threat**: A user modifies the app to ignore `.authorizationRequired` or the SDK entirely.

**Mitigation**: None on the client. The SDK is a product-feature control. Protect valuable backend resources (paid content, APIs, data) with your own server-side authentication and authorization. Use revocation, short offline windows and server checks to limit exposure.

### 9. Offline device missing a revocation

**Threat**: A revoked user keeps access while offline until the offline window ends.

**Mitigations**: Offline window bounded by policy; session expiry also bounds access; cached policy expiry (7 days) bounds local rules; client refresh on foreground re-checks.

**Residual risk**: Access persists up to the offline window after revocation. Set a short window for sensitive apps.

### 10. Information disclosure via errors, logs or diagnostics

**Threat**: Stack traces, error bodies or diagnostics reveal secrets or storage layout.

**Mitigations**:
- `handleApiError` returns generic messages and a random `requestId` for unexpected errors; it logs only the error name.
- `ConfigurationError` messages list only variable names, not values.
- Audit details contain safe operational facts.
- SDK diagnostics are bounded, redacted and never uploaded automatically.
- Tests assert that stored objects and admin settings responses contain none of the configured secrets or plaintext codes.

**Residual risk**: Hosting provider logs may capture URLs (which include application IDs and environments, not secrets). Keep codes and tokens out of query strings; AppProvisionKit sends them only in JSON bodies or path segments that never contain secrets.

### 11. Denial of service and cost abuse

**Threat**: Flooding public endpoints consumes Blob operations or causes cost.

**Mitigations**: Rate limits per IP and installation; bounded payload sizes via validation; bounded list limits (max 200); no unbounded recursion; constant-size JSON records; idempotency history capped at 20 entries per code.

**Residual risk**: Rate limiting itself performs Blob operations per request. Apply platform-level rate limiting or WAF rules at your host for internet-facing deployments.

## Security checklist before production

- [ ] All nine required environment variables set with generated, high-entropy secrets.
- [ ] `AP_SERVER_URL` uses HTTPS; `allowsInsecureHTTP` is false in the app.
- [ ] `AP_ADMIN_PASSWORD_HASH` produced by the script with a unique strong password.
- [ ] Blob store is private; token has access only to the intended project.
- [ ] Signing key rotation plan in place (additional public keys supported on both sides).
- [ ] Policies reviewed: modes, offline window, revalidation, device binding, version floors.
- [ ] Valuable backend resources protected by your own server authentication.
- [ ] `.env.local`, `.env`, keys and tokens excluded from git (verify with `git status`).
- [ ] `Scripts/verify.sh` passes.
- [ ] Live storage health check passes in **Settings** on the deployed instance.
