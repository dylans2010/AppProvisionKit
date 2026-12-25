"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface StorageSummary {
  namespace: string;
  health: { configured: boolean; reachable: boolean; namespace: string; latencyMs: number; checkedAt: string; error: string | null };
  counts: Record<string, number>;
  objects: number;
}

interface Integrity {
  configured: boolean;
  reachable: boolean;
  latencyMs: number;
  namespace: string;
  checkedAt: string;
  schemaMigration: { version: number; appliedAt?: string } | null;
  storageFailureEvents: number;
}

interface MigrationResult {
  schemaVersion: number;
  alreadyApplied: boolean;
  checked: number;
  invalid: string[];
  appliedAt: string;
}

function StorageContent() {
  const { request, notify, session, selectedApplicationId, environment } = useConsole();
  const writable = canWrite(session);
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [integrity, setIntegrity] = useState<Integrity | null>(null);
  const [migrations, setMigrations] = useState<MigrationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastAction, setLastAction] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summaryData, integrityData, migrationData] = await Promise.all([
        request<StorageSummary>(sysUrl("storage/summary")),
        request<Integrity>(sysUrl("security/integrity")),
        request<MigrationResult>(sysUrl("setup/migrations")),
      ]);
      setSummary(summaryData);
      setIntegrity(integrityData);
      setMigrations(migrationData);
    } catch (err) {
      setError(messageOf(err, "Could not load storage information."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (label: string, action: () => Promise<string>) => {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      setLastAction(result);
      notify(result, "success");
      await load();
    } catch (err) {
      const message = messageOf(err, "Storage operation failed.");
      setError(message);
      notify(message, "error");
    } finally {
      setBusy(false);
    }
  };

  const verifyStorage = () => run("Storage verification", async () => {
    const data = await request<{ reachable: boolean; latencyMs: number; error: string | null }>(sysUrl("setup/verify-storage"), { method: "POST", body: {} });
    if (!data.reachable) throw new Error(data.error ?? "Storage probe failed.");
    return `Storage probe passed in ${data.latencyMs} ms.`;
  });

  const runMigrations = () => run("Schema migrations", async () => {
    const data = await request<MigrationResult>(sysUrl("setup/migrations"), { method: "POST", body: {} });
    const invalid = data.invalid.length > 0 ? ` Invalid records: ${data.invalid.join(", ")}` : " All records passed validation.";
    return `Schema v${data.schemaVersion} ${data.alreadyApplied ? "already applied" : "applied"} at ${formatDateTime(data.appliedAt)}. Checked ${data.checked} record(s).${invalid}`;
  });

  const pruneSecurity = () => run("Security event pruning", async () => {
    const data = await request<{ removed: number }>(sysUrl("security/prune"), { method: "POST", body: {} });
    return `Pruned ${data.removed} old security event(s).`;
  });

  const runScheduler = () => run("Scheduler run", async () => {
    const data = await request<{ processed: { id: string; status: string }[] }>(sysUrl("scheduler/run"), { method: "POST", body: {} });
    return data.processed.length === 0 ? "Scheduler checked all scheduled operations: nothing was due." : `Scheduler processed ${data.processed.length} due operation(s): ${data.processed.map((item) => `${item.id} (${item.status})`).join(", ")}.`;
  });

  const processWebhooks = () => run("Webhook queue processing", async () => {
    const data = await request<{ processed: number; delivered: number; failed: number }>(sysUrl("webhooks/process"), { method: "POST", body: {} });
    return `Processed ${data.processed} due webhook deliveries: ${data.delivered} delivered, ${data.failed} failed.`;
  });

  const downloadCodeMetadata = async (format: "csv" | "json") => {
    if (!selectedApplicationId) return;
    setError(null);
    try {
      const response = await fetch(appUrl(selectedApplicationId, "codes/export", environment, { format }), { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error(`Export failed (${response.status}).`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `access-codes-${environment}-metadata.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(`Code metadata ${format.toUpperCase()} export downloaded (safe metadata only).`, "success");
    } catch (err) {
      setError(messageOf(err, "Code metadata export failed."));
    }
  };

  if (loading && !summary) return <LoadingState label="Loading storage information…" />;

  return (
    <div className="stack">
      <div className="banner banner-info">
        Vercel Blob is the only persistent store. Records are stored as individual JSON objects under the versioned namespace <code className="mono">app-provision-kit/v1/</code>; no single JSON object holds all application data. Single-record updates use ETag conditional writes, but <strong>multi-record transactions are not supported</strong> by object storage — where atomicity cannot be guaranteed, operations fail closed (for example redemption limits are claimed before session creation and a crash after the claim keeps the slot used). For backups, keep copies of exports and your Vercel Blob backups; this console does not delete storage records automatically except documented pruning. Derived counts on this page are not an authorization source.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {lastAction ? <div className="banner banner-success" role="status">{lastAction}</div> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only. Maintenance operations are disabled.</div> : null}

      <div className="form-grid">
        <SectionCard title="Storage health" description="Connection to the Blob store in your own Vercel account." actions={<button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Refresh</button>}>
          {summary ? (
            <dl className="kv">
              <dt>Status</dt><dd><Badge tone={summary.health.configured && summary.health.reachable ? "success" : "danger"}>{!summary.health.configured ? "not configured" : summary.health.reachable ? "reachable" : "unreachable"}</Badge></dd>
              <dt>Provider</dt><dd>Vercel Blob (private, server-side access only)</dd>
              <dt>Namespace</dt><dd className="mono">{summary.namespace}</dd>
              <dt>Latency</dt><dd>{summary.health.latencyMs} ms</dd>
              <dt>Checked at</dt><dd>{formatDateTime(summary.health.checkedAt)}</dd>
              <dt>Error</dt><dd className="cell-wrap">{summary.health.error ?? "—"}</dd>
            </dl>
          ) : null}
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void verifyStorage()} disabled={busy || !writable}>{busy ? "Working…" : "Verify persistent storage"}</button>
            <Link href="/settings/vercel" className="btn">Vercel Integration</Link>
          </div>
        </SectionCard>

        <SectionCard title="Integrity and schema" description="Schema migration marker and record validation status.">
          {integrity ? (
            <dl className="kv">
              <dt>Schema migration</dt><dd>{integrity.schemaMigration ? `v${integrity.schemaMigration.version} record present` : "Not applied yet — run migrations"}</dd>
              <dt>Applied</dt><dd>{migrations ? `${formatDateTime(migrations.appliedAt)} (${migrations.alreadyApplied ? "already applied" : "newly applied"})` : "—"}</dd>
              <dt>Records checked</dt><dd>{migrations ? `${migrations.checked} · ${migrations.invalid.length} invalid` : "—"}</dd>
              <dt>Storage failure events</dt><dd>{integrity.storageFailureEvents}</dd>
              <dt>Integrity check time</dt><dd>{formatDateTime(integrity.checkedAt)}</dd>
            </dl>
          ) : null}
          {migrations && migrations.invalid.length > 0 ? (
            <div className="banner banner-error" role="alert">Invalid records: {migrations.invalid.join(", ")}. Repair or restore these records before relying on them.</div>
          ) : null}
          <div className="row">
            <button type="button" className="btn" onClick={() => void runMigrations()} disabled={busy || !writable}>Run schema migrations</button>
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Objects by namespace" description="Object counts listed from your Blob store (paginated listing). Counts include records of every type stored under each prefix.">
        {summary ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Prefix</th><th>Objects</th></tr></thead>
              <tbody>
                {Object.entries(summary.counts).map(([prefix, count]) => (
                  <tr key={prefix}><td className="mono">{prefix}/</td><td>{count}</td></tr>
                ))}
                <tr><td><strong>Total</strong></td><td><strong>{summary.objects}</strong></td></tr>
              </tbody>
            </table>
          </div>
        ) : null}
      </SectionCard>

      <SectionCard title="Operations" description="Explicit maintenance tasks. Nothing runs in the background while the console is stopped.">
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={() => void pruneSecurity()} disabled={busy || !writable}>Prune old security events</button>
          <button type="button" className="btn" onClick={() => void runScheduler()} disabled={busy || !writable}>Run due schedules (all applications)</button>
          <button type="button" className="btn" onClick={() => void processWebhooks()} disabled={busy || !writable}>Process due webhook deliveries</button>
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <h3 className="card-title">Export code metadata</h3>
          <p className="field-hint">Exports safe metadata (IDs, labels, status, dates, redemptions, campaign and template IDs) for {selectedApplicationId || "no application"} in {environment}. Plaintext codes are never stored and are never included; export a plaintext batch from the Access Codes page immediately after creation.</p>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => void downloadCodeMetadata("csv")} disabled={!selectedApplicationId}>Download metadata CSV</button>
            <button type="button" className="btn btn-sm" onClick={() => void downloadCodeMetadata("json")} disabled={!selectedApplicationId}>Download metadata JSON</button>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}

export default function StorageManagementPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Storage Management" description="Storage health, namespace usage, migrations, exports and maintenance operations." />
        <StorageContent />
      </div>
    </AppShell>
  );
}
