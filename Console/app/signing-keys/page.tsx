"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { CopyBlock } from "@/components/CopyBlock";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { messageOf, sysUrl } from "@/lib/client/console";

interface KeyStatus {
  activeKeyId: string;
  tokenFormat: string;
  keys: { keyId: string; role: "active" | "previous"; fingerprint: string }[];
}

interface SettingsResponse {
  config: {
    signingKeyId: string;
    signingPublicKey: string;
    additionalPublicKeys: { keyId: string; publicKeyBase64: string }[];
  };
}

function SigningKeysContent() {
  const { request } = useConsole();
  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [keyData, settingsData] = await Promise.all([
        request<KeyStatus>(sysUrl("security/keys")),
        request<SettingsResponse>("/api/v1/admin/settings"),
      ]);
      setStatus(keyData);
      setSettings(settingsData);
    } catch (err) {
      setError(messageOf(err, "Could not load signing key status."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !status) return <LoadingState label="Loading signing key status…" />;

  const trustedSnippet = settings
    ? `trustedSigningKeys: [\n${[{ keyId: settings.config.signingKeyId, publicKeyBase64: settings.config.signingPublicKey }, ...(settings.config.additionalPublicKeys ?? [])]
        .map((key) => `    APTrustedSigningKey(keyID: "${key.keyId}", publicKeyBase64: "${key.publicKeyBase64}")`)
        .join(",\n")}\n]`
    : null;

  return (
    <div className="stack">
      <div className="banner banner-info">
        Tokens (policy tokens, authorization tokens, signed snapshots and proof tokens) are signed with JWS ES256. Only key identifiers and SHA-256 fingerprints are shown here; private keys never leave the server environment. The server&apos;s active public key and previous public keys are shown so you can configure <code className="mono">trustedSigningKeys</code> in your app.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      <SectionCard title="Token signing keys" description={status ? `Token format: ${status.tokenFormat} · Active key: ${status.activeKeyId}` : undefined} actions={<button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Refresh</button>}>
        {status && status.keys.length > 0 ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Key ID</th><th>Role</th><th>Fingerprint (SHA-256, first 16 hex characters)</th></tr></thead>
              <tbody>
                {status.keys.map((key) => (
                  <tr key={key.keyId}>
                    <td className="mono">{key.keyId}</td>
                    <td><Badge tone={key.role === "active" ? "success" : "neutral"}>{key.role}</Badge></td>
                    <td className="mono">{key.fingerprint}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="No key status available" description="Signing key status is read from the server configuration." />
        )}
      </SectionCard>

      {trustedSnippet ? (
        <SectionCard title="Trusted signing keys for APManager.swift" description="Paste this into the APConfiguration of your developer-owned APManager.swift. Include previous keys while tokens signed with them may still be valid.">
          <CopyBlock value={trustedSnippet} label="Copy configuration snippet" />
        </SectionCard>
      ) : null}

      <SectionCard title="Key rotation procedure" description="Rotation is deliberate and environment-driven. The console never generates or stores private keys on this page.">
        <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 8 }}>
          <li>Generate a new P-256 key pair on your own machine or in your deployment environment.</li>
          <li>Add the new key as <code className="mono">AP_SIGNING_KEY_ID</code>, <code className="mono">AP_SIGNING_PRIVATE_KEY</code> and <code className="mono">AP_SIGNING_PUBLIC_KEY</code> in the server environment variables, and move the old public key into <code className="mono">AP_ADDITIONAL_PUBLIC_KEYS</code>.</li>
          <li>Restart the console or redeploy so new tokens are signed with the new key. Old tokens stay verifiable while the previous public key is trusted.</li>
          <li>Update <code className="mono">trustedSigningKeys</code> in your shipped app so it trusts both keys. Ship the update before removing the previous key.</li>
          <li>Remove the previous key from <code className="mono">AP_ADDITIONAL_PUBLIC_KEYS</code> once all clients trust the new key. Verify with the Signing Keys page that only the active key remains.</li>
          <li>Signing key changes are recorded as security events (<code className="mono">signing_key_activity</code>) and audit entries. For an immediate credential reset, use <code className="mono">/api-credentials</code>.</li>
        </ol>
      </SectionCard>
    </div>
  );
}

export default function SigningKeysPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Signing Keys" description="Active and previous token signing keys, fingerprints and rotation guidance." />
        <SigningKeysContent />
      </div>
    </AppShell>
  );
}
