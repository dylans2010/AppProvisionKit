"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef, type RowActionDef } from "@/components/ResourceManager";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, fromLocalInput, messageOf } from "@/lib/client/console";

interface CapabilityRow {
  id: string;
  key: string;
  name: string;
  description: string;
  dependencies: string[];
  archived: boolean;
  updatedAt?: string;
}

interface GrantRow {
  id: string;
  capabilityId: string;
  source: string;
  targetId: string;
  environment: string | null;
  expiresAt: string | null;
  denied: boolean;
  reason?: string;
  createdAt: string;
  createdBy: string;
}

const FIELDS: FieldDef[] = [
  { name: "key", label: "Capability identifier", type: "text", required: true, placeholder: "experimental.features", hint: "Lowercase letters, digits, dots, underscores and hyphens. Application-defined privilege, not an Apple entitlement." },
  { name: "name", label: "Display name", type: "text", placeholder: "Experimental features" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "dependencies", label: "Dependencies", type: "tags", hint: "Capability identifiers that must already be granted to the same target." },
  { name: "archived", label: "Archived", type: "checkbox" },
];

const COLUMNS: ColumnDef[] = [
  { key: "key", label: "Identifier", render: (item) => <span className="mono">{String(item.key)}</span> },
  { key: "name", label: "Name" },
  { key: "description", label: "Description" },
  { key: "dependencies", label: "Dependencies", render: (item) => Array.isArray(item.dependencies) && item.dependencies.length > 0 ? item.dependencies.map((dep) => <Badge key={String(dep)} tone="neutral">{String(dep)}</Badge>) : "—" },
  { key: "archived", label: "State", render: (item) => <Badge tone={item.archived ? "danger" : "success"}>{item.archived ? "archived" : "active"}</Badge> },
];

