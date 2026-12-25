"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef } from "@/components/ResourceManager";
import { Badge, EmptyState, ErrorNotice } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf } from "@/lib/client/console";

const OPERATION_TYPES = [
  { value: "code.activate", label: "code.activate — activate a code (worker)" },
  { value: "code.expire", label: "code.expire — expire a code (worker)" },
  { value: "policy.activate", label: "policy.activate — activate a policy patch (worker)" },
  { value: "maintenance.window", label: "maintenance.window — start or end a maintenance window (worker)" },
  { value: "feature.activate", label: "feature.activate — enable or disable a feature flag (worker)" },
  { value: "configuration.publish", label: "configuration.publish — publish the configuration draft (worker)" },
  { value: "rollout.change", label: "rollout.change — record a scheduled percentage change (worker)" },
  { value: "announcement.activate", label: "announcement.activate — activate an announcement (worker)" },
  { value: "capability.grant.expire", label: "capability.grant.expire — revoke a capability grant (worker)" },
];

const FIELDS: FieldDef[] = [
  { name: "name", label: "Schedule name", type: "text", required: true, placeholder: "End launch maintenance" },
  { name: "operationType", label: "Operation type", type: "select", required: true, options: OPERATION_TYPES, defaultValue: "code.expire" },
  { name: "targetId", label: "Target ID", type: "text", placeholder: "Code, flag, announcement, rollout, policy, grant, maintenance policy or config target ID" },
  { name: "runAt", label: "Run at", type: "datetime", required: true, hint: "Time-based effective state (code activation and expiry windows, announcements, maintenance windows, flag activation and expiry, staged config publication) is evaluated from timestamps even without a worker. Operations that must change stored records need the scheduler to run." },
  { name: "payload", label: "Payload (JSON object)", type: "json", placeholder: '{ "percentage": 25 }', rows: 3, hint: "Operation-specific payload. For maintenance.window use mode start or end; for policy.activate use the policy patch; for rollout.change use percentage; for feature.activate use enabled true or false." },
  { name: "requiresWorker", label: "Requires the scheduler worker", type: "checkbox", hint: "Leave unchecked for time-based effective state. Required for operations that mutate stored records." },
  { name: "status", label: "Status (edit)", type: "select", options: [{ value: "pending", label: "pending (scheduled)" }, { value: "cancelled", label: "cancelled" }], defaultValue: "pending" },
];

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Schedule", render: (item) => <div><strong>{String(item.name)}</strong><div className="cell-muted mono">{String(item.id)}</div></div> },
  { key: "operationType", label: "Operation", render: (item) => <span className="mono">{String(item.operationType)}</span> },
  { key: "targetId", label: "Target", render: (item) => item.targetId ? <span className="mono cell-wrap">{String(item.targetId)}</span> : "—" },
  { key: "runAt", label: "Run at", render: (item) => formatDateTime(item.runAt) },
  { key: "requiresWorker", label: "Worker", render: (item) => item.requiresWorker ? <Badge tone="warning">required</Badge> : <Badge tone="neutral">timestamp-based</Badge> },
  { key: "status", label: "Status", render: (item) => <Badge tone={item.status === "executed" ? "success" : item.status === "failed" ? "danger" : item.status === "cancelled" ? "neutral" : "accent"}>{String(item.status)}</Badge> },
  { key: "result", label: "Result", render: (item) => <div className="cell-wrap">{item.result ? String(item.result) : "—"}{item.executedAt ? <div className="cell-muted">{formatDateTime(item.executedAt)}</div> : null}</div> },
];

interface RunResult {
  checkedAt: string;
  processed: { id: string; operationType: string; status: string; result: string }[];
}

function ScheduledContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const runDue = async () => {
    if (!writable || !selectedApplicationId) return;
    setBusy(true);
    setError(null);
    try {
      const data = await request<RunResult>(appUrl(selectedApplicationId, "schedules/run", environment), { method: "POST", body: {} });
      setResult(data);
      notify(data.processed.length === 0 ? "No due worker operations." : `Processed ${data.processed.length} due operation(s).`, "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Could not run due schedules."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        <strong>Time-based state vs. worker operations:</strong> Code activation and expiration, announcement windows, maintenance windows, feature flag activation and expiration, staged configuration publication and scheduled rollout changes are computed from authoritative server timestamps during evaluation. They remain correct even when the console is offline. Operations that mutate stored records (activating a code timestamp, patching a policy, enabling a maintenance record, enabling a flag record, publishing a draft, recording a rollout change, revoking a grant) require the scheduler worker to run. The local console cannot guarantee background execution while the computer or server is shut down; use the button below, or call <code className="mono">POST /api/v1/admin/system/scheduler/run</code> from a deployed environment (for example a Vercel Cron Job) later. No cron service is configured automatically.
      </div>
      {error ? <ErrorNotice message={error} /> : null}

      <ResourceManager
        key={`${selectedApplicationId}:${environment}`}
        title={`Scheduled operations (${environment})`}
        description="Schedules for code activation/expiration, policy activation, maintenance windows, feature flag activation, configuration publication, rollout changes, announcement activation and temporary capability grant expiration."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "schedules", environment) : ""}
        listKey="schedules"
        fields={FIELDS}
        createFields={["name", "operationType", "targetId", "runAt", "payload", "requiresWorker"]}
        editFields={["name", "operationType", "targetId", "runAt", "payload", "requiresWorker", "status"]}
        columns={COLUMNS}
        createLabel="New schedule"
        emptyTitle="No scheduled operations"
        emptyDescription="Create a schedule with a run time, operation type and optional payload."
        refreshKey={refreshKey}
        onChanged={() => setRefreshKey((key) => key + 1)}
      />

      <SectionCard title="Scheduler worker" description="Run due operations that require active processing. Due operations that only affect timestamp-based effective state need no worker and are not listed here.">
        {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void runDue()} disabled={busy || !writable || !selectedApplicationId}>{busy ? "Running…" : "Run due schedules now"}</button>
        </div>
        {result ? (
          result.processed.length === 0 ? (
            <div className="banner banner-info">Checked at {formatDateTime(result.checkedAt)}. No due operations required the worker.</div>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Schedule ID</th><th>Operation</th><th>Status</th><th>Result</th></tr></thead>
                <tbody>
                  {result.processed.map((entry) => (
                    <tr key={entry.id}>
                      <td className="mono">{entry.id}</td>
                      <td className="mono">{entry.operationType}</td>
                      <td><Badge tone={entry.status === "executed" ? "success" : "danger"}>{entry.status}</Badge></td>
                      <td className="cell-wrap">{entry.result}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <EmptyState title="No worker run in this session" description="Run due schedules to process operations whose run time has passed." />
        )}
      </SectionCard>
    </div>
  );
}

export default function ScheduledOperationsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Scheduled Operations" description="Time-dependent policies with timestamp-based evaluation and an explicit worker interface." />
        <ScheduledContent />
      </div>
    </AppShell>
  );
}
