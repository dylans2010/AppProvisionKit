"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface HealthView {
  configured: boolean;
  reachable: boolean;
  latencyMs: number;
  namespace: string;
  checkedAt: string;
  error: string | null;
}

interface SummaryView {
  namespace: string;
  health: HealthView;
  counts: Record<string, number>;
  objects: number;
}

interface IntegrityView {
  schemaMigration: { version: number; appliedAt?: string } | null;
  storageFailureEvents: number;
}

interface KeyStatus {
  activeKeyId: string;
  tokenFormat: string;
  keys: { keyId: string; role: string; fingerprint: string }[];
}

interface MigrationView {
  schemaVersion: number;
  alreadyApplied: boolean;
  checked: number;
  invalid: string[];
  appliedAt: string;
}

interface EventRow {
  id: string;
  timestamp: string;
  type: string;
  severity: string;
  message: string;
  applicationId: string | null;
  environment: string | null;
}

function HealthContent() {
  const { request, notify, session, selectedApplicationId, environment } = useConsole();
  const writable = canWrite(session);
  const [health, setHealth] = useState<HealthView | null>(null);
  const [summary, setSummary] = useState<SummaryView | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityView | null>(null);
  const [keys, setKeys] = useState<KeyStatus | null>(null);
  const [migrations, setMigrations] = useState<MigrationView | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastAction, setLastAction] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const results = await Promise.allSettled([
      request<HealthView>("/api/v1/admin/storage/health").catch(() => request<SummaryView>(sysUrl("storage/summary")).then((data) => data.health)),
      request<SummaryView>(sysUrl("storage/summary")),
      request<IntegrityView>(sysUrl("security/integrity")),
      request<KeyStatus>(sysUrl("security/keys")),
      request<MigrationView>(sysUrl("setup/migrations")),
      request<{ items: EventRow[] }>(sysUrl("security/events", { limit: 10, severity: "high" })),
    ]);
    const [healthResult, summaryResult, integrityResult, keysResult, migrationsResult, eventsResult] = results;
    setHealth(healthResult.status === "fulfilled" ? healthResult.value : null);
    setSummary(summaryResult.status === "fulfilled" ? summaryResult.value : null);
    setIntegrity(integrityResult.status === "fulfilled" ? integrityResult.value : null);
    setKeys(keysResult.status === "fulfilled" ? keysResult.value : null);
    setMigrations(migrationsResult.status === "fulfilled" ? migrationsResult.value : null);
    setEvents(eventsResult.status === "fulfilled" ? eventsResult.value.items ?? [] : []);
    const failed = results.find((item) => item.status === "rejected");
    if (failed && failed.status === "rejected") setError(messageOf(failed.reason, "Some health checks failed."));
    setLoading(false);
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (label: string, action: () => Promise<string>) => {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      const message = await action();
      setLastAction(message);
      notify(message, "success");
      await load();
    } catch (err) {
      const message = messageOf(err, `${label} failed.`);
      setError(message);
      notify(message, "error");
    } finally {
      setBusy(false);
    }
  };

  const verifyStorage = () => run("Storage verification", async () => {
    const data = await request<{ reachable: boolean; latencyMs: number; error: string | null }>(sysUrl("setup/verify-storage"), { method: "POST", body: {} });
    if (!data.reachable) throw new Error(data.error ?? "Storage probe failed.");
    return `Storage verification passed in ${data.latencyMs} ms.`;
  });

  const runMigrations = () => run("Migrations", async () => {
    const data = await request<MigrationView>(sysUrl("setup/migrations"), { method: "POST", body: {} });
    return `Schema v${data.schemaVersion} ${data.alreadyApplied ? "already applied" : "applied"}; ${data.checked} record(s) checked, ${data.invalid.length} invalid.`;
  });

  const runScheduler = () => run("Scheduler", async () => {
    const data = await request<{ processed: { id: string; status: string }[] }>(sysUrl("scheduler/run"), { method: "POST", body: {} });
    return data.processed.length === 0 ? "Scheduler: no due operations." : `Scheduler processed ${data.processed.length} operation(s).`;
  });

  const processWebhooks = () => run("Webhook queue", async () => {
    const data = await request<{ processed: number; delivered: number; failed: number }>(sysUrl("webhooks/process"), { method: "POST", body: {} });
    return `Webhook queue: processed ${data.processed}, delivered ${data.delivered}, failed ${data.failed}.`;
  });

  const checkSelectedOverview = async () => {
    if (!selectedApplicationId) return;
    setError(null);
    try {
      const data = await request<{ items: EventRow[] }>(sysUrl("security/events", { applicationId: selectedApplicationId, environment, limit: 8 }));
      setEvents(data.items ?? []);
      notify(`Loaded ${(data.items ?? []).length} recent security event(s) for ${selectedApplicationId} (${environment}).`, "success");
    } catch (err) {
      setError(messageOf(err, "Could not load security events for the selected application."));
    }
  };

  if (loading && !summary && !health) return <LoadingState label="Loading system health…" />;

  return (
    <div className="stack">
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {lastAction ? <div className="banner banner-success" role="status">{lastAction}</div> : null}

      <div className="grid-stats">
        <div className="stat">
          <div className="stat-label">Persistent storage</div>
          <div className="stat-value">{health?.reachable ? "Reachable" : health?.configured ? "Unreachable" : "Not configured"}</div>
          <div className="stat-hint">{health ? `${health.latencyMs} ms · checked ${formatDateTime(health.checkedAt)}` : "Storage health unavailable"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Stored objects</div>
          <div className="stat-value">{summary ? summary.objects : "—"}</div>
          <div className="stat-hint">{summary ? `Namespace ${summary.namespace}` : "Namespace unavailable"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Schema version</div>
          <div className="stat-value">{migrations ? `v${migrations.schemaVersion}` : "—"}</div>
          <div className="stat-hint">{migrations ? `${migrations.checked} checked · ${migrations.invalid.length} invalid` : "Migration state unavailable"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Active signing key</div>
          <div className="stat-value mono" style={{ fontSize: 18 }}>{keys?.activeKeyId ?? "—"}</div>
          <div className="stat-hint">{keys ? `${keys.tokenFormat} · ${keys.keys.length} trusted key(s)` : "Key status unavailable"}</div>
        </div>
      </div>

      <div className="form-grid">
        <SectionCard title="Storage and schema" description="Vercel Blob connectivity, migration marker and integrity summary." actions={<button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Refresh</button>}>
          <dl className="kv">
            <dt>Provider</dt><dd>Vercel Blob (private, developer-owned)</dd>
            <dt>Namespace</dt><dd className="mono">{health?.namespace ?? summary?.namespace ?? "—"}</dd>
            <dt>Last health check</dt><dd>{formatDateTime(health?.checkedAt)}</dd>
            <dt>Error</dt><dd className="cell-wrap">{health?.error ?? "—"}</dd>
            <dt>Migration applied</dt><dd>{migrations ? `${formatDateTime(migrations.appliedAt)} (${migrations.alreadyApplied ? "already applied" : "newly applied"})` : "—"}</dd>
            <dt>Storage failure events</dt><dd>{integrity?.storageFailureEvents ?? "—"}</dd>
          </dl>
          {!health?.configured ? (
            <div className="banner banner-error">BLOB_READ_WRITE_TOKEN is missing. Set it in Console/.env.local or configure your Blob store through <Link href="/settings/vercel">Vercel Integration</Link>. The console never falls back to local files, memory or temporary storage.</div>
          ) : null}
          {!writable ? <div className="banner banner-info">Your role is read-only. Operations below are disabled.</div> : null}
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary" onClick={() => void verifyStorage()} disabled={busy || !writable}>Verify storage</button>
            <button type="button" className="btn" onClick={() => void runMigrations()} disabled={busy || !writable}>Run migrations</button>
            <button type="button" className="btn" onClick={() => void runScheduler()} disabled={busy || !writable}>Run scheduler</button>
            <button type="button" className="btn" onClick={() => void processWebhooks()} disabled={busy || !writable}>Process webhook queue</button>
          </div>
        </SectionCard>

        <SectionCard title="Signing keys" description="Only key identifiers and fingerprints are shown.">
          {keys ? (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Key ID</th><th>Role</th><th>Fingerprint</th></tr></thead>
                <tbody>
                  {keys.keys.map((key) => (
                    <tr key={key.keyId}><td className="mono">{key.keyId}</td><td><Badge tone={key.role === "active" ? "success" : "neutral"}>{key.role}</Badge></td><td className="mono">{key.fingerprint}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="field-hint">Signing key status is unavailable.</p>}
          <div className="row">
            <Link href="/signing-keys" className="btn btn-sm">Signing key details</Link>
            <Link href="/storage-management" className="btn btn-sm">Storage management</Link>
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="Recent high-severity security events"
        description="Real persisted events only. The button filters by the application and environment selected in the sidebar."
        actions={<button type="button" className="btn btn-sm" onClick={() => void checkSelectedOverview()} disabled={!selectedApplicationId}>Filter by selected app ({environment})</button>}
      >
        {events.length === 0 ? (
          <p className="field-hint">No high-severity security events were recorded. Nothing is synthesized.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Time</th><th>Severity</th><th>Type</th><th>Scope</th><th>Message</th></tr></thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>{formatDateTime(event.timestamp)}</td>
                    <td><Badge tone={event.severity === "critical" || event.severity === "high" ? "danger" : "warning"}>{event.severity}</Badge></td>
                    <td className="mono">{event.type}</td>
                    <td>{event.applicationId ? `${event.applicationId} / ${event.environment ?? "—"}` : "global"}</td>
                    <td className="cell-wrap">{event.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="row">
          <Link href="/security-center" className="btn btn-sm">Open Security Center</Link>
          <Link href="/admin-sessions" className="btn btn-sm">Administrative sessions</Link>
          <Link href="/onboarding" className="btn btn-sm">Setup checklist</Link>
        </div>
      </SectionCard>

      {selectedApplicationId ? (
        <p className="field-hint">Selected application: {selectedApplicationId}. <Link href={appUrl(selectedApplicationId, "overview", environment)}>Open overview API response</Link> (JSON, requires a signed-in session).</p>
      ) : null}
    </div>
  );
}

export default function SystemHealthPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="System Health" description="Storage connectivity, schema migrations, signing keys and maintenance operations." />
        <HealthContent />
      </div>
    </AppShell>
  );
}
