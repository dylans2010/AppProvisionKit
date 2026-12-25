"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState, Modal, statusTone } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf, splitTags } from "@/lib/client/console";

interface AccessRequestConfig {
  enabled: boolean;
  collectDisplayName: boolean;
  collectEmail: boolean;
  collectReason: boolean;
  metadataFields: string[];
  requiresManualApproval: boolean;
  approvalExpirationSeconds: number;
  defaultProfileIds: string[];
  defaultGroupIds: string[];
  defaultCapabilityGrants: string[];
  defaultAuthorizationDurationSeconds: number | null;
  requireProofOfPossession: boolean;
  maxRequestsPerInstallationPerHour: number;
  maxRequestsPerIpPerHour: number;
  updatedAt?: string;
  updatedBy?: string;
}

interface AccessRequestRow {
  id: string;
  installationId: string;
  status: string;
  displayName: string | null;
  email: string | null;
  reason: string | null;
  metadata: Record<string, string>;
  appVersion: string;
  buildNumber: string;
  profileIds: string[];
  groupIds: string[];
  capabilityGrants: string[];
  authorizationDurationSeconds: number | null;
  adminNotes: string[];
  decision: { decidedBy: string | null; decidedAt: string | null; approvalExpiresAt: string | null; denialReason: string | null };
  history: { at: string; actor: string; action: string; detail?: string }[];
  createdAt: string;
  updatedAt: string;
}

function emptyConfig(): AccessRequestConfig {
  return {
    enabled: false,
    collectDisplayName: false,
    collectEmail: false,
    collectReason: false,
    metadataFields: [],
    requiresManualApproval: true,
    approvalExpirationSeconds: 86400,
    defaultProfileIds: [],
    defaultGroupIds: [],
    defaultCapabilityGrants: [],
    defaultAuthorizationDurationSeconds: null,
    requireProofOfPossession: false,
    maxRequestsPerInstallationPerHour: 5,
    maxRequestsPerIpPerHour: 20,
  };
}

function RequestContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [config, setConfig] = useState<AccessRequestConfig>(emptyConfig());
  const [configMeta, setConfigMeta] = useState<{ updatedAt?: string; updatedBy?: string }>({});
  const [metadataFieldsText, setMetadataFieldsText] = useState("");
  const [profilesText, setProfilesText] = useState("");
  const [groupsText, setGroupsText] = useState("");
  const [capabilitiesText, setCapabilitiesText] = useState("");
  const [list, setList] = useState<AccessRequestRow[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<AccessRequestRow | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [approveForm, setApproveForm] = useState({ profileIds: "", groupIds: "", capabilityGrants: "", authorizationDurationSeconds: "" });
  const [denyReason, setDenyReason] = useState("");
  const [note, setNote] = useState("");
  const [confirmAction, setConfirmAction] = useState<"approve" | "deny" | "revoke" | null>(null);

  const loadConfig = useCallback(async () => {
    if (!selectedApplicationId) return;
    try {
      const data = await request<{ config: AccessRequestConfig }>(appUrl(selectedApplicationId, "access-requests/config", environment));
      const loaded = data.config;
      setConfig(loaded);
      setConfigMeta({ updatedAt: loaded.updatedAt, updatedBy: loaded.updatedBy });
      setMetadataFieldsText((loaded.metadataFields ?? []).join(", "));
      setProfilesText((loaded.defaultProfileIds ?? []).join(", "));
      setGroupsText((loaded.defaultGroupIds ?? []).join(", "));
      setCapabilitiesText((loaded.defaultCapabilityGrants ?? []).join(", "));
    } catch (err) {
      setError(messageOf(err, "Could not load access request configuration."));
    }
  }, [request, selectedApplicationId, environment]);

  const loadList = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ items: AccessRequestRow[] }>(appUrl(selectedApplicationId, "access-requests", environment, { status: statusFilter, search: search || null, limit: 100 }));
      setList(data.items ?? []);
    } catch (err) {
      setError(messageOf(err, "Could not load access requests."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, environment, statusFilter, search]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);
  useEffect(() => {
    void loadList();
  }, [loadList, refreshKey]);

  const saveConfig = async () => {
    if (!writable) return;
    setError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        ...config,
        metadataFields: splitTags(metadataFieldsText),
        defaultProfileIds: splitTags(profilesText),
        defaultGroupIds: splitTags(groupsText),
        defaultCapabilityGrants: splitTags(capabilitiesText),
        defaultAuthorizationDurationSeconds: config.defaultAuthorizationDurationSeconds === null || Number.isNaN(Number(config.defaultAuthorizationDurationSeconds)) ? null : Number(config.defaultAuthorizationDurationSeconds),
        approvalExpirationSeconds: Number(config.approvalExpirationSeconds),
        maxRequestsPerInstallationPerHour: Number(config.maxRequestsPerInstallationPerHour),
        maxRequestsPerIpPerHour: Number(config.maxRequestsPerIpPerHour),
      };
      const data = await request<{ config: AccessRequestConfig }>(appUrl(selectedApplicationId, "access-requests/config", environment), { method: "PUT", body });
      setConfig(data.config);
      setConfigMeta({ updatedAt: data.config.updatedAt, updatedBy: data.config.updatedBy });
      notify("Access request configuration saved.", "success");
    } catch (err) {
      setError(messageOf(err, "Could not save access request configuration."));
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (row: AccessRequestRow) => {
    setDetail(row);
    setApproveForm({ profileIds: (row.profileIds ?? []).join(", "), groupIds: (row.groupIds ?? []).join(", "), capabilityGrants: (row.capabilityGrants ?? []).join(", "), authorizationDurationSeconds: row.authorizationDurationSeconds ? String(row.authorizationDurationSeconds) : "" });
    setDenyReason("");
    setNote("");
    try {
      const data = await request<{ request: AccessRequestRow }>(appUrl(selectedApplicationId, `access-requests/${row.id}`, environment));
      setDetail(data.request);
    } catch (err) {
      notify(messageOf(err, "Could not refresh the access request."), "error");
    }
  };

  const decide = async (action: "approve" | "deny" | "revoke" | "note") => {
    if (!detail) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = { action };
      if (action === "note") {
        body.note = note.trim();
        if (!body.note) throw new Error("Enter a note first.");
      } else {
        body.confirm = true;
      }
      if (action === "approve") {
        body.profileIds = splitTags(approveForm.profileIds);
        body.groupIds = splitTags(approveForm.groupIds);
        body.capabilityGrants = splitTags(approveForm.capabilityGrants);
        if (approveForm.authorizationDurationSeconds.trim()) body.authorizationDurationSeconds = Number(approveForm.authorizationDurationSeconds);
        if (note.trim()) body.note = note.trim();
      }
      if (action === "deny") {
        if (denyReason.trim()) body.reason = denyReason.trim();
        if (note.trim()) body.note = note.trim();
      }
      if (action === "revoke" && note.trim()) body.note = note.trim();
      const data = await request<{ request: AccessRequestRow }>(appUrl(selectedApplicationId, `access-requests/${detail.id}/decide`, environment), { method: "POST", body });
      setDetail(data.request);
      notify(`Access request ${action === "note" ? "note added" : action === "revoke" ? "revoked" : action === "deny" ? "denied" : "approved"}.`, "success");
      setConfirmAction(null);
      setNote("");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "The access request action failed."), "error");
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: keyof AccessRequestConfig) => (
    <div className="field checkbox-row" key={key}>
      <input id={`arc-${key}`} type="checkbox" checked={Boolean(config[key])} disabled={busy || !writable} onChange={(event) => setConfig({ ...config, [key]: event.target.checked })} />
      <label htmlFor={`arc-${key}`}>{key}</label>
    </div>
  );

  return (
    <div className="stack">
      <div className="banner banner-info">
        Unauthorized installations submit access requests through <code className="mono">POST /api/v1/access-requests</code> with a request token that is shown once and stored as a SHA-256 digest. Only fields enabled here are collected. Pending requests can only be read by the installation that created them. Approval produces a short-lived approval window; the installation claims it once to receive a session without entering a code. Approving, denying and revoking require explicit confirmation.
      </div>

      {error ? <ErrorNotice message={error} onRetry={() => { void loadConfig(); void loadList(); }} /> : null}

      <SectionCard title={`Access request configuration (${environment})`} description={configMeta.updatedAt ? `Last updated ${formatDateTime(configMeta.updatedAt)} by ${configMeta.updatedBy ?? "system"}` : "Not yet saved for this environment. Access requests are disabled by default."}>
        {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}
        <div className="form-grid">
          <div className="field checkbox-row">
            <input id="arc-enabled" type="checkbox" checked={config.enabled} disabled={busy || !writable} onChange={(event) => setConfig({ ...config, enabled: event.target.checked })} />
            <label htmlFor="arc-enabled">Enable access requests</label>
          </div>
          {toggle("collectDisplayName")}
          {toggle("collectEmail")}
          {toggle("collectReason")}
          {toggle("requiresManualApproval")}
          {toggle("requireProofOfPossession")}
          <div className="field">
            <label htmlFor="arc-approval-exp">Approval expiration (seconds)</label>
            <input id="arc-approval-exp" type="number" min={300} max={31536000} value={config.approvalExpirationSeconds} disabled={busy || !writable} onChange={(event) => setConfig({ ...config, approvalExpirationSeconds: Number(event.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="arc-duration">Default authorization duration (seconds)</label>
            <input id="arc-duration" type="number" min={60} value={config.defaultAuthorizationDurationSeconds ?? ""} placeholder="Use policy session duration" disabled={busy || !writable} onChange={(event) => setConfig({ ...config, defaultAuthorizationDurationSeconds: event.target.value === "" ? null : Number(event.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="arc-install-limit">Max requests per installation per hour</label>
            <input id="arc-install-limit" type="number" min={1} max={1000} value={config.maxRequestsPerInstallationPerHour} disabled={busy || !writable} onChange={(event) => setConfig({ ...config, maxRequestsPerInstallationPerHour: Number(event.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="arc-ip-limit">Max requests per IP per hour</label>
            <input id="arc-ip-limit" type="number" min={1} max={5000} value={config.maxRequestsPerIpPerHour} disabled={busy || !writable} onChange={(event) => setConfig({ ...config, maxRequestsPerIpPerHour: Number(event.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="arc-meta-fields">Collectable metadata fields</label>
            <input id="arc-meta-fields" type="text" value={metadataFieldsText} placeholder="organization, role" disabled={busy || !writable} onChange={(event) => setMetadataFieldsText(event.target.value)} />
            <span className="field-hint">Comma-separated field names. Requests containing other metadata fields are rejected.</span>
          </div>
          <div className="field">
            <label htmlFor="arc-default-profiles">Default profile IDs</label>
            <input id="arc-default-profiles" type="text" value={profilesText} placeholder="ap_prof_…" disabled={busy || !writable} onChange={(event) => setProfilesText(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="arc-default-groups">Default group IDs</label>
            <input id="arc-default-groups" type="text" value={groupsText} disabled={busy || !writable} onChange={(event) => setGroupsText(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="arc-default-caps">Default capability grants</label>
            <input id="arc-default-caps" type="text" value={capabilitiesText} disabled={busy || !writable} onChange={(event) => setCapabilitiesText(event.target.value)} />
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void saveConfig()} disabled={busy || !writable}>{busy ? "Saving…" : "Save configuration"}</button>
        </div>
      </SectionCard>

      <SectionCard
        title={`Access requests (${environment})`}
        description="Pending, approved, denied, expired, cancelled, revoked and completed requests. Approve to grant entitlements and an approval window; the installation claims it to obtain a session."
        actions={<button type="button" className="btn btn-sm" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>Refresh</button>}
      >
        <div className="row" style={{ flexWrap: "wrap" }}>
          <select aria-label="Filter access requests by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} style={{ width: 190 }}>
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="completed">Completed</option>
            <option value="denied">Denied</option>
            <option value="expired">Expired</option>
            <option value="cancelled">Cancelled</option>
            <option value="revoked">Revoked</option>
          </select>
          <input type="search" aria-label="Search access requests" placeholder="Search request, installation, name, email, reason" value={search} onChange={(event) => setSearch(event.target.value)} style={{ maxWidth: 360 }} />
        </div>
        {loading && list.length === 0 ? (
          <LoadingState label="Loading access requests…" />
        ) : list.length === 0 ? (
          <EmptyState title="No access requests" description={statusFilter === "all" && !search ? "Requests appear here after an installation submits one through the public API." : "No requests match these filters."} />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Installation</th>
                  <th>Status</th>
                  <th>Requester</th>
                  <th>Reason</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((row) => (
                  <tr key={row.id}>
                    <td className="mono cell-wrap">{row.id}</td>
                    <td className="mono cell-wrap">{row.installationId}</td>
                    <td><Badge tone={statusTone(row.status)}>{row.status}</Badge></td>
                    <td className="cell-wrap">{[row.displayName, row.email].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="cell-wrap">{row.reason || "—"}</td>
                    <td>{formatDateTime(row.createdAt)}</td>
                    <td><button type="button" className="btn btn-sm" onClick={() => void openDetail(row)}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <Modal open={detail !== null} title="Access request" wide onClose={() => setDetail(null)}>
        {detail ? (
          <div className="stack">
            <dl className="kv">
              <dt>Request ID</dt><dd className="mono cell-wrap">{detail.id}</dd>
              <dt>Status</dt><dd><Badge tone={statusTone(detail.status)}>{detail.status}</Badge></dd>
              <dt>Installation</dt><dd className="mono cell-wrap">{detail.installationId}</dd>
              <dt>App version</dt><dd>{detail.appVersion} ({detail.buildNumber})</dd>
              <dt>Display name</dt><dd>{detail.displayName || "—"}</dd>
              <dt>Email</dt><dd>{detail.email || "—"}</dd>
              <dt>Reason</dt><dd className="cell-wrap">{detail.reason || "—"}</dd>
              <dt>Metadata</dt><dd className="mono cell-wrap">{Object.keys(detail.metadata ?? {}).length ? JSON.stringify(detail.metadata) : "—"}</dd>
              <dt>Approval expires</dt><dd>{formatDateTime(detail.decision.approvalExpiresAt)}</dd>
              <dt>Decision</dt><dd>{detail.decision.decidedBy ? `${detail.decision.decidedBy} · ${formatDateTime(detail.decision.decidedAt)}${detail.decision.denialReason ? ` · Reason: ${detail.decision.denialReason}` : ""}` : "Not decided"}</dd>
              <dt>Admin notes</dt><dd>{detail.adminNotes.length ? detail.adminNotes.map((item, index) => <div key={index}>• {item}</div>) : "—"}</dd>
              <dt>History</dt><dd>{detail.history.map((entry, index) => <div key={index}>{formatDateTime(entry.at)} · {entry.actor} · {entry.action}{entry.detail ? ` (${entry.detail})` : ""}</div>)}</dd>
            </dl>

            {detail.status === "pending" ? (
              <div className="stack">
                <h3 className="card-title">Approval entitlements</h3>
                <div className="form-grid">
                  <div className="field"><label htmlFor="ar-profiles">Profile IDs</label><input id="ar-profiles" type="text" value={approveForm.profileIds} onChange={(event) => setApproveForm({ ...approveForm, profileIds: event.target.value })} disabled={busy || !writable} /></div>
                  <div className="field"><label htmlFor="ar-groups">Group IDs</label><input id="ar-groups" type="text" value={approveForm.groupIds} onChange={(event) => setApproveForm({ ...approveForm, groupIds: event.target.value })} disabled={busy || !writable} /></div>
                  <div className="field"><label htmlFor="ar-caps">Capability grants</label><input id="ar-caps" type="text" value={approveForm.capabilityGrants} onChange={(event) => setApproveForm({ ...approveForm, capabilityGrants: event.target.value })} disabled={busy || !writable} /></div>
                  <div className="field"><label htmlFor="ar-duration">Authorization duration (seconds)</label><input id="ar-duration" type="number" value={approveForm.authorizationDurationSeconds} placeholder="Use config default" onChange={(event) => setApproveForm({ ...approveForm, authorizationDurationSeconds: event.target.value })} disabled={busy || !writable} /></div>
                  <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="ar-note">Internal note / decision note</label><input id="ar-note" type="text" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} disabled={busy || !writable} /></div>
                  <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="ar-deny-reason">Denial reason (optional)</label><input id="ar-deny-reason" type="text" value={denyReason} maxLength={500} onChange={(event) => setDenyReason(event.target.value)} disabled={busy || !writable} /></div>
                </div>
                <div className="row">
                  <button type="button" className="btn btn-primary" onClick={() => setConfirmAction("approve")} disabled={busy || !writable}>Approve…</button>
                  <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmAction("deny")} disabled={busy || !writable}>Deny…</button>
                  <button type="button" className="btn" onClick={() => void decide("note")} disabled={busy || !writable || !note.trim()}>Add note</button>
                </div>
              </div>
            ) : null}

            {detail.status === "approved" || detail.status === "completed" ? (
              <div className="stack">
                <div className="field"><label htmlFor="ar-note-approved">Internal note</label><input id="ar-note-approved" type="text" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} disabled={busy || !writable} /></div>
                <div className="row">
                  <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmAction("revoke")} disabled={busy || !writable}>Revoke approval…</button>
                  <button type="button" className="btn" onClick={() => void decide("note")} disabled={busy || !writable || !note.trim()}>Add note</button>
                </div>
                <p className="field-hint">Revoking an approval marks the request as revoked. Sessions already claimed from it are separate session records; revoke them from Sessions if needed.</p>
              </div>
            ) : null}

            {detail.status === "denied" || detail.status === "expired" || detail.status === "cancelled" || detail.status === "revoked" ? (
              <div className="stack">
                <div className="field"><label htmlFor="ar-note-closed">Internal note</label><input id="ar-note-closed" type="text" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} disabled={busy || !writable} /></div>
                <div className="row">
                  <button type="button" className="btn" onClick={() => void decide("note")} disabled={busy || !writable || !note.trim()}>Add note</button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction === "approve" ? "Approve access request?" : confirmAction === "deny" ? "Deny access request?" : "Revoke approval?"}
        description={
          confirmAction === "approve"
            ? "The installation will be able to claim one session with the selected profiles, groups and capabilities until the approval window expires. Reusable administrator credentials are never shared with the installation."
            : confirmAction === "deny"
              ? "The installation will see that the request was denied and cannot claim it."
              : "The request will be marked revoked. Sessions already claimed from it must be revoked separately."
        }
        confirmLabel={confirmAction === "approve" ? "Approve" : confirmAction === "deny" ? "Deny" : "Revoke"}
        destructive={confirmAction !== "approve"}
        busy={busy}
        onConfirm={() => { if (confirmAction) void decide(confirmAction); }}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}

export default function AccessRequestsPage() {
  return (
    <AppShell>
      <PageHeader title="Access Requests" description="Manual approval workflow for installations without an access code." />
      <RequestContent />
    </AppShell>
  );
}
