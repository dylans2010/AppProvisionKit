# Self-Hosting AppProvisionKit

AppProvisionKit is a self-hosted stack: one Swift package (client) plus one Next.js console/server (yours). Every developer runs their own backend, owns their own Vercel account and private Blob store, and pays for their own usage. Nothing in the Swift package contacts infrastructure owned by the AppProvisionKit creator.

Related: [VercelIntegration.md](VercelIntegration.md), [Deployment.md](Deployment.md), [Configuration.md](Configuration.md), [StorageArchitecture.md](StorageArchitecture.md), [InfrastructureLimitations.md](InfrastructureLimitations.md).

## 1. Create a Vercel account and private Blob store

1. Create (or sign in to) your own Vercel account at <https://vercel.com>.
2. Create a **private** Vercel Blob store in your account or team (Vercel dashboard → Storage → Blob, or through the console's Vercel Integration Manager).
3. Copy the store's read/write token (`vercel_blob_rw_...`). This becomes `BLOB_READ_WRITE_TOKEN`.

The console uses Vercel Blob as its only persistent store. There is no database and no local file fallback. If `BLOB_READ_WRITE_TOKEN` is missing, API requests return `503 configuration_error`.

## 2. Run the console locally

Requirements: Node.js 20+ (tested with Node 24) and npm.

```bash
cd Console
npm ci
cp .env.example .env.local
```

Generate the security values from the repository root (Node scripts; nothing is uploaded):

```bash
node Scripts/generate-secrets.mjs
node Scripts/generate-signing-keys.mjs key-2026-01
node Scripts/generate-admin-password-hash.mjs
```

Put the outputs and your own `BLOB_READ_WRITE_TOKEN` into `Console/.env.local`. Then start the console:

```bash
npm run dev
```

Open <http://localhost:3000>. No custom domain or automatic deployment is required. For local HTTP development set `AP_SERVER_URL=http://localhost:3000`.

### Server environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Yes | Read/write token for **your** private Vercel Blob store. |
| `AP_ADMIN_USERNAME` / `AP_ADMIN_PASSWORD_HASH` | Yes | Primary administrator. Password stored only as an scrypt hash. In `.env.local`, escape each `$` in the hash as `\$` because Next.js expands `$name`; hosting dashboards take the raw value. |
| `AP_ADMIN_ROLE` | No | Role for the environment administrator: `owner` (default), `admin`, `operator`, `viewer`. |
| `AP_SESSION_SECRET` | Yes | At least 32 characters. Keys admin sessions, CSRF, and encryption of stored Vercel credentials. |
| `AP_CODE_HASH_SECRET` | Yes | At least 32 characters. HMAC lookup index for access codes. |
| `AP_SIGNING_PRIVATE_KEY` / `AP_SIGNING_PUBLIC_KEY` / `AP_SIGNING_KEY_ID` | Yes | ES256 key pair used to sign policy, authorization, snapshot, and proof tokens. |
| `AP_SERVER_URL` | Yes | Public base URL of this console (used for cookie `Secure` flag, OAuth redirect, and generated snippets). |
| `AP_ADDITIONAL_PUBLIC_KEYS` | No | JSON array of previous public keys during rotation. |
| `AP_VERCEL_CLIENT_ID` / `AP_VERCEL_CLIENT_SECRET` | No | Only for optional Vercel OAuth. |
| `AP_VERCEL_REDIRECT_URI` | No | Overrides the default callback `{AP_SERVER_URL}/api/v1/admin/vercel/callback`. |

`.env.local` is excluded from git. Never commit it. Only `Console/.env.example` with placeholders is tracked.

The console also supports **API Credentials** (`/api-credentials`): `POST /api/v1/admin/system/setup/credentials` generates a fresh signing key pair, `AP_SESSION_SECRET`, `AP_CODE_HASH_SECRET`, and administrator password. The generated values are returned **once**, never stored by the console, and replace your existing settings after you copy them into `.env.local` and restart. Using the scripts above is equivalent.

## 3. First-launch onboarding

On first sign-in, the console opens `/onboarding` (skippable; it can also be reached from the dashboard banner). The eight steps are driven by real server state from `GET /api/v1/admin/system/setup/onboarding`:

1. **Connect your Vercel account** — OAuth or manual token, or keep the `BLOB_READ_WRITE_TOKEN` configured in `.env.local`.
2. **Select an account or team.**
3. **Connect a Vercel project** — select an existing project or create one with explicit confirmation.
4. **Configure your private Blob store** — create or select a private store; set `BLOB_READ_WRITE_TOKEN`.
5. **Generate required security credentials** — show once, copy to `.env.local`, restart.
6. **Verify persistent storage** — `POST /api/v1/admin/system/setup/verify-storage` writes, reads, and deletes a probe object and records the result.
7. **Register your first application** — on `/applications`.
8. **Generate your `APManager.swift` configuration** — `GET /api/v1/admin/system/setup/snippet?applicationId=...&environment=...` returns a Swift snippet built from your server URL, application ID, environment, key ID, and public key.

Setup endpoints (all under `/api/v1/admin/system/setup/`, mutations require CSRF; `operator`+ for snippets, `admin`/`owner` for credentials, verification and migrations):

| Method and path | Purpose |
| --- | --- |
| `GET onboarding` | Steps with `done`, detail, `apManagerSnippet`, storage state. |
| `GET checklist` | Persisted setup checklist (`system/setup/checklist.json`). |
| `POST mark` `{ step }` | Mark `credentials`, `storage`, `first_application`, `apmanager`, or `completed`. |
| `POST credentials` | Generate new credentials once (never stored). |
| `POST verify-storage` | Probe Blob connectivity and record result. |
| `GET/POST migrations` | Report or apply baseline schema migration `v1`. |
| `GET snippet?applicationId=&environment=` | `APManager.swift` snippet for one application. |

## 4. Connect the Swift app to your backend

The app talks only to the `serverURL` you put in `APConfiguration`, and verifies tokens with the public key you embed. Public values (server URL, application ID, bundle identifier, signing key ID, public key) are safe in the app. Never embed `BLOB_READ_WRITE_TOKEN`, the signing private key, the session secret, or administrator credentials.

```swift
let configuration = APConfiguration(
    applicationID: "ap_app_your_id",
    bundleIdentifier: Bundle.main.bundleIdentifier ?? "com.example.app",
    environment: .production,
    serverURL: URL(string: "https://provision.example.com")!, // your backend
    trustedSigningKeys: [
        APTrustedSigningKey(keyID: "key-2026-01", publicKeyBase64: "YOUR_PUBLIC_KEY")
    ]
)
```

For local development against `http://localhost:3000`, also pass `allowsInsecureHTTP: true`. This is for development only; production builds should use HTTPS. If an iOS app uses cleartext HTTP locally, configure an App Transport Security exception in your app's `Info.plist` (for example `NSAppTransportSecurity` → `NSAllowsLocalNetworking`) for your development builds. The SDK does not modify your entitlements or `Info.plist`.

## 5. Deploy when ready

The console is **not** deployed automatically. When you are ready for production:

- Deploy the `Console/` Next.js app to your own Vercel account (or another Node.js host). See [Deployment.md](Deployment.md).
- Set the same environment variables (including your own `BLOB_READ_WRITE_TOKEN`) in the deployment.
- Set `AP_SERVER_URL` to your deployed HTTPS URL.
- Update `serverURL` in `APConfiguration` to your deployed URL.
- Verify `GET /api/v1/health` returns `200` and `POST /api/v1/admin/system/setup/verify-storage` succeeds.

Keep the deployment private if you do not want a public sign-in page; the console supports any HTTPS host. A custom domain is optional.

## 6. Managing credentials and infrastructure

- **Rotate admin password:** **Settings → Account security** (`POST /api/v1/admin/system/administrators/me/password`). Requires the current password.
- **Enable MFA:** optional TOTP (RFC 6238) under Account security. Authenticator secrets are encrypted at rest.
- **Additional administrators:** owners can create accounts with role `owner`, `admin`, `operator`, or `viewer` via `POST /api/v1/admin/system/administrators`. Each endpoint enforces the minimum role.
- **Administrative sessions:** view and revoke active sessions at `/admin-sessions`.
- **Signing keys:** rotate with new `AP_SIGNING_*` values and keep old public keys in `AP_ADDITIONAL_PUBLIC_KEYS` until apps update. See **Signing Keys** in the console and [Deployment.md](Deployment.md).
- **Blob token:** rotate in Vercel, then update `BLOB_READ_WRITE_TOKEN` and restart. Old tokens stop working immediately.
- **Billing and quotas:** your Vercel account is billed for Blob storage and operations. The console avoids whole-store scans on every request but lists per-prefix records for pages and evaluation; plan retention with **Security Policies → prune** and **Storage Management**.
- **Disconnecting/migrating:** see [VercelIntegration.md](VercelIntegration.md) and [StorageArchitecture.md](StorageArchitecture.md). Copy the JSON objects under `app-provision-kit/v1/` to the new store, point `BLOB_READ_WRITE_TOKEN` at it, and verify health.

## 7. Local server limits

The local console is a single Node.js process. When it is shut down or not running:

- Time-based state (code activation/expiry, announcement and maintenance windows, flag activation/expiry, staged configuration publication with `publishAt`, rollout changes at time) is still computed from authoritative timestamps when the server comes back.
- Operations that need an active worker (for example `capability.grant.expire` that writes state, or webhook deliveries/retries) do **not** run. Trigger them with **Scheduled Operations → Run due schedules** / **Storage Management → Process webhook queue** or call `POST /api/v1/admin/system/scheduler/run` and `POST /api/v1/admin/system/webhooks/process` from your own scheduler once deployed.
- Offline client apps do not receive new revocations or maintenance notices until their next contact with your backend. See [InfrastructureLimitations.md](InfrastructureLimitations.md).

No external cron service is configured automatically.
