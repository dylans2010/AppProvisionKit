"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef, type RowActionDef } from "@/components/ResourceManager";
import { Badge, EmptyState, ErrorNotice, LoadingState, Modal } from "@/components/ui";
import { appUrl, formatDateTime, messageOf } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "key", label: "Flag key", type: "text", required: true, placeholder: "new.search.engine", hint: "Lowercase letters, digits, dots, underscores and hyphens (3-64 characters). The key cannot be changed later." },
  { name: "name", label: "Display name", type: "text" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "type", label: "Value type", type: "select", options: [{ value: "boolean", label: "Boolean" }, { value: "string", label: "String" }, { value: "integer", label: "Integer" }, { value: "number", label: "Floating-point number" }, { value: "json", label: "Structured JSON" }], defaultValue: "boolean" },
  { name: "defaultValue", label: "Default value (JSON)", type: "json", rows: 3, defaultValue: "true", hint: "Use JSON syntax: true, 42, 1.5, \"standard\", or an object/array for json flags. Used when the flag is missing, disabled, archived, inactive, expired or malformed." },
  { name: "rules", label: "Targeting rules (JSON array)", type: "json", placeholder: '[{ "description": "Beta testers", "priority": 10, "conditions": { "groupIds": ["ap_grp_…"], "platforms": ["ios"], "minimumAppVersion": "2.0.0", "percentage": 25 }, "value": true }]', rows: 5, hint: "Each rule has priority (higher wins), conditions (platforms, groupIds, capabilityIds, profileIds, channelIds, installationIds, minimumAppVersion, maximumAppVersion, minimumBuildNumber, percentage, rolloutId) and a typed value." },
  { name: "rollout", label: "Rollout targeting (JSON object)", type: "json", placeholder: '{ "percentage": 10, "platforms": ["ios"] }', rows: 3, hint: "Default-value rollout used when no rule matches. Percentage bucketing is deterministic for the installation ID." },
  { name: "enabled", label: "Enabled", type: "checkbox", defaultValue: true },
  { name: "activationAt", label: "Activation time (optional)", type: "datetime", nullable: true },
  { name: "expiresAt", label: "Expiration time (optional)", type: "datetime", nullable: true },
  { name: "archived", label: "Archived", type: "checkbox" },
];

