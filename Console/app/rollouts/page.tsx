"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef, type RowActionDef } from "@/components/ResourceManager";
import { Badge, ErrorNotice } from "@/components/ui";
import { appUrl, formatDateTime } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "name", label: "Rollout name", type: "text", required: true, placeholder: "New search engine rollout" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "targetType", label: "Target type", type: "select", options: [{ value: "feature", label: "Feature flag" }, { value: "configuration", label: "Remote configuration" }, { value: "release", label: "Release" }], defaultValue: "feature" },
  { name: "targetKey", label: "Target key", type: "text", placeholder: "new.search.engine" },
  { name: "percentage", label: "Percentage (0-100)", type: "number", defaultValue: 0, hint: "Deterministic bucketing uses SHA-256 over seed and installation ID; installations are not reassigned on each launch. Raising the percentage keeps existing assignments." },
  { name: "seed", label: "Rollout seed", type: "text", placeholder: "leave empty to generate", hint: "Optional stable seed. The seed cannot be changed later; create a new rollout to re-bucket installations." },
  { name: "allowlistInstallations", label: "Installation allowlist", type: "tags" },
  { name: "groupIds", label: "Group targeting", type: "tags" },
  { name: "capabilityIds", label: "Capability targeting", type: "tags" },
  { name: "platforms", label: "Platform targeting", type: "tags", placeholder: "ios, macos" },
  { name: "minimumAppVersion", label: "Minimum app version", type: "text" },
  { name: "maximumAppVersion", label: "Maximum app version", type: "text" },
  { name: "startAt", label: "Scheduled start (optional)", type: "datetime", nullable: true },
  { name: "endAt", label: "Scheduled end (optional)", type: "datetime", nullable: true },
  { name: "scheduledChanges", label: "Scheduled percentage changes (JSON array)", type: "json", placeholder: '[{ "at": "2026-12-31T00:00:00.000Z", "percentage": 50 }]', rows: 3, hint: "Time-based changes are applied from the timestamp during evaluation; no background worker is required." },
  { name: "preserveAssignments", label: "Preserve existing assignments when percentage changes", type: "checkbox", defaultValue: true },
];

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Rollout", render: (item) => <div><strong>{String(item.name)}</strong>{item.description ? <div className="cell-muted">{String(item.description)}</div> : null}</div> },
  { key: "target", label: "Target", render: (item) => <span className="mono">{String(item.targetType)} → {String(item.targetKey || "—")}</span> },
  { key: "status", label: "Status", render: (item) => <Badge tone={item.status === "active" ? "success" : item.status === "suspended" ? "warning" : item.status === "cancelled" ? "danger" : "neutral"}>{String(item.status)}</Badge> },
  { key: "percentage", label: "Configured %", render: (item) => `${String(item.percentage)}%` },
  { key: "seed", label: "Seed", render: (item) => <span className="mono">{String(item.seed)}</span> },
  { key: "schedule", label: "Window", render: (item) => <div className="cell-muted">start {formatDateTime(item.startAt)}<br />end {formatDateTime(item.endAt)}<br />{Array.isArray(item.scheduledChanges) && item.scheduledChanges.length > 0 ? `${item.scheduledChanges.length} scheduled change(s)` : "no scheduled changes"}</div> },
  { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
];

interface Adoption {
  rolloutName: string;
  observedInstallations: number;
  note: string;
}

function RolloutContent() {
  const { selectedApplicationId, environment, request } = useConsole();
  const [adoption, setAdoption] = useState<Adoption | null>(null);
  const [adoptionError, setAdoptionError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const action = (name: string) => async (item: Record<string, unknown>) => {
    await request(appUrl(selectedApplicationId, `rollouts/${String(item.id)}/action`, environment), { method: "POST", body: { action: name } });
    setRefreshKey((key) => key + 1);
  };

  const rowActions: RowActionDef[] = [
    { label: "Suspend", show: (item) => item.status === "active", run: action("suspend") },
    { label: "Resume", show: (item) => item.status === "suspended", run: action("resume") },
    { label: "Complete", confirm: "Mark this rollout complete? The configured percentage becomes 100% and the rollout stops changing.", show: (item) => item.status === "active" || item.status === "suspended", run: action("complete") },
    { label: "Cancel", tone: "danger", confirm: "Cancel this rollout? Installations no longer receive the rollouted value and the rollout cannot be resumed. Create a new rollout to roll out again.", show: (item) => item.status === "active" || item.status === "suspended", run: action("cancel") },
    {
      label: "Observed adoption",
      run: async (item) => {
        setAdoptionError(null);
        try {
          const data = await request<{ observedInstallations: number; note: string }>(appUrl(selectedApplicationId, `rollouts/${String(item.id)}/adoption`, environment));
          setAdoption({ rolloutName: `${String(item.name)} (${String(item.percentage)}% configured)`, observedInstallations: data.observedInstallations, note: data.note });
        } catch (err) {
          setAdoption(null);
          setAdoptionError(err instanceof Error ? err.message : "Could not load observed adoption.");
        }
      },
    },
  ];

  return (
    <div className="stack">
      <div className="banner banner-info">
        Rollouts target installations deterministically using a stable application-scoped installation identifier and a rollout-specific seed. Changing the percentage preserves existing assignments where the configuration permits (raising the percentage keeps every installation already in the bucket range). Rollouts never grant security capabilities that an installation is not otherwise authorized to hold.
      </div>
      <ResourceManager
        key={`${selectedApplicationId}:${environment}`}
        title={`Rollouts (${environment})`}
        description="Percentage, allowlist, group, capability, platform and version targeted rollouts with scheduled changes, suspension, cancellation and completion."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "rollouts", environment) : ""}
        listKey="rollouts"
        fields={FIELDS}
        createFields={FIELDS.filter((field) => field.name !== "preserveAssignments" || true).map((field) => field.name)}
        editFields={["name", "description", "targetKey", "percentage", "allowlistInstallations", "groupIds", "capabilityIds", "platforms", "minimumAppVersion", "maximumAppVersion", "startAt", "endAt", "scheduledChanges"]}
        columns={COLUMNS}
        rowActions={rowActions}
        createLabel="New rollout"
        emptyTitle="No rollouts"
        emptyDescription="Create a rollout to target a feature flag, configuration key or release by percentage or audience."
        refreshKey={refreshKey}
        onChanged={() => setAdoption(null)}
      />

      <SectionCard title="Configured percentage vs observed adoption" description="Observed adoption counts installations whose snapshot evaluation assigned them to a rollout server-side. It is not verified usage analytics or assignment estimates for installations that never contact the server.">
        {adoptionError ? <ErrorNotice message={adoptionError} /> : null}
        {adoption ? (
          <div className="stack">
            <dl className="kv">
              <dt>Rollout</dt><dd>{adoption.rolloutName}</dd>
              <dt>Observed installations</dt><dd><strong>{adoption.observedInstallations}</strong> (recorded from real snapshot evaluations only)</dd>
              <dt>Note</dt><dd>{adoption.note}</dd>
            </dl>
          </div>
        ) : (
          <p className="field-hint">Use the <strong>Observed adoption</strong> action on a rollout row to view real, server-recorded observations. Estimated assignment counts are never presented as usage statistics.</p>
        )}
      </SectionCard>
    </div>
  );
}

export default function RolloutsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Rollouts" description="Deterministic gradual rollouts for feature flags and configuration." />
        <RolloutContent />
      </div>
    </AppShell>
  );
}
