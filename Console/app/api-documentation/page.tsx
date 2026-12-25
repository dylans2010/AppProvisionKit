"use client";

import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";

const PUBLIC_ENDPOINTS: { method: string; path: string; description: string }[] = [
  { method: "GET", path: "/api/v1/health", description: "Service and storage health." },
  { method: "GET", path: "/api/v1/policy", description: "Signed application policy token (JWS ES256) for the given context." },
  { method: "POST", path: "/api/v1/codes/redeem", description: "Redeem an access code. Returns authorization token, session ID, policy token and effective entitlements." },
  { method: "POST", path: "/api/v1/sessions/verify", description: "Verify a session and authorization token; enforces maintenance, emergency revocation and revocation state." },
  { method: "POST", path: "/api/v1/sessions/refresh", description: "Refresh an active session and receive a new authorization token." },
  { method: "POST", path: "/api/v1/sessions/revoke", description: "Revoke a session from the client." },
  { method: "POST", path: "/api/v1/devices/register", description: "Register an installation. Accepts an optional P-256 publicKey (base64 SPKI DER) for proof of possession." },
  { method: "POST", path: "/api/v1/devices/challenge", description: "Request a single-use challenge (120 s) bound to application, environment, installation and purpose." },
  { method: "POST", path: "/api/v1/devices/verify", description: "Verify the ECDSA P-256 signature over the challenge signing input and receive a 300 s proof token." },
  { method: "GET", path: "/api/v1/snapshot", description: "Consolidated signed snapshot (public + authorized sections). Send Authorization: Bearer <token> for the authorized section." },
  { method: "GET", path: "/api/v1/features", description: "Evaluated feature flag values from the public snapshot section." },
  { method: "GET", path: "/api/v1/configuration", description: "Effective remote configuration values from the public snapshot section." },
  { method: "GET", path: "/api/v1/releases/current", description: "Resolved release channel and eligibility." },
  { method: "GET", path: "/api/v1/updates", description: "Evaluated update requirement for the client version, build, platform and channel." },
  { method: "GET", path: "/api/v1/announcements", description: "Active announcements for the client context." },
  { method: "POST", path: "/api/v1/access-requests", description: "Submit an access request without a code. Returns a one-time requestToken." },
  { method: "GET", path: "/api/v1/access-requests/:id", description: "Read your own request status. Requires x-ap-request-token; foreign installations receive 404." },
  { method: "DELETE", path: "/api/v1/access-requests/:id", description: "Cancel your own pending request." },
  { method: "POST", path: "/api/v1/access-requests/:id/claim", description: "Atomically consume an approved request and receive a session token without entering a code." },
];

const ADMIN_GROUPS: { area: string; resources: string; minRole: string }[] = [
  { area: "Applications & access codes", resources: "Existing /api/v1/admin/applications/* routes plus /api/v1/admin/apps/{id}/codes/universal, codes/{codeId}/rotate, codes/export?format=csv|json", minRole: "operator (write)" },
  { area: "Provisioning metadata", resources: "profiles, profile-assignments, capabilities, capability-grants, code-templates, code-campaigns, groups (+ members, members/remove, members/bulk, activity)", minRole: "operator (write)" },
  { area: "Access requests", resources: "access-requests/config (GET/PUT), access-requests (GET/POST decide), access-requests/{id}/decide (action approve|deny|revoke|note; confirm:true)", minRole: "operator (write)" },
  { area: "Application control", resources: "feature-flags (+ action, duplicate, history, preview), configuration (+ draft, validate, publish, revisions, compare, rollback, export, import), releases/channels, releases/register, releases/promote, updates/policy, updates/evaluate, rollouts (+ action, adoption), maintenance (+ state, emergency), announcements (+ active), schedules (+ run)", minRole: "operator (write); admin for schedules/run and maintenance/emergency" },
  { area: "Security", resources: "security/events, security/overview, security/policy (GET/PUT), security/prune, security/assess, security/keys, security/integrity, security/revoke-installation", minRole: "viewer (read); admin (policy, prune, revocation)" },
  { area: "Administrators & sessions", resources: "administrators (GET/POST), administrators/{username}/role, administrators/{username} (DELETE), administrators/me/password, administrators/me/mfa/begin|confirm|disable, admin-sessions (GET/DELETE)", minRole: "owner for administrator management; any role for self-service" },
  { area: "Vercel Integration Manager", resources: "/api/v1/admin/system/vercel (view), connect, oauth/start, disconnect, scopes, scope, projects, projects/create (confirm:true), projects/select, stores, stores/create (confirm:true), stores/select, validate, token-status; callback at /api/v1/admin/vercel/callback", minRole: "admin (write)" },
  { area: "Webhooks & events", resources: "webhooks (GET/POST), webhooks/{id} (GET/PATCH/DELETE), webhooks/{id}/rotate, webhooks/{id}/test, webhooks/deliveries, webhooks/events, webhooks/retry, webhooks/process", minRole: "admin (write)" },
  { area: "Setup, storage & scheduler", resources: "setup/onboarding, setup/snippet, setup/credentials (POST, shown once), setup/verify-storage, setup/migrations, setup/mark, storage/summary, storage/health, scheduler/run", minRole: "admin (write); viewer (read)" },
];

