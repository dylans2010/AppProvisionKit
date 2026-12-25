# Console Guide

The console is the browser interface for administrators. It is a Next.js 16 application with React 19 and TypeScript. It talks only to its own API routes; all storage access happens server-side against Vercel Blob.

## Sign in

Open `/login`. Enter `AP_ADMIN_USERNAME` and the password that matches `AP_ADMIN_PASSWORD_HASH`. On success the server sets an HttpOnly session cookie and returns a CSRF token; the UI redirects to the requested page or `/dashboard`.

- Invalid credentials show a generic error. Ten failed attempts per IP within 10 minutes trigger a 429 message with a retry time.
- If server configuration is incomplete, login shows the configuration error message (variable names only).
- `middleware.ts` redirects page requests without a cookie to `/login?next=...`; API calls independently return `401`.
- Sign out clears the server-side session and the cookie.

## Navigation

The sidebar contains:

- **Application selector**: choose the active application. Archived applications remain selectable and are marked.
- **Environment selector**: `Dev`, `Beta`, `Prod` (development, beta, production). The selected pair drives every page except global settings and "All activity".
- **Manage links**: Overview, Applications, Access Codes, Devices, Sessions, Policies, Activity, Settings.
- **Footer**: theme toggle (light/dark, remembered in localStorage) and Sign out.

The top bar shows the current page title and a global search box. Submitting a search navigates to **Access Codes** with the query pre-filled. On narrow screens the sidebar collapses behind a menu button.

## Overview

- Application name, bundle identifier, ID and environment.
- Stat cards: registered applications, restricted applications (not public mode), active codes, revoked codes, authorized devices in the environment, active sessions.
- Storage health: configured/reachable badge, latency, namespace, checked time, server URL, error if any.
- Recent provisioning activity from the audit log with a link to the full Activity page.
- Refresh reloads live data from Blob.

## Applications

- Table: name, ID, bundle identifier, environments, active/archived and provisioning on/off badges, updated time.
- **Register application**: name, reverse-DNS bundle identifier, supported environments. The server generates `ap_app_...`, creates a default policy for each selected environment and writes an audit event.
- **Select** sets the global application.
- **Edit** changes name, bundle identifier and environments. Adding an environment creates its default policy; removing an environment hides it from new SDK calls while leaving existing stored records.
- **Integration** opens a dialog with the application ID, policy summaries per environment and a copyable Swift configuration snippet built from the server's public URL, key ID and public key.
- **Disable / Enable** toggles application-level provisioning.
- **Archive / Restore** asks for confirmation. Archived applications are rejected by the public API.

## Access Codes

### Creating codes

Two tabs:

1. **Generate random codes** - prefix, suffix, random length, group size, separator, count (1..200), character sets (uppercase, lowercase, numbers, symbols), exclude ambiguous, custom alphabet, case sensitivity, plus metadata fields. A live preview shows a deterministic sample format, total length, alphabet size, entropy estimate, warnings and errors. The submit button is disabled while validation errors exist.
2. **Custom code** - code value, case sensitivity and the same metadata fields. Client-side checks mirror server rules before submission.

Metadata: label, notes, activation time, expiration time, maximum redemptions, device binding (use policy default / required / not required), authorization duration override.

After creation a one-time panel shows the plaintext codes with **Copy all**, **Export .txt**, and **Dismiss**. The panel warns that plaintext cannot be recovered. Notices also explain redemption-limit semantics and the one-time display. Dismissing clears the plaintext from component state.

### Listing and filters

- Table columns: code hint (prefix/suffix style, ID, source, case sensitivity, device binding), label and notes, effective status badge (with stored status when it differs), redemptions (count or count/max), expiration, creation time, actions.
- Search by hint, label, notes, prefix, suffix, status or ID (never by the hidden code value). Debounced by 300 ms.
- Status filter: all, active, disabled, scheduled, expired, revoked.
- Sort: newest, oldest, by label, most redeemed.
- Cursor pagination with **Load more**.

### Row actions

- **Edit**: changes label, notes, activation/expiration, max redemptions (not below current count), device binding and duration. Revoked codes cannot be edited.
- **Disable / Reactivate**: blocks or restores new redemptions without changing existing sessions. Expired codes cannot be reactivated.
- **Revoke**: confirmation dialog with an optional checkbox **Also invalidate sessions established with this code**. Revocation is permanent. The result message reports revoked session count.

## Devices

- Search by installation ID, platform, OS version, app version, build or code ID; filter by all/authorized/unauthorized/revoked; load more.
- Table: installation ID, platform + OS version, app version/build, status badge, code ID, registration time, last seen time, action.
- **Revoke** asks for confirmation and warns that the device cannot be un-revoked from the console. Revocation also revokes its sessions; the toast shows how many.

## Sessions

- Search by session ID, authorization ID, installation ID, code ID, version or build; filter by all/active/expired/revoked/stale; load more.
- Table: session/authorization ID, device-bound flag, installation and optional account, app version/build, code ID, effective status with revocation reason, issue and expiry times, policy revision/generation, action.
- **Revoke** asks for confirmation. Verification or refresh will reject the session afterwards.

## Policies

- Header shows current mode, revision and generation badges.
- **Current policy** card shows application, environment, last modified time and author.
- Form fields: mode, session duration, revalidation interval, maximum offline duration, minimum app version/build, six boolean flags, allowed account IDs (one per line or comma-separated), custom message, maintenance message.
- **Invalidate all existing sessions on save** checkbox: when checked, saving asks for a second confirmation and explains the generation increment and session revocation.
- Save reports the new revision and revoked session count. Reset restores the loaded values. Reload fetches current values.
- Server validation errors appear in an error banner; explicit note that invalidating is irreversible for existing sessions.

## Activity

- Scope toggle: **Current app & env** or **All activity**.
- Table: time, action, actor, application/environment, target type and ID, JSON details.
- Client-side text filter across loaded events.
- Cursor pagination with **Load more** (100 per page).
- Refresh reloads from the start.

## Settings

- Administrator username, session expiry and lifetime, server time, Sign out.
- Integration configuration: server URL, signing key ID, public verification key with Copy, additional trusted keys, rotation note.
- Storage status: provider, namespace, read/write probe result and latency, last checked time, **Check storage health** button, and a configuration error banner when the Blob token is missing.
- Known limitations list (object storage semantics, rate-limit record cleanup, login IP rate limiting, offline revocation delay, client-side enforcement).
- No secret is displayed: only public values and storage health.

## Theme, accessibility and preferences

- Light and dark themes; initial theme follows the OS when no preference is stored. An inline head script applies the stored theme before paint.
- Form controls have labels; dialogs use `role="dialog"`, `aria-modal`, focus the Cancel button, close on Escape and restore focus on close. Toasts use polite live regions (assertive for errors).
- Motion is limited: skeletons and spinners are disabled under `prefers-reduced-motion`; sidebar transition respects it.
- Non-sensitive preferences stored in localStorage: `apk.theme`, `apk.selectedApplicationId`, `apk.environment`.

## Error and empty states

- Loading states use skeletons with `aria-busy` and status text.
- Errors show a banner with the server's safe message and a Retry button where useful.
- Empty states explain the next action (for example register an application, create codes, no matching filters).
- When no application exists or is selected, each application-scoped page shows a link to Applications.
