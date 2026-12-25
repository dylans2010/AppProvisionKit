"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AccountSecurity } from "@/components/AccountSecurity";
import { AppShell } from "@/components/AppShell";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice, LoadingState } from "@/components/ui";
import type { StorageHealthView } from "@/types/contracts";

interface SettingsResponse {
  username: string;
  config: {
    serverUrl: string;
    signingKeyId: string;
    signingPublicKey: string;
    additionalPublicKeys: { keyId: string; publicKeyBase64: string }[];
    storageConfigured: boolean;
    storageNamespace: string;
  };
  adminSessionTtlSeconds: number;
  serverTime: string;
  limitations: string[];
  storageHealth: StorageHealthView;
}

function SettingsContent() {
  const { request, notify, logout, session } = useConsole();
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<StorageHealthView | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await request<SettingsResponse>("/api/v1/admin/settings");
      setSettings(result);
      setHealth(result.storageHealth);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load settings.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const checkHealth = async () => {
    setCheckingHealth(true);
    setError(null);
    try {
      const result = await request<StorageHealthView>("/api/v1/admin/storage/health");
      setHealth(result);
      notify(result.reachable ? "Vercel Blob storage is reachable." : "Vercel Blob storage check failed.", result.reachable ? "success" : "error");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Storage health check failed.");
    } finally {
      setCheckingHealth(false);
    }
  };

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify(`${label} copied.`, "success");
    } catch {
      notify("Could not copy to the clipboard.", "error");
    }
  };

  if (loading && !settings) return <LoadingState label="Loading settings…" />;

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-description">Administrator session, signing configuration, storage status and known limitations. Secrets are read only from server environment variables and are never returned by the API.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Infrastructure, security and developer tools</h2>
        </div>
        <div className="card-body">
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            <Link href="/settings/vercel" className="btn btn-primary">Vercel Integration</Link>
            <Link href="/onboarding" className="btn">Setup checklist</Link>
            <Link href="/storage-management" className="btn">Storage Management</Link>
            <Link href="/signing-keys" className="btn">Signing Keys</Link>
            <Link href="/admin-sessions" className="btn">Administrative Sessions</Link>
            <Link href="/api-credentials" className="btn">API Credentials</Link>
            <Link href="/sdk-integration" className="btn">SDK Integration</Link>
            <Link href="/api-documentation" className="btn">API Documentation</Link>
            <Link href="/webhooks" className="btn">Webhooks</Link>
          </div>
        </div>
      </div>

      <AccountSecurity />

      {settings ? (
        <>
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Administrator</h2>
              <Badge tone="success">Signed in</Badge>
            </div>
            <div className="card-body">
              <dl className="kv">
                <dt>Username</dt>
                <dd>{settings.username}</dd>
                <dt>Session expires</dt>
                <dd>{session?.expiresAt ? new Date(session.expiresAt).toLocaleString() : "—"}</dd>
                <dt>Session lifetime</dt>
                <dd>{Math.round(settings.adminSessionTtlSeconds / 3600)} hours (HttpOnly, SameSite=Lax cookie, CSRF token on every mutation)</dd>
                <dt>Server time</dt>
                <dd>{new Date(settings.serverTime).toLocaleString()}</dd>
              </dl>
              <div style={{ marginTop: 12 }}>
                <button type="button" className="btn" onClick={() => void logout()}>Sign out</button>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Integration configuration</h2>
            </div>
            <div className="card-body">
              <dl className="kv">
                <dt>Server URL</dt>
                <dd className="mono">{settings.config.serverUrl}</dd>
                <dt>Signing key ID</dt>
                <dd className="mono">{settings.config.signingKeyId}</dd>
                <dt>Public verification key (base64 P-256)</dt>
                <dd>
                  <div className="row" style={{ alignItems: "flex-start" }}>
                    <code className="cell-wrap" style={{ flex: 1 }}>{settings.config.signingPublicKey}</code>
                    <button type="button" className="btn btn-sm" onClick={() => void copy(settings.config.signingPublicKey, "Public key")}>Copy</button>
                  </div>
                </dd>
                <dt>Additional trusted keys</dt>
                <dd>
                  {settings.config.additionalPublicKeys.length === 0
                    ? "None"
                    : settings.config.additionalPublicKeys.map((key) => (
                        <div key={key.keyId} className="mono cell-wrap">{key.keyId}: {key.publicKeyBase64}</div>
                      ))}
                </dd>
              </dl>
              <div className="banner banner-info" style={{ marginTop: 12 }}>
                The private signing key, Blob read/write token, session secret, code hash secret and administrator password hash stay on the server. Rotate keys by adding the new key to the server and to <code>trustedSigningKeys</code> in your app before switching the primary key.
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Storage status</h2>
              <Badge tone={health?.configured && health?.reachable ? "success" : "danger"}>
                {health?.configured && health?.reachable ? "Reachable" : health?.configured ? "Unreachable" : "Not configured"}
              </Badge>
            </div>
            <div className="card-body stack">
              <dl className="kv">
                <dt>Provider</dt>
                <dd>Vercel Blob (private access, server-side reads only)</dd>
                <dt>Namespace</dt>
                <dd className="mono">{health?.namespace ?? settings.config.storageNamespace}</dd>
                <dt>Read/write check</dt>
                <dd>{health?.configured ? (health.reachable ? `Passed in ${health.latencyMs} ms` : `Failed: ${health.error ?? "unknown error"}`) : "BLOB_READ_WRITE_TOKEN is missing"}</dd>
                <dt>Checked at</dt>
                <dd>{health?.checkedAt ? new Date(health.checkedAt).toLocaleString() : "—"}</dd>
              </dl>
              <div className="row">
                <button type="button" className="btn" onClick={() => void checkHealth()} disabled={checkingHealth}>
                  {checkingHealth ? "Checking…" : "Check storage health"}
                </button>
              </div>
              {!settings.config.storageConfigured ? (
                <div className="banner banner-error">
                  Vercel Blob storage is not configured. The server does not fall back to local files, memory or temporary storage. Set BLOB_READ_WRITE_TOKEN in Console/.env.local and restart the server.
                </div>
              ) : null}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Known limitations</h2>
            </div>
            <div className="card-body">
              <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 8 }}>
                {settings.limitations.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

export default function SettingsPage() {
  return (
    <AppShell>
      <SettingsContent />
    </AppShell>
  );
}
