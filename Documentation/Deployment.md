# Deployment

The console runs as a standard Next.js application. It can run locally for development or be deployed to any Node.js host that supports Next.js 16, including Vercel. The repository contains no deployment automation and no automatic deploy configuration; deployment is an explicit manual step.

## Prerequisites

- Node.js 20.9 or newer (Next.js 16 requirement) and npm.
- A **private** Vercel Blob store and its read/write token (`BLOB_READ_WRITE_TOKEN`).
- Swift 6 toolchain for the SDK package (only needed to build/test the SDK, not to run the console).

## 1. Generate secrets

From the repository root:

```bash
node Scripts/generate-secrets.mjs
node Scripts/generate-signing-keys.mjs key-2026-01
node Scripts/generate-admin-password-hash.mjs
```

Save the outputs directly into your environment file or secret manager. Do not paste them into chat, issues or commits.

- Keep `AP_SIGNING_PRIVATE_KEY`, `BLOB_READ_WRITE_TOKEN`, `AP_SESSION_SECRET`, `AP_CODE_HASH_SECRET` and `AP_ADMIN_PASSWORD_HASH` server-only.
- Only `AP_SIGNING_PUBLIC_KEY` and `AP_SIGNING_KEY_ID` are copied into app configuration.
- Keep generated secrets stable. Changing `AP_CODE_HASH_SECRET` makes existing stored codes unredeemable. Changing `AP_SESSION_SECRET` signs out administrators.

## 2. Local development

```bash
cd Console
npm install
cp .env.example .env.local
# Fill .env.local with the generated values and a private Blob token.
npm run dev
```

Open `http://localhost:3000`. The console redirects to `/login`. Sign in with `AP_ADMIN_USERNAME` and the password you hashed.

`AP_SERVER_URL=http://localhost:3000` is suitable for local development and the iOS Simulator. For a physical device on the LAN, use `http://<mac-lan-ip>:3000` and set `allowsInsecureHTTP: true` in the app configuration for development only.

The dev server binds to `localhost` by default (`next dev -p 3000`). Do not expose a development server to untrusted networks.

## 3. Create a private Blob store

In the Vercel dashboard:

1. Open **Storage**, create a **Blob** store, and choose **Private** access.
2. Copy the store's read/write token into `BLOB_READ_WRITE_TOKEN` for the console environment.
3. Do not configure public access. The console reads and writes only server-side.

Storage health is verifiable at any time from **Settings -> Check storage health** or `GET /api/v1/admin/storage/health`.

## 4. Deploy the console

### Option A: Vercel

1. Import the GitHub repository `https://github.com/dylans2010/AppProvisionKit` into Vercel.
2. Set **Root Directory** to `Console`. Next.js is detected automatically. Build command `npm run build`, install `npm install`.
3. Add the nine required environment variables and optionally `AP_ADDITIONAL_PUBLIC_KEYS` in **Project Settings -> Environment Variables** for Production (and Preview if desired). Connect the private Blob store to the project or paste its token.
4. Set `AP_SERVER_URL` to the final production URL, for example `https://provision.example.com` (no trailing slash, HTTPS).
5. Deploy. Do not enable automatic production deploys from feature work if you want manual control.
6. Verify:
   - `GET https://provision.example.com/api/v1/health` returns `{"status":"ok","storage":"ok",...}`.
   - Sign in at `/login`.
   - **Settings -> Check storage health** passes.
   - Create an application, generate a code, and redeem it with the SDK or `curl`.

### Option B: Node.js host

Run `npm ci && npm run build` in `Console`, then `npm run start` (binds port 3000). Provide the environment variables through the host's secret mechanism. Put the app behind an HTTPS reverse proxy and preserve `x-forwarded-for` so login and redemption rate limits can identify clients. Do not enable caching for `/api/*`.

### Middleware note

`Console/middleware.ts` runs on the Node runtime under Next.js 16's proxy convention. It only checks for the presence of the session cookie to redirect page navigations; API handlers always verify the session server-side.

## 5. Post-deploy configuration

1. Open **Applications -> Register application** and copy the application ID, server URL, key ID and public key from **Integration**.
2. Put those public values into the app's `APConfiguration`.
3. Create codes under **Access Codes** and deliver them through a secure channel.
4. Review the policy before sharing codes: mode, minimum version, offline window, session duration, revalidation interval and device binding.

## 6. Key rotation

1. Generate a new key pair with a new key ID.
2. Add the new public key to `trustedSigningKeys` in the app and ship an app update. Keep the old key in the list.
3. Add the old key to `AP_ADDITIONAL_PUBLIC_KEYS` on the server, then switch `AP_SIGNING_KEY_ID`, `AP_SIGNING_PRIVATE_KEY` and `AP_SIGNING_PUBLIC_KEY` to the new values and redeploy.
4. After old app versions are retired, remove the old key from the app and from `AP_ADDITIONAL_PUBLIC_KEYS`.

## 7. What is not provided

- No automatic deployment workflow, CI configuration or infrastructure-as-code.
- No live Vercel Blob verification in this repository's automated checks: tests use an in-memory driver and a mocked `@vercel/blob` module. Live storage persistence must be verified in a configured environment (the health check and a manual redemption smoke test).
- No domain, TLS certificates or DNS setup.
- No database backups; rely on Vercel Blob's durability and your own export process if needed.
- No native admin app; the browser console is the administrative interface.

## Rollback

Vercel keeps previous deployments; promoting an earlier deployment is the fastest rollback. Because state lives in Blob and record schemas are additive (`schemaVersion: 1`), rolling back the console code does not roll back stored records. If a schema change is ever introduced, keep it backward compatible or migrate records explicitly.
