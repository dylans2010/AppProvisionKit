"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef } from "@/components/ResourceManager";
import { Badge, ConfirmDialog, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "name", label: "Policy name", type: "text", required: true, placeholder: "Planned database maintenance" },
  { name: "reason", label: "Reason", type: "text", nullable: true },
  { name: "message", label: "Message shown to clients", type: "textarea", nullable: true },
  { name: "supportURL", label: "Support URL (http/https)", type: "text", placeholder: "https://support.example.com" },
  { name: "environments", label: "Apply to environments", type: "multiselect", options: [{ value: "development", label: "development" }, { value: "beta", label: "beta" }, { value: "production", label: "production" }], hint: "Create only. A policy saved here is written to each selected environment." },
  { name: "platforms", label: "Platforms (empty = all)", type: "tags", placeholder: "ios, macos" },
  { name: "channelKeys", label: "Release channels (empty = all)", type: "tags" },
  { name: "versions", label: "App versions (empty = all)", type: "tags" },
  { name: "startsAt", label: "Start (optional, UTC timestamp)", type: "datetime", nullable: true },
  { name: "expectedEndAt", label: "Expected end (optional)", type: "datetime", nullable: true },
  { name: "enabled", label: "Enabled", type: "checkbox", defaultValue: true },
  { name: "restrictedAccess", label: "Restricted maintenance access", type: "checkbox", hint: "Only allowlisted profiles and installations keep access while maintenance is active." },
  { name: "allowedProfileIds", label: "Allowed profile IDs", type: "tags" },
  { name: "allowedInstallationIds", label: "Allowed installation IDs", type: "tags" },
];

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Policy", render: (item) => <div><strong>{String(item.name)}</strong>{item.reason ? <div className="cell-muted">{String(item.reason)}</div> : null}</div> },
  { key: "enabled", label: "State", render: (item) => <Badge tone={item.enabled ? "warning" : "neutral"}>{item.enabled ? "enabled" : "disabled"}</Badge> },
  { key: "window", label: "Window", render: (item) => <div className="cell-muted">start {formatDateTime(item.startsAt)}<br />expected end {formatDateTime(item.expectedEndAt)}</div> },
  { key: "scope", label: "Scope", render: (item) => {
    const platforms = Array.isArray(item.platforms) && item.platforms.length ? item.platforms.join(", ") : "all platforms";
    const channels = Array.isArray(item.channelKeys) && item.channelKeys.length ? item.channelKeys.join(", ") : "all channels";
    return <span className="cell-muted">{platforms} · {channels}</span>;
  } },
  { key: "restrictedAccess", label: "Restricted", render: (item) => item.restrictedAccess ? <Badge tone="warning">restricted</Badge> : "—" },
  { key: "message", label: "Message" },
  { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
];

interface MaintenanceState {
  active: boolean;
  message: string | null;
  reason: string | null;
  supportURL: string | null;
  expectedEndAt: string | null;
  restrictedAccess: boolean;
  policyName?: string | null;
  emergency?: { suspendRedemptions: boolean; suspendAccessRequests: boolean; revokeAuthorizations: boolean; revocationCutoffAt: string | null; reason: string; updatedAt: string; updatedBy: string } | null;
}

function MaintenanceContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [refreshKey, setRefreshKey] = useState(0);
  const [state, setState] = useState<MaintenanceState | null>(null);
  const [stateLoading, setStateLoading] = useState(false);
  const [stateError, setStateError] = useState<string | null>(null);
  const [evalContext, setEvalContext] = useState({ installationId: "", platform: "", appVersion: "" });
  const [emergencyForm, setEmergencyForm] = useState({ suspendRedemptions: false, suspendAccessRequests: false, revokeAuthorizations: false, reason: "" });
  const [confirmEmergency, setConfirmEmergency] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    if (!selectedApplicationId) return;
    setStateLoading(true);
    setStateError(null);
    try {
      const data = await request<{ state: MaintenanceState }>(appUrl(selectedApplicationId, "maintenance/state", environment, {
        installationId: evalContext.installationId || null,
        platform: evalContext.platform || null,
        appVersion: evalContext.appVersion || null,
      }));
      setState(data.state);
    } catch (err) {
      setStateError(messageOf(err, "Could not evaluate maintenance state."));
    } finally {
      setStateLoading(false);
    }
  }, [request, selectedApplicationId, environment, evalContext]);

  useEffect(() => {
    void loadState();
  }, [loadState, refreshKey]);

  const applyEmergency = async () => {
    if (!writable) return;
    setActionError(null);
    setBusy(true);
    try {
      const data = await request<{ emergency: unknown; revokedSessions: number }>(appUrl(selectedApplicationId, "maintenance/emergency", environment), {
        method: "POST",
        body: { ...emergencyForm, confirm: true, reason: emergencyForm.reason.trim() },
      });
      notify(`Emergency controls updated. Revoked sessions: ${data.revokedSessions}.`, "success");
      setLastResult(`Emergency controls applied. Revoked active sessions: ${data.revokedSessions}.`);
      setConfirmEmergency(false);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setActionError(messageOf(err, "Could not apply emergency controls."));
      setConfirmEmergency(false);
    } finally {
      setBusy(false);
    }
  };

  const clearEmergency = async () => {
    if (!writable) return;
    setActionError(null);
    setBusy(true);
    try {
      await request(appUrl(selectedApplicationId, "maintenance/emergency", environment), { method: "DELETE", body: { confirm: true, reason: emergencyForm.reason.trim() } });
      notify("Emergency controls cleared. New redemptions and access requests resume subject to policy.", "success");
      setLastResult("Emergency controls cleared.");
      setConfirmClear(false);
      setEmergencyForm({ suspendRedemptions: false, suspendAccessRequests: false, revokeAuthorizations: false, reason: "" });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setActionError(messageOf(err, "Could not clear emergency controls."));
      setConfirmClear(false);
    } finally {
      setBusy(false);
    }
  };

  const emergency = state?.emergency ?? null;
  const emergencyActive = Boolean(emergency && (emergency.suspendRedemptions || emergency.suspendAccessRequests || emergency.revokeAuthorizations));

  return (
    <div className="stack">
      <div className="banner banner-warning">
        Maintenance and emergency restrictions are enforced when a client receives and verifies the applicable policy or snapshot. <strong>Offline clients cannot receive immediate remote revocation or maintenance updates.</strong> They continue with their last verified policy until they reach the server again; emergency revocation is enforced on every session verify, refresh and snapshot request from that point forward. A policy change never rewrites historical sessions, but emergency revocation immediately invalidates active sessions and authorization tokens issued before the cutoff.
      </div>
      {actionError ? <ErrorNotice message={actionError} /> : null}
      {lastResult ? <div className="banner banner-success" role="status">{lastResult}</div> : null}

      <div className="form-grid">
        <SectionCard
          title={`Live maintenance state (${environment})`}
          description="Evaluated from stored policies and timestamps on the server. No background worker is needed for active state."
          actions={<button type="button" className="btn btn-sm" onClick={() => void loadState()} disabled={stateLoading}>Refresh</button>}
        >
          <div className="form-grid">
            <div className="field"><label htmlFor="ms-installation">Installation ID (optional)</label><input id="ms-installation" type="text" value={evalContext.installationId} onChange={(event) => setEvalContext({ ...evalContext, installationId: event.target.value })} placeholder="Check restricted access allowlist" /></div>
            <div className="field"><label htmlFor="ms-platform">Platform (optional)</label><input id="ms-platform" type="text" value={evalContext.platform} onChange={(event) => setEvalContext({ ...evalContext, platform: event.target.value })} placeholder="ios" /></div>
            <div className="field"><label htmlFor="ms-version">App version (optional)</label><input id="ms-version" type="text" value={evalContext.appVersion} onChange={(event) => setEvalContext({ ...evalContext, appVersion: event.target.value })} placeholder="1.0.0" /></div>
          </div>
          {stateError ? <ErrorNotice message={stateError} onRetry={() => void loadState()} /> : null}
          {stateLoading && !state ? (
            <LoadingState label="Evaluating maintenance state…" />
          ) : state ? (
            <dl className="kv">
              <dt>Maintenance active</dt><dd><Badge tone={state.active ? "warning" : "success"}>{state.active ? "active" : "inactive"}</Badge></dd>
              <dt>Policy</dt><dd>{state.policyName ?? "—"}</dd>
              <dt>Message</dt><dd className="cell-wrap">{state.message || "—"}</dd>
              <dt>Reason</dt><dd className="cell-wrap">{state.reason || "—"}</dd>
              <dt>Support URL</dt><dd className="cell-wrap">{state.supportURL || "—"}</dd>
              <dt>Expected end</dt><dd>{formatDateTime(state.expectedEndAt)}</dd>
              <dt>Restricted access</dt><dd>{state.restrictedAccess ? "Yes — only allowlisted profiles and installations retain access" : "No"}</dd>
              <dt>Emergency controls</dt><dd>{emergencyActive ? <Badge tone="danger">active</Badge> : <Badge tone="success">none</Badge>}</dd>
            </dl>
          ) : null}
        </SectionCard>

        <SectionCard title="Emergency access controls" description="Immediate safeguards for compromised codes or abuse. Every emergency action requires explicit confirmation and is recorded in the audit log and Security Center.">
          {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}
          {emergency ? (
            <dl className="kv">
              <dt>Current state</dt><dd>{emergencyActive ? <Badge tone="danger">emergency active</Badge> : <Badge tone="neutral">clear</Badge>}</dd>
              <dt>Suspend new redemptions</dt><dd>{emergency.suspendRedemptions ? "Yes" : "No"}</dd>
              <dt>Suspend access requests</dt><dd>{emergency.suspendAccessRequests ? "Yes" : "No"}</dd>
              <dt>Revoke authorizations</dt><dd>{emergency.revokeAuthorizations ? `Yes — cutoff ${formatDateTime(emergency.revocationCutoffAt)}` : "No"}</dd>
              <dt>Reason</dt><dd className="cell-wrap">{emergency.reason || "—"}</dd>
              <dt>Updated</dt><dd>{emergency.updatedBy} · {formatDateTime(emergency.updatedAt)}</dd>
            </dl>
          ) : null}
          <div className="stack" style={{ gap: 6 }}>
            <div className="field checkbox-row">
              <input id="em-redemptions" type="checkbox" checked={emergencyForm.suspendRedemptions} onChange={(event) => setEmergencyForm({ ...emergencyForm, suspendRedemptions: event.target.checked })} disabled={busy || !writable} />
              <label htmlFor="em-redemptions">Temporarily suspend new code redemptions</label>
            </div>
            <div className="field checkbox-row">
              <input id="em-requests" type="checkbox" checked={emergencyForm.suspendAccessRequests} onChange={(event) => setEmergencyForm({ ...emergencyForm, suspendAccessRequests: event.target.checked })} disabled={busy || !writable} />
              <label htmlFor="em-requests">Temporarily suspend access requests</label>
            </div>
            <div className="field checkbox-row">
              <input id="em-revoke" type="checkbox" checked={emergencyForm.revokeAuthorizations} onChange={(event) => setEmergencyForm({ ...emergencyForm, revokeAuthorizations: event.target.checked })} disabled={busy || !writable} />
              <label htmlFor="em-revoke">Revoke all active authorizations (invalidates every active session and token)</label>
            </div>
            <div className="field">
              <label htmlFor="em-reason">Reason</label>
              <input id="em-reason" type="text" value={emergencyForm.reason} maxLength={500} onChange={(event) => setEmergencyForm({ ...emergencyForm, reason: event.target.value })} disabled={busy || !writable} placeholder="Suspected code leak" />
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-danger" onClick={() => setConfirmEmergency(true)} disabled={busy || !writable || (!emergencyForm.suspendRedemptions && !emergencyForm.suspendAccessRequests && !emergencyForm.revokeAuthorizations)}>Apply emergency controls…</button>
            <button type="button" className="btn" onClick={() => setConfirmClear(true)} disabled={busy || !writable || !emergencyActive}>Clear emergency controls…</button>
          </div>
        </SectionCard>
      </div>

      <ResourceManager
        key={`${selectedApplicationId}:${environment}`}
        title={`Maintenance policies (${environment})`}
        description="Application-wide, platform-specific, version-specific, channel-specific and restricted-access maintenance windows with optional start and expected end times."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "maintenance", environment) : ""}
        listKey="policies"
        fields={FIELDS}
        createFields={FIELDS.filter((field) => field.name !== "enabled" || true).map((field) => field.name)}
        editFields={["name", "reason", "message", "supportURL", "platforms", "channelKeys", "versions", "startsAt", "expectedEndAt", "enabled", "restrictedAccess", "allowedProfileIds", "allowedInstallationIds"]}
        columns={COLUMNS}
        createLabel="New maintenance policy"
        emptyTitle="No maintenance policies"
        emptyDescription="Create a policy and enable it during a maintenance window, or schedule activation with Scheduled Operations."
        updateMethod="PUT"
        toPayload={(values, mode) => {
          const payload = { ...values };
          if (mode === "create") {
            if (Array.isArray(payload.environments) && payload.environments.length === 0) delete payload.environments;
          } else {
            delete payload.environments;
          }
          return payload;
        }}
        onChanged={() => setRefreshKey((key) => key + 1)}
      />

      <ConfirmDialog
        open={confirmEmergency}
        title="Apply emergency access controls?"
        description={
          <div className="stack">
            <p>These controls take effect for new requests immediately on the server:</p>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {emergencyForm.suspendRedemptions ? <li>New code redemptions are suspended.</li> : null}
              {emergencyForm.suspendAccessRequests ? <li>New access requests are suspended.</li> : null}
              {emergencyForm.revokeAuthorizations ? <li><strong>All active sessions are revoked immediately and existing authorization tokens become invalid.</strong></li> : null}
            </ul>
            <p>Offline clients do not receive these changes until they contact the server and verify the updated policy. This action requires the admin role and is audited.</p>
          </div>
        }
        confirmLabel="Apply emergency controls"
        destructive
        busy={busy}
        onConfirm={() => void applyEmergency()}
        onCancel={() => setConfirmEmergency(false)}
      />
      <ConfirmDialog
        open={confirmClear}
        title="Clear emergency controls?"
        description="This turns off suspended redemptions, suspended access requests and emergency revocation flags. Sessions revoked by the emergency action stay revoked. New redemptions and access requests resume subject to the application policy."
        confirmLabel="Clear controls"
        busy={busy}
        onConfirm={() => void clearEmergency()}
        onCancel={() => setConfirmClear(false)}
      />
    </div>
  );
}

export default function MaintenancePage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Maintenance" description="Maintenance windows, restricted access and emergency authorization controls." />
        <MaintenanceContent />
      </div>
    </AppShell>
  );
}