const COLUMNS: ColumnDef[] = [
  { key: "key", label: "Key", render: (item) => <span className="mono">{String(item.key)}</span> },
  { key: "name", label: "Name" },
  { key: "type", label: "Type", render: (item) => <Badge tone="neutral">{String(item.type)}</Badge> },
  { key: "defaultValue", label: "Default", render: (item) => <span className="mono">{JSON.stringify(item.defaultValue)}</span> },
  { key: "rules", label: "Rules", render: (item) => `${Array.isArray(item.rules) ? item.rules.length : 0} rule(s)` },
  { key: "state", label: "State", render: (item) => (
    <div className="row" style={{ gap: 4 }}>
      <Badge tone={item.enabled ? "success" : "neutral"}>{item.enabled ? "enabled" : "disabled"}</Badge>
      {item.archived ? <Badge tone="danger">archived</Badge> : null}
      <span className="cell-muted">rev {String(item.revision)}</span>
    </div>
  ) },
  { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
];

interface PreviewResult {
  context: Record<string, unknown>;
  flags: { key: string; value: unknown; type: string; source: string; reason: string | null }[];
}

function FeatureFlagsContent() {
  const { selectedApplicationId, environment, request } = useConsole();
  const [historyFor, setHistoryFor] = useState<{ key: string; items: { id?: string; timestamp: string; action: string; actor: string }[] } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [previewQuery, setPreviewQuery] = useState({ installationId: "", platform: "", appVersion: "", buildNumber: "", channel: "" });
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const action = (name: string) => async (item: Record<string, unknown>) => {
    await request(appUrl(selectedApplicationId, `feature-flags/${String(item.id)}/action`, environment), { method: "POST", body: { action: name } });
  };

  const rowActions: RowActionDef[] = [
    { label: "Enable", show: (item) => !item.enabled && !item.archived, run: action("enable") },
    { label: "Disable", show: (item) => Boolean(item.enabled) && !item.archived, run: action("disable") },
    { label: "Archive", tone: "danger", confirm: "Archive this flag? Archived flags evaluate to the caller's default and cannot be unarchived through the console actions.", show: (item) => !item.archived, run: action("archive") },
    {
      label: "Duplicate",
      run: async (item) => {
        const key = `${String(item.key)}.copy.${Date.now().toString(36)}`;
        await request(appUrl(selectedApplicationId, `feature-flags/${String(item.id)}/duplicate`, environment), { method: "POST", body: { key } });
      },
    },
    {
      label: "History",
      run: async (item) => {
        setHistoryLoading(true);
        setHistoryFor({ key: String(item.key), items: [] });
        try {
          const data = await request<{ items: { id?: string; timestamp: string; action: string; actor: string }[] }>(appUrl(selectedApplicationId, `feature-flags/${String(item.id)}/history`, environment));
          setHistoryFor({ key: String(item.key), items: data.items ?? [] });
        } finally {
          setHistoryLoading(false);
        }
      },
    },
  ];

  const runPreview = async () => {
    if (!selectedApplicationId) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const data = await request<PreviewResult>(appUrl(selectedApplicationId, "feature-flags/preview", environment, {
        installationId: previewQuery.installationId || null,
        platform: previewQuery.platform || null,
        appVersion: previewQuery.appVersion || null,
        buildNumber: previewQuery.buildNumber || null,
        channel: previewQuery.channel || null,
      }));
      setPreview(data);
    } catch (err) {
      setPreviewError(messageOf(err, "Could not evaluate feature flags."));
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        Feature flags control functionality only. They never grant security capabilities and never override a denied capability or access restriction. A missing flag, malformed value, archived or disabled flag, inactive window or network failure returns the caller&apos;s explicit default. Percentage bucketing is deterministic for an installation and rollout seed.
      </div>
      <ResourceManager
        key={`${selectedApplicationId}:${environment}`}
        title={`Feature flags (${environment})`}
        description="Boolean, string, integer, number and structured JSON flags with targeting rules, rollouts and activation windows."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "feature-flags", environment) : ""}
        listKey="flags"
        fields={FIELDS}
        createFields={["key", "name", "description", "type", "defaultValue", "rules", "rollout", "enabled", "activationAt", "expiresAt"]}
        editFields={["name", "description", "defaultValue", "rules", "rollout", "enabled", "archived", "activationAt", "expiresAt"]}
        columns={COLUMNS}
        rowActions={rowActions}
        createLabel="New feature flag"
        emptyTitle="No feature flags"
        emptyDescription="Create a flag with a typed default value, then add targeting rules or a rollout."
        onChanged={() => setPreview(null)}
      />

      <SectionCard title="Preview effective values" description="Evaluate all flags for a sample context using server-side rules. No installation record is created. This does not change any authorization state.">
        <div className="form-grid">
          <div className="field"><label htmlFor="pf-installation">Installation ID</label><input id="pf-installation" type="text" value={previewQuery.installationId} onChange={(event) => setPreviewQuery({ ...previewQuery, installationId: event.target.value })} placeholder="preview-installation" /></div>
          <div className="field"><label htmlFor="pf-platform">Platform</label><input id="pf-platform" type="text" value={previewQuery.platform} onChange={(event) => setPreviewQuery({ ...previewQuery, platform: event.target.value })} placeholder="ios" /></div>
          <div className="field"><label htmlFor="pf-version">App version</label><input id="pf-version" type="text" value={previewQuery.appVersion} onChange={(event) => setPreviewQuery({ ...previewQuery, appVersion: event.target.value })} placeholder="1.0.0" /></div>
          <div className="field"><label htmlFor="pf-build">Build number</label><input id="pf-build" type="text" value={previewQuery.buildNumber} onChange={(event) => setPreviewQuery({ ...previewQuery, buildNumber: event.target.value })} placeholder="1" /></div>
          <div className="field"><label htmlFor="pf-channel">Release channel</label><input id="pf-channel" type="text" value={previewQuery.channel} onChange={(event) => setPreviewQuery({ ...previewQuery, channel: event.target.value })} placeholder="production" /></div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void runPreview()} disabled={previewLoading || !selectedApplicationId}>{previewLoading ? "Evaluating…" : "Evaluate flags"}</button>
        </div>
        {previewError ? <ErrorNotice message={previewError} /> : null}
        {previewLoading && !preview ? <LoadingState label="Evaluating feature flags…" /> : null}
        {preview ? (
          <div className="stack">
            <dl className="kv">
              <dt>Installation</dt><dd className="mono">{String(preview.context.installationId ?? "—")}</dd>
              <dt>Groups</dt><dd className="mono">{Array.isArray(preview.context.groupIds) && preview.context.groupIds.length ? preview.context.groupIds.join(", ") : "—"}</dd>
              <dt>Profiles</dt><dd className="mono">{Array.isArray(preview.context.profileIds) && preview.context.profileIds.length ? preview.context.profileIds.join(", ") : "—"}</dd>
              <dt>Active capabilities</dt><dd className="mono">{Array.isArray(preview.context.activeCapabilities) && preview.context.activeCapabilities.length ? preview.context.activeCapabilities.join(", ") : "—"}</dd>
            </dl>
            {preview.flags.length === 0 ? (
              <EmptyState title="No flags to evaluate" description="Create a feature flag first." />
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr><th>Flag</th><th>Effective value</th><th>Type</th><th>Source</th><th>Reason</th></tr>
                  </thead>
                  <tbody>
                    {preview.flags.map((flag) => (
                      <tr key={flag.key}>
                        <td className="mono">{flag.key}</td>
                        <td className="mono cell-wrap">{JSON.stringify(flag.value)}</td>
                        <td>{flag.type}</td>
                        <td><Badge tone={flag.source === "default" ? "neutral" : flag.source === "fallback" ? "warning" : "success"}>{flag.source}</Badge></td>
                        <td className="cell-wrap">{flag.reason ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </SectionCard>

      <Modal open={historyFor !== null} title={historyFor ? `Change history: ${historyFor.key}` : "Change history"} wide onClose={() => setHistoryFor(null)}>
        {historyLoading ? (
          <LoadingState label="Loading history…" />
        ) : historyFor && historyFor.items.length > 0 ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Time</th><th>Action</th><th>Actor</th></tr></thead>
              <tbody>
                {historyFor.items.map((item, index) => (
                  <tr key={item.id ?? index}><td>{formatDateTime(item.timestamp)}</td><td className="mono">{item.action}</td><td>{item.actor}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title="No recorded changes" description="Feature flag changes are recorded in the audit log." />
        )}
      </Modal>
    </div>
  );
}

export default function FeatureFlagsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Feature Flags" description="Remote typed flags with targeting, deterministic rollouts and explicit fallback behavior." />
        <FeatureFlagsContent />
      </div>
    </AppShell>
  );
}
