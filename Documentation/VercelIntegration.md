# Vercel Integration

AppProvisionKit is self-hosted. AppProvisionKit does not use a Vercel account, project, Blob store, domain, or backend owned by the creator of AppProvisionKit. **You** own and pay for your Vercel infrastructure, your Blob store, your credentials, and your application data. The Swift package talks only to the backend URL you configure.

This guide explains the server-side **Vercel Integration Manager** (`APVercelManager` / `VercelManager` in the console) and how to connect your own Vercel account.

Official references:

- <https://vercel.com/docs>
- <https://vercel.com/docs/rest-api>
- <https://vercel.com/docs/vercel-blob>

> **Verification status:** live Vercel OAuth, project, and Blob API calls were **not** exercised in the build environment used for this expansion. Unit tests use a mocked `fetch`. Verify the connection against your own Vercel account before relying on it.

## How it works

The integration manager lives entirely on the console server. It stores its state at `app-provision-kit/v1/system/vercel/connection.json` and short-lived OAuth state at `system/vercel/oauth-state/{sha256(state)}.json`.

- **Credentials never reach browser JavaScript.** The access token is encrypted at rest with AES-256-GCM using a key derived from `AP_SESSION_SECRET`. Admin views expose only a token fingerprint, the connected account, the selected scope, project, store, and status.
- **Credentials never reach the Swift package.** Apps only receive the application ID, server URL, and public signing key.
- **No automatic deployment.** The manager validates Vercel resources and records selections. It does not deploy the console and does not edit your `.env.local` file.

## Connection methods

### 1. Vercel OAuth (Integrations)

OAuth requires an integration registered by **you** in the Vercel dashboard. Set these server environment variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `AP_VERCEL_CLIENT_ID` | Yes (for OAuth) | Client ID of your Vercel integration. |
| `AP_VERCEL_CLIENT_SECRET` | Yes (for OAuth) | Client secret of your Vercel integration. |
| `AP_VERCEL_REDIRECT_URI` | No | Overrides the callback URL. Default: `{AP_SERVER_URL}/api/v1/admin/vercel/callback`. |

The console uses the documented Authorization Code flow:

1. `POST /api/v1/admin/system/vercel/oauth/start` creates a single-use, administrator-bound `state` value (10 minute expiry) and returns `{ authorizeUrl, stateExpiresAt }`.
2. The browser opens `https://vercel.com/oauth/authorize?client_id=...&redirect_uri=...&state=...`.
3. Vercel redirects to `GET /api/v1/admin/vercel/callback?code=...&state=...`. The handler requires an authenticated admin session, verifies and consumes the state record, exchanges the code at `POST https://api.vercel.com/v2/oauth/access_token`, encrypts the token, reads the account with `GET /v2/user`, and redirects to `/settings/vercel?vercel=connected` (or `?vercel=error&message=...`).

If `AP_VERCEL_CLIENT_ID` or `AP_VERCEL_CLIENT_SECRET` is missing, the start endpoint returns `409 vercel_oauth_not_configured`. Use the manual token fallback instead.

### 2. Manual access token (fallback)

1. Create a Vercel access token in your Vercel account settings with access to the account or team you will use.
2. In the console open **Settings → Vercel Integration** and paste it into the manual token form. The console calls `POST /api/v1/admin/system/vercel/connect` with `{ "token": "..." }`.
3. The token is validated with `GET /v2/user`, encrypted, and stored server-side.

Manual tokens do not expire on a fixed schedule. Revoke them in Vercel and reconnect if a token leaks. A token rejected with `401`/`403` marks the connection status as `invalid` with an explanatory error.

## Console workflow (Settings → Vercel Integration)

The page `/settings/vercel` drives these endpoints (all require CSRF on mutations):

| Action | Endpoint |
| --- | --- |
| View connection | `GET /api/v1/admin/system/vercel` |
| Connect manually | `POST /api/v1/admin/system/vercel/connect` `{ token }` |
| Start OAuth | `POST /api/v1/admin/system/vercel/oauth/start` |
| Disconnect | `POST /api/v1/admin/system/vercel/disconnect` |
| List personal account and teams | `GET /api/v1/admin/system/vercel/scopes` |
| Select scope | `POST /api/v1/admin/system/vercel/scope` `{ type: "personal" \| "team", id, slug, name }` |
| List projects | `GET /api/v1/admin/system/vercel/projects` |
| Create project | `POST /api/v1/admin/system/vercel/projects/create` `{ name, confirm: true }` |
| Select project | `POST /api/v1/admin/system/vercel/projects/select` `{ id, name }` |
| List Blob stores | `GET /api/v1/admin/system/vercel/stores` |
| Create private Blob store | `POST /api/v1/admin/system/vercel/stores/create` `{ name, region?, projectId?, connectProject?, confirm: true }` |
| Select Blob store | `POST /api/v1/admin/system/vercel/stores/select` `{ id }` |
| Validate credentials and permissions | `POST /api/v1/admin/system/vercel/validate` |
| Check project for `BLOB_READ_WRITE_TOKEN` | `GET /api/v1/admin/system/vercel/token-status` |