function CapabilitiesContent() {
  const { selectedApplicationId, request, notify, session, environment } = useConsole();
  const writable = canWrite(session);
  const [refreshKey, setRefreshKey] = useState(0);
  const [capabilities, setCapabilities] = useState<CapabilityRow[]>([]);
  const [grants, setGrants] = useState<GrantRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ capabilityId: "", source: "direct", targetId: "", environment: "", expiresAt: "", reason: "", denied: false });
  const [busy, setBusy] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<GrantRow | null>(null);

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const [capData, grantData] = await Promise.all([
        request<{ capabilities: CapabilityRow[] }>(appUrl(selectedApplicationId, "capabilities")),
        request<{ grants: GrantRow[] }>(appUrl(selectedApplicationId, "capability-grants")),
      ]);
      setCapabilities(capData.capabilities ?? []);
      setGrants(grantData.grants ?? []);
      setForm((current) => (current.capabilityId || (capData.capabilities ?? []).length === 0 ? current : { ...current, capabilityId: capData.capabilities[0].key }));
    } catch (err) {
      setError(messageOf(err, "Could not load capability grants."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const submitGrant = async () => {
    if (!writable) return;
    setError(null);
    if (!form.capabilityId) {
      setError("Select a capability.");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        capabilityId: form.capabilityId,
        source: form.source,
        denied: form.denied,
      };
      if (form.targetId.trim()) body.targetId = form.targetId.trim();
      if (form.environment) body.environment = form.environment;
      const expiresAt = fromLocalInput(form.expiresAt);
      if (expiresAt) body.expiresAt = expiresAt;
      if (form.reason.trim()) body.reason = form.reason.trim();
      await request<{ grant: GrantRow }>(appUrl(selectedApplicationId, "capability-grants"), { method: "POST", body });
      notify("Capability grant saved.", "success");
      setForm({ ...form, targetId: "", expiresAt: "", reason: "" });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Could not create the capability grant."));
    } finally {
      setBusy(false);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setBusy(true);
    try {
      await request(appUrl(selectedApplicationId, `capability-grants/${revokeTarget.id}`), { method: "DELETE" });
      notify("Capability grant revoked.", "success");
      setRevokeTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not revoke the grant."), "error");
    } finally {
      setBusy(false);
    }
  };

  const archiveAction: RowActionDef = {
    label: "Archive",
    confirm: "Archive this capability? Archived capabilities cannot receive new grants and are hidden from new code templates. Existing grants stop contributing to evaluations.",
    show: (item) => !item.archived,
    run: async (item) => {
      await request(appUrl(selectedApplicationId, `capabilities/${String(item.id)}`), { method: "PATCH", body: { archived: true } });
      setRefreshKey((key) => key + 1);
    },
  };

  const editFields = ["name", "description", "dependencies", "archived"];

  return (
    <div className="stack">
      <ResourceManager
        key={selectedApplicationId}
        title="Capabilities"
        description="Register arbitrary application capabilities such as cloud.sync or experimental.features. Capabilities are application-defined privileges, never Apple code-signing entitlements. Explicit deny always wins over grants."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "capabilities") : ""}
        listKey="capabilities"
        fields={FIELDS}
        createFields={["key", "name", "description", "dependencies"]}
        editFields={editFields}
        columns={COLUMNS}
        rowActions={[archiveAction]}
        createLabel="Register capability"
        emptyTitle="No capabilities"
        emptyDescription="Register a capability identifier before granting it to codes, groups, profiles or access requests."
        onChanged={() => setRefreshKey((key) => key + 1)}
      />

      <SectionCard title="Grants and deny policies" description="Targets: direct (global or environment-scoped default), group, profile, code or access_request. Environment-scoped grants apply only in that environment. A deny entry for the same capability always wins.">
        {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
        {!writable ? <div className="banner banner-info">Your role is read-only. Grant management is disabled.</div> : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="grant-capability">Capability</label>
            <select id="grant-capability" value={form.capabilityId} onChange={(event) => setForm({ ...form, capabilityId: event.target.value })} disabled={busy}>
              <option value="">Select capability…</option>
              {capabilities.filter((cap) => !cap.archived).map((cap) => <option key={cap.id} value={cap.key}>{cap.key}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="grant-source">Source</label>
            <select id="grant-source" value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })} disabled={busy}>
              <option value="direct">Direct (target *)</option>
              <option value="group">Group</option>
              <option value="profile">Profile</option>
              <option value="code">Code</option>
              <option value="request">Access request</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="grant-target">Target ID</label>
            <input id="grant-target" type="text" value={form.targetId} onChange={(event) => setForm({ ...form, targetId: event.target.value })} placeholder={form.source === "direct" ? "* (optional)" : "Group, profile, code or request ID"} disabled={busy} />
          </div>
          <div className="field">
            <label htmlFor="grant-env">Environment scope</label>
            <select id="grant-env" value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value })} disabled={busy}>
              <option value="">All environments</option>
              <option value="development">development</option>
              <option value="beta">beta</option>
              <option value="production">production</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="grant-expires">Expires at (optional)</label>
            <input id="grant-expires" type="datetime-local" value={form.expiresAt} onChange={(event) => setForm({ ...form, expiresAt: event.target.value })} disabled={busy} />
          </div>
          <div className="field">
            <label htmlFor="grant-reason">Reason (optional)</label>
            <input id="grant-reason" type="text" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} maxLength={300} disabled={busy} />
          </div>
          <div className="field checkbox-row">
            <input id="grant-denied" type="checkbox" checked={form.denied} onChange={(event) => setForm({ ...form, denied: event.target.checked })} disabled={busy} />
            <label htmlFor="grant-denied">Deny policy (explicit deny overrides grants)</label>
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void submitGrant()} disabled={busy || !writable || !form.capabilityId}>
            {busy ? "Saving…" : form.denied ? "Add deny policy" : "Add grant"}
          </button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
          <span className="field-hint">Preview scope: sidebar environment is {environment}.</span>
        </div>
        {loading && grants.length === 0 ? (
          <LoadingState label="Loading capability grants…" />
        ) : grants.length === 0 ? (
          <EmptyState title="No capability grants" description="Add a grant or deny policy above." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Capability</th>
                  <th>Policy</th>
                  <th>Source</th>
                  <th>Target</th>
                  <th>Environment</th>
                  <th>Expires</th>
                  <th>Reason</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {grants.map((grant) => (
                  <tr key={grant.id}>
                    <td className="mono">{grant.capabilityId}</td>
                    <td><Badge tone={grant.denied ? "danger" : "success"}>{grant.denied ? "deny" : "grant"}</Badge></td>
                    <td>{grant.source}</td>
                    <td className="mono cell-wrap">{grant.targetId}</td>
                    <td>{grant.environment ?? "all"}</td>
                    <td>{formatDateTime(grant.expiresAt)}</td>
                    <td className="cell-wrap">{grant.reason || "—"}</td>
                    <td>{grant.createdBy} · {formatDateTime(grant.createdAt)}</td>
                    <td>
                      <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setRevokeTarget(grant)} disabled={busy || !writable}>Revoke</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke capability grant"
        description={revokeTarget ? `${revokeTarget.denied ? "Remove deny policy" : "Revoke grant"} for ${revokeTarget.capabilityId} (${revokeTarget.source} → ${revokeTarget.targetId}). Sessions and snapshots re-evaluate capabilities on their next verification.` : ""}
        confirmLabel="Revoke"
        destructive
        busy={busy}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}

export default function CapabilitiesPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Capabilities" description="Application-defined privileges with grants, temporary expiration and explicit deny precedence." />
        <CapabilitiesContent />
      </div>
    </AppShell>
  );
}