const ERROR_CODES = [
  ["unauthenticated / session_expired", "Administrator session missing, expired (8 h) or idle for more than 2 h."],
  ["csrf_failed", "Missing or wrong x-ap-csrf header on an authenticated mutation."],
  ["permission_denied", "Your administrator role is lower than the role required for this action."],
  ["mfa_required", "The account has TOTP enabled; resend the login request with totp."],
  ["mfa_enrollment_required", "Security policy requires MFA for owner/admin accounts that have not enrolled."],
  ["validation_error", "A field failed strict runtime validation. The message names the field."],
  ["invalid_code / code_disabled / version_restricted / account_restricted / code_dependency_not_met / code_upgrade_rejected", "Access code redemption rejected for the stated reason."],
  ["device_key_missing / invalid_device_signature / challenge_replayed / challenge_expired / device_revoked", "Proof-of-possession or device state failure."],
  ["rate_limited", "Server-side fixed-window rate limit exceeded (redeem, access requests, login)."],
  ["storage_not_configured / storage_unavailable", "BLOB_READ_WRITE_TOKEN is missing or the Blob store is unreachable."],
];

export default function ApiDocumentationPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader
          title="API Documentation"
          description="Public SDK endpoints and protected administrative endpoints implemented by this console."
          actions={<a className="btn btn-primary" href="/openapi.yaml" download>Download OpenAPI 3.1 spec</a>}
        />
        <div className="banner banner-info">
          The versioned API lives under <code className="mono">/api/v1</code>. Administrative endpoints are never reachable with SDK credentials: they require an administrator session cookie plus the <code className="mono">x-ap-csrf</code> header (read it from <code className="mono">/api/auth/session</code> or the login response) for every POST, PUT, PATCH and DELETE. Every error uses the envelope <code className="mono">{'{ "error": { "code", "message", "requestId" } }'}</code>. Runtime request validation is strict; unknown fields are rejected where declared. Application and environment isolation is enforced from the request context and the stored scope of each record.
        </div>

        <SectionCard title="Public API (used by the Swift package)" description="Client context: applicationId, environment, bundleIdentifier, appVersion, buildNumber, sdkVersion, installationId and optional accountId. Context is sent in the JSON body for POST requests and as query parameters for GET requests.">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Method</th><th>Path</th><th>Description</th></tr></thead>
              <tbody>
                {PUBLIC_ENDPOINTS.map((endpoint) => (
                  <tr key={`${endpoint.method}-${endpoint.path}`}>
                    <td><span className="mono">{endpoint.method}</span></td>
                    <td className="mono cell-wrap">{endpoint.path}</td>
                    <td className="cell-wrap">{endpoint.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="stack" style={{ gap: 6 }}>
            <h3 className="card-title">Headers and tokens</h3>
            <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
              <li><span className="mono">Authorization: Bearer &lt;authorizationToken&gt;</span> — adds the authorized section to <span className="mono">/api/v1/snapshot</span>. Tokens are JWS ES256 (<span className="mono">typ: ap-authorization</span>) and bind application, environment, installation, session and device-binding.</li>
              <li><span className="mono">x-ap-request-token</span> — required for reading, cancelling or claiming an access request. The token is returned once at submission and stored as a SHA-256 digest.</li>
              <li>Signed snapshot tokens use <span className="mono">typ: ap-snapshot</span> with a 300-second lifetime. Verify the ES256 signature against your configured trusted signing keys, check application/environment binding, expiry and snapshot revision monotonicity.</li>
              <li>Proof tokens returned by <span className="mono">/api/v1/devices/verify</span> use <span className="mono">typ: ap-pop</span> and are valid for 300 seconds.</li>
            </ul>
          </div>
        </SectionCard>

        <SectionCard title="Administrative API" description="Protected counterparts for every subsystem. App-scoped endpoints live under /api/v1/admin/apps/{applicationId}/..., system endpoints under /api/v1/admin/system/...; existing /api/v1/admin/applications/{id}/... routes remain available.">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Area</th><th>Resources</th><th>Minimum role (mutations)</th></tr></thead>
              <tbody>
                {ADMIN_GROUPS.map((group) => (
                  <tr key={group.area}>
                    <td><strong>{group.area}</strong></td>
                    <td className="cell-wrap mono">{group.resources}</td>
                    <td className="cell-wrap">{group.minRole}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="banner banner-info">
            Roles: <strong>viewer</strong> (read-only) → <strong>operator</strong> (provisioning and application control writes) → <strong>admin</strong> (webhooks, Vercel integration, security policies, setup, storage, scheduler, emergency controls) → <strong>owner</strong> (administrator management). Every administrative request independently validates the role server-side. Sensitive actions (emergency controls, request approve/deny/revoke, rollouts cancel/complete, configuration rollback, channel promotion, Vercel project/store creation, installation revocation, webhooks deletion) require <span className="mono">confirm: true</span> in the request body.
          </div>
        </SectionCard>

        <SectionCard title="Error codes" description="Representative error codes from the standard envelope.">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Code(s)</th><th>Meaning</th></tr></thead>
              <tbody>
                {ERROR_CODES.map(([code, meaning]) => (
                  <tr key={code}><td className="mono cell-wrap">{code}</td><td className="cell-wrap">{meaning}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <a className="btn btn-sm" href="/openapi.yaml" download>OpenAPI specification (YAML)</a>
            <Link href="/webhooks" className="btn btn-sm">Webhooks</Link>
            <Link href="/access-requests" className="btn btn-sm">Access requests</Link>
            <Link href="/security-center" className="btn btn-sm">Security Center</Link>
          </div>
        </SectionCard>
      </div>
    </AppShell>
  );
}