Behavior details:

- **Scopes.** `GET /v2/teams` is used for team scope; team calls pass `teamId`. The personal scope uses the user ID returned by `GET /v2/user`.
- **Projects.** Lists use `GET /v10/projects`. Creating a project calls `POST /v11/projects` and **requires** `confirm: true`; without it the server returns `400`.
- **Blob stores.** Lists use `GET /v1/storage/stores` and keep only `type: "blob"` stores. Store creation calls `POST /storage/stores/blob` with `{ "name": ..., "access": "private" }` and **requires** `confirm: true`. Stores are created private only. Store lookup uses `GET /v1/storage/stores/{id}`.
- **Token status.** `GET /v10/projects/{id}/env` is checked for a `BLOB_READ_WRITE_TOKEN` key. The env value itself is never read or returned.
- **Validation.** `validate` checks the stored token against `GET /v2/user` and updates `lastValidatedAt`, `status`, and `lastError`. A `401`/`403` marks the connection `invalid` instead of silently succeeding.
- **Monitoring storage connectivity.** The Vercel manager tracks the connection (`connected`, `invalid`, `error`, `disconnected`). Actual Blob storage health for the console is separate: **System Health** and `GET /api/v1/admin/storage/health` probe the `BLOB_READ_WRITE_TOKEN` configured on the console itself.

## Completing the Blob setup

Selecting or creating a store in the Vercel manager does **not** configure the console's Blob token automatically, because the console cannot safely read or inject your deployment environment. After you create or select a private Blob store:

1. In the Vercel dashboard (or your project's environment variables), copy the store's `BLOB_READ_WRITE_TOKEN` (read/write token for that private store).
2. Put it in `Console/.env.local` as `BLOB_READ_WRITE_TOKEN` (or in your deployment's environment variables).
3. Restart the console and run **Storage Management → Verify storage** (`POST /api/v1/admin/system/setup/verify-storage`).

See [SelfHosting.md](SelfHosting.md) for the complete local and deployed setup.

## Disconnecting or migrating

- **Disconnect:** `POST /api/v1/admin/system/vercel/disconnect` clears the stored token, account, scope, project, and store selections. It does not delete any Vercel resources and does not change `BLOB_READ_WRITE_TOKEN`.
- **Rotate credentials:** disconnect and reconnect, or connect a new manual token. The new token overwrites the encrypted record; the old token should be revoked in Vercel.
- **Migrate to another account, team, or store:** create or select a new private Blob store in the target scope, export or copy your data from the old store, update `BLOB_READ_WRITE_TOKEN` for the console, verify storage health, and then disconnect the old Vercel connection. Storage records are plain JSON objects, so they can be copied with any Vercel Blob–compatible tool. There is no built-in automatic data migration tool; see [StorageArchitecture.md](StorageArchitecture.md).

## Permissions, billing, quotas, and security

- You are responsible for your Vercel usage, billing, quotas, project settings, and store retention.
- Grant the access token the smallest scope that still lets you select or create the project and Blob store you need. Tokens for teams must be able to access that team.
- The stored token is encrypted with a key derived from `AP_SESSION_SECRET`. Rotating `AP_SESSION_SECRET` makes the stored Vercel token unreadable; disconnect and reconnect after rotating it.
- Only administrators with the `admin` or `owner` role can change Vercel settings (`operator`/`viewer` receive `403 permission_denied`).
- Do not put the Vercel token, `BLOB_READ_WRITE_TOKEN`, signing private key, or administrator credentials into the Swift app or any client-side code.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `409 vercel_oauth_not_configured` | `AP_VERCEL_CLIENT_ID` / `AP_VERCEL_CLIENT_SECRET` are not set. Set them and restart, or use a manual token. |
| Callback redirects to `/login` | The admin session was missing or expired. Sign in and start OAuth again. |
| Callback shows `vercel=error` | Read the `message` query parameter. Common causes: expired or reused `state`, `redirect_uri` mismatch with the Vercel integration settings, or a rejected client secret. |
| `vercel_credentials_invalid` | The token was revoked or lacks permission. Reconnect with a new token. |
| `token-status` shows `hasBlobToken: false` | The selected project has no `BLOB_READ_WRITE_TOKEN`. Connect the private Blob store to that project in Vercel, then check again. |
| Store creation returns `400` | `confirm: true` was omitted, or the store name is outside 5–70 characters. |
| `Could not reach the Vercel API` / timeout | Network or firewall blocked the console server from reaching `api.vercel.com`. |
| Console still reports storage not configured | Selecting a store does not set the console token. Add `BLOB_READ_WRITE_TOKEN` to `Console/.env.local` and restart. |

Related: [SelfHosting.md](SelfHosting.md), [Deployment.md](Deployment.md), [StorageArchitecture.md](StorageArchitecture.md), [Storage Management](Console.md).
