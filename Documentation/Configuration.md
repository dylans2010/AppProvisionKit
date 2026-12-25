# Configuration

Configuration exists in two places: the **app** (`APConfiguration`) and the **console server** (environment variables). Only public values cross into the app.

## App configuration (`APConfiguration`)

| Parameter | Required | Default | Notes |
| --- | --- | --- | --- |
| `applicationID` | yes | - | Server-generated `ap_app_...` value. |
| `bundleIdentifier` | yes | - | Reverse-DNS identifier; must match the registered application. |
| `environment` | yes | - | `.development`, `.beta` or `.production`. |
| `serverURL` | yes | - | Base URL of the console. Must be HTTPS unless `allowsInsecureHTTP` is true. |
| `trustedSigningKeys` | yes | - | One or more `APTrustedSigningKey(keyID:publicKeyBase64:)`. The active key plus any previous keys during rotation. |
| `appVersion` | no | bundle value | Compared with policy `minimumAppVersion` when set. |
| `buildNumber` | no | bundle value | Compared with `minimumBuildNumber` when set. |
| `allowsInsecureHTTP` | no | `false` | Development only. Allows an `http://` server URL. |
| `keychainService` | no | derived | Keychain service identifier for stored records. |
| `offlineAuthorizationEnabled` | no | `true` | Set false to forbid offline authorization entirely. |
| `maximumOfflineDurationOverride` | no | policy value | Caps the policy's offline window from the client side. |
| `revalidationIntervalOverride` | no | policy value | Caps the policy's revalidation interval from the client side. |
| `networkConfiguration` | no | defaults | Timeouts, retry policy, response size cap. |
| `logging` | no | defaults | Log level and redaction-safe logging behavior. |
| `accountIdentity` | no | `nil` | Optional account identifier used by `account_restricted` policy mode. |
| `registersDeviceOnInitialize` | no | `true` | Registers installation metadata on initialization. |
| `integrityProvider` | no | `nil` | Optional `APIntegrityProviding` hook (for example an App Attest wrapper). Not required. |

`configuration.validate()` throws a typed `APConfigurationError` for missing/invalid application ID, bundle identifier, server URL, insecure HTTP without opt-in, empty trusted keys, invalid public keys, or invalid SDK version. `APProvisionManager` catches validation failures and publishes `.configurationError` with a safe message instead of crashing.

### Trusted keys

`APTrustedSigningKey.publicKeyBase64` is the uncompressed P-256 point, 65 bytes starting with `0x04`, encoded as base64. The console shows this value under **Settings** and **Applications -> Integration**. `decodedKey()` produces a `P256.Signing.PublicKey`.

### Key rotation

1. Generate a new key pair (`Scripts/generate-signing-keys.mjs`).
2. Put the new key ID and public key in `trustedSigningKeys` in your released app, keeping the old key in the list.
3. Add the old key to the server's `AP_ADDITIONAL_PUBLIC_KEYS`, then switch `AP_SIGNING_KEY_ID`, `AP_SIGNING_PRIVATE_KEY` and `AP_SIGNING_PUBLIC_KEY` to the new key.
4. Once older app versions are retired, remove the old key from both sides.

Tokens are always signed with the active server key. Verification accepts any key in `trustedSigningKeys` whose `keyID` matches the token header.

## Console server configuration

Required environment variables (see `Console/.env.example`):

| Variable | Description |
| --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob read/write token for a **private** store. Required. |
| `AP_ADMIN_USERNAME` | Administrator username. |
| `AP_ADMIN_PASSWORD_HASH` | scrypt hash in `scrypt$N$r$p$saltHex$hashHex` format. Generate with `Scripts/generate-admin-password-hash.mjs`. In `.env.local`, escape each `$` as `\$` (the script prints this form). Hosting dashboards take the raw value. |
| `AP_SESSION_SECRET` | At least 32 characters. Keys administrator session ID hashes and CSRF comparisons. |
| `AP_CODE_HASH_SECRET` | At least 32 characters. Keys the HMAC lookup index for access codes. |
| `AP_SIGNING_PRIVATE_KEY` | P-256 private key, PKCS#8 DER base64. Server-only secret. |
| `AP_SIGNING_PUBLIC_KEY` | P-256 uncompressed public key (65 bytes) base64. |
| `AP_SIGNING_KEY_ID` | Key identifier placed in JWS headers. |
| `AP_SERVER_URL` | Public base URL of the console, no trailing slash. |

Optional:

| Variable | Description |
| --- | --- |
| `AP_ADDITIONAL_PUBLIC_KEYS` | JSON array `[{"keyId":"...","publicKeyBase64":"..."}]` of previous public keys still trusted during rotation. |
| `AP_ADMIN_ROLE` | Role of the environment administrator when no stored record overrides it: `owner` (default), `admin`, `operator`, `viewer`. |
| `AP_VERCEL_CLIENT_ID`, `AP_VERCEL_CLIENT_SECRET`, `AP_VERCEL_REDIRECT_URI` | Your own Vercel integration for OAuth. Optional; manual access-token connection works without them. |
| `AP_TEST_BLOB_DIR` | **Local browser testing only.** When set, the console uses a file-backed Blob driver in that directory instead of Vercel Blob. Never set this in production. |
| `AP_VERCEL_API_BASE_URL` | **Local testing only.** Overrides the Vercel API base URL so the connection flow can be tested against a fake API. Never set this in production. |

Configuration is validated on every request (`readConfig()`). Missing or invalid variables produce a `ConfigurationError`: the console does not start with fake storage or placeholder credentials. Public endpoints answer `503` with `{"error":{"code":"configuration_error",...}}` (health returns a degraded body), and login returns `503`. `/api/auth/session` still returns an unauthenticated view.

## Secret handling

- Never commit `.env`, `.env.local` or any secret. The root `.gitignore` excludes them.
- The browser receives only public configuration: server URL, signing key ID, public key, additional public keys, storage configured flag and namespace.
- The private signing key, Blob token, administrator password hash and session/code secrets never leave the server process and are never included in API responses, audit details or logs.
- Changing `AP_SESSION_SECRET` invalidates all administrator sessions. Changing `AP_CODE_HASH_SECRET` changes code lookup hashes, making existing stored codes unredeemable and leaving orphaned records.
