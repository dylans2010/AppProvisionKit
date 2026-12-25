"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { CopyBlock } from "@/components/CopyBlock";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, ErrorNotice, LoadingState } from "@/components/ui";
import { canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface OnboardingView {
  checklist: { credentialsGeneratedAt: string | null; storageVerifiedAt: string | null };
  storage: { configured: boolean; reachable: boolean; namespace: string; error: string | null; checkedAt: string };
}

interface GeneratedCredentials {
  signingKeyId: string;
  env: Record<string, string>;
  notes: string[];
}

function CredentialsContent() {
  const { request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [view, setView] = useState<OnboardingView | null>(null);
  const [generated, setGenerated] = useState<GeneratedCredentials | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmGenerate, setConfirmGenerate] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<OnboardingView>(sysUrl("setup/onboarding"));
      setView(data);
    } catch (err) {
      setError(messageOf(err, "Could not load credential status."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const generate = async () => {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      const data = await request<GeneratedCredentials>(sysUrl("setup/credentials"), { method: "POST", body: {} });
      setGenerated(data);
      setConfirmGenerate(false);
      notify("New credentials generated. Copy them now — they are shown only once.", "success");
      void load();
    } catch (err) {
      setError(messageOf(err, "Could not generate credentials."));
      setConfirmGenerate(false);
    } finally {
      setBusy(false);
    }
  };

  const envText = generated
    ? [
        "# AppProvisionKit Console server environment (Console/.env.local)",
        "# Copy these values into Console/.env.local, then restart the console.",
        ...Object.entries(generated.env).map(([key, value]) => `${key}=${value}`),
        "BLOB_READ_WRITE_TOKEN=<paste the read/write token of your own private Vercel Blob store>",
      ].join("\n")
    : "";

  return (
    <div className="stack">
      <div className="banner banner-error" role="note">
        <strong>Sensitive values:</strong> generated credentials are shown once in this browser and are never stored by the console or sent to the Swift package. Put them only in your server-side environment file (<code className="mono">Console/.env.local</code> or your hosting provider&apos;s environment variables). Never expose server secrets to browser JavaScript, client applications or source control.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only. Generating credentials requires the admin role.</div> : null}

      <div className="form-grid">
        <SectionCard title="Security credentials" description="Generate a new P-256 signing key pair, session secret, code hash secret and administrator password hash.">
          {loading && !view ? (
            <LoadingState label="Loading credential status…" />
          ) : view ? (
            <dl className="kv">
              <dt>Credentials generated</dt><dd>{view.checklist.credentialsGeneratedAt ? formatDateTime(view.checklist.credentialsGeneratedAt) : "Not recorded on this server"}</dd>
              <dt>Storage</dt><dd><Badge tone={view.storage.configured && view.storage.reachable ? "success" : "danger"}>{!view.storage.configured ? "BLOB_READ_WRITE_TOKEN missing" : view.storage.reachable ? "reachable" : "unreachable"}</Badge> {view.storage.error ? <span className="cell-muted">{view.storage.error}</span> : null}</dd>
              <dt>Namespace</dt><dd className="mono">{view.storage.namespace}</dd>
            </dl>
          ) : null}
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => setConfirmGenerate(true)} disabled={busy || !writable}>{busy ? "Working…" : "Generate new credentials…"}</button>
            <Link href="/settings/vercel" className="btn">Vercel Integration</Link>
            <Link href="/storage-management" className="btn">Storage Management</Link>
          </div>
        </SectionCard>

        <SectionCard title="Required server environment variables" description="Every value belongs to your own deployment. Nothing is hardcoded by AppProvisionKit.">
          <dl className="kv">
            <dt className="mono">BLOB_READ_WRITE_TOKEN</dt><dd>Read/write token of your own private Vercel Blob store. Create or select the store in Vercel Integration, then copy the token into your server environment. The console never has a fallback store.</dd>
            <dt className="mono">AP_SERVER_URL</dt><dd>Public URL of your backend (for example http://localhost:3000 for local use). Used for generated configuration and the Vercel OAuth callback.</dd>
            <dt className="mono">AP_ADMIN_USERNAME, AP_ADMIN_PASSWORD_HASH</dt><dd>Primary administrator account. The hash is produced by credential generation; plaintext passwords are never stored.</dd>
            <dt className="mono">AP_ADMIN_ROLE</dt><dd>Role of the environment administrator: owner (default), admin, operator or viewer.</dd>
            <dt className="mono">AP_SESSION_SECRET, AP_CODE_HASH_SECRET</dt><dd>Server secrets used for session/integration encryption and code lookup hashing. Rotating them invalidates existing admin sessions and encrypted Vercel credentials.</dd>
            <dt className="mono">AP_SIGNING_KEY_ID, AP_SIGNING_PRIVATE_KEY, AP_SIGNING_PUBLIC_KEY</dt><dd>Token signing key (P-256). The public key and key ID are shared with your app through trustedSigningKeys.</dd>
            <dt className="mono">AP_ADDITIONAL_PUBLIC_KEYS</dt><dd>Optional previous public keys kept trusted during key rotation.</dd>
            <dt className="mono">AP_VERCEL_CLIENT_ID, AP_VERCEL_CLIENT_SECRET</dt><dd>Optional. Needed only for Vercel OAuth sign-in. Without them, connect with a manual Vercel access token.</dd>
            <dt className="mono">AP_VERCEL_REDIRECT_URI</dt><dd>Optional override for the OAuth callback URL (default: <span className="mono">$AP_SERVER_URL/api/v1/admin/vercel/callback</span>).</dd>
          </dl>
        </SectionCard>
      </div>

      {generated ? (
        <SectionCard title="Generated credentials (shown once)" description={`Signing key ID: ${generated.signingKeyId}`}>
          <CopyBlock
            value={envText}
            label="Copy .env.local values"
            secret
            warning="These secrets replace the current server credentials. Save them in Console/.env.local (or your hosting environment variables) and restart the console now. They cannot be shown again. Keep BLOB_READ_WRITE_TOKEN from your own Vercel Blob store."
          />
          <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
            {generated.notes.map((note, index) => <li key={index}>{note}</li>)}
          </ul>
        </SectionCard>
      ) : null}

      <ConfirmDialog
        open={confirmGenerate}
        title="Generate new server credentials?"
        description="This creates a new signing key pair, session secret, code hash secret and administrator password hash. Existing sessions become invalid, Vercel credentials encrypted with the old session secret can no longer be decrypted, and existing tokens stop verifying once you replace the server environment. You must copy the values into Console/.env.local and restart the console."
        confirmLabel="Generate credentials"
        destructive
        busy={busy}
        onConfirm={() => void generate()}
        onCancel={() => setConfirmGenerate(false)}
      />
    </div>
  );
}

export default function ApiCredentialsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="API Credentials" description="Generate and manage the server-side credentials that protect your deployment." />
        <CredentialsContent />
      </div>
    </AppShell>
  );
}
