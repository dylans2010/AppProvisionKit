"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

const EVENT_TYPES = [
  "invalid_code_attempt",
  "invalid_signature",
  "expired_authorization_attempt",
  "revoked_authorization_attempt",
  "invalid_application_scope",
  "invalid_environment_scope",
  "replay_detected",
  "device_verification_failed",
  "admin_authentication_failure",
  "unauthorized_api_request",
  "signing_key_activity",
  "storage_failure",
  "code_rotation",
  "rate_limit_exceeded",
];

const SEVERITIES = ["info", "low", "medium", "high", "critical"];

interface SecurityEvent {
  id: string;
  timestamp: string;
  type: string;
  severity: string;
  applicationId: string | null;
  environment: string | null;
  installationId: string | null;
  actor: string | null;
  message: string;
  metadata: Record<string, string | number | boolean>;
  ipHash: string | null;
}

interface Overview {
  eventCount24h: number;
  bySeverity: Record<string, number>;
  sustainedEvents: number;
  riskDisclaimer: string;
  authActivity: { timestamp: string; action: string; actor: string; details?: Record<string, string | number | boolean> }[];
  signingKeys: { activeKeyId: string; tokenFormat: string; keys: { keyId: string; role: string; fingerprint: string }[] };
}

interface Assessment {
  score: number;
  level: string;
  factors: { rule: string; count: number; weight: number; points: number }[];
  evaluatedAt: string;
  disclaimer: string;
}

function severityTone(severity: string): "success" | "danger" | "warning" | "neutral" | "accent" {
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "medium") return "warning";
  if (severity === "low") return "accent";
  return "neutral";
}

function SecurityContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [filters, setFilters] = useState({ severity: "", type: "", installationId: "", search: "" });
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [assessInstallation, setAssessInstallation] = useState("");
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [assessError, setAssessError] = useState<string | null>(null);
  const [revokeInstallation, setRevokeInstallation] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revokeResult, setRevokeResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ items: SecurityEvent[] }>(sysUrl("security/events", { severity: filters.severity || null, type: filters.type || null, installationId: filters.installationId || null, search: filters.search || null, limit: 100 }));
      setEvents(data.items ?? []);
    } catch (err) {
      setError(messageOf(err, "Could not load security events."));
      setEvents([]);
    } finally {
      setLoading(false);
    }
  }, [request, filters]);

  const loadOverview = useCallback(async () => {
    if (!selectedApplicationId) {
      setOverview(null);
      return;
    }
    setOverviewError(null);
    try {
      const data = await request<Overview>(appUrl(selectedApplicationId, "security/overview", environment));
      setOverview(data);
    } catch (err) {
      setOverviewError(messageOf(err, "Could not load the security overview."));
      setOverview(null);
    }
  }, [request, selectedApplicationId, environment]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents, refreshKey]);
  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshKey]);

  const assess = async () => {
    if (!selectedApplicationId) return;
    setAssessError(null);
    setBusy(true);
    try {
      const data = await request<Assessment>(sysUrl("security/assess", { applicationId: selectedApplicationId, environment, installationId: assessInstallation || null }));
      setAssessment(data);
    } catch (err) {
      setAssessError(messageOf(err, "Could not assess risk."));
      setAssessment(null);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!selectedApplicationId || !revokeInstallation.trim()) return;
    setBusy(true);
    try {
      const data = await request<{ device: { installationId: string }; revokedSessions: number }>(sysUrl("security/revoke-installation"), {
        method: "POST",
        body: { applicationId: selectedApplicationId, environment, installationId: revokeInstallation.trim(), confirm: true },
      });
      setRevokeResult(`Installation ${data.device.installationId} revoked in ${environment}. Revoked ${data.revokedSessions} active session(s).`);
      notify("Installation revoked.", "success");
      setConfirmRevoke(false);
      setRevokeInstallation("");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not revoke the installation."), "error");
      setConfirmRevoke(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        The Security Center shows only persisted security events recorded by the server (invalid code attempts, invalid signatures, revoked or expired authorization attempts, scope violations, replay detection, failed device verification, administrator authentication failures, unauthorized API requests, signing key activity, storage failures, code rotations and rate limits). It never generates fictional alerts. Risk assessment uses documented deterministic counting rules over a 10-minute window and does not guarantee fraud detection.
      </div>

      <div className="form-grid">
        <SectionCard title={`Overview (${environment})`} description={selectedApplicationId ? "Events recorded in the last 24 hours for the selected application and environment." : "Select an application to view its security overview."}>
          {overviewError ? <ErrorNotice message={overviewError} onRetry={() => void loadOverview()} /> : null}
          {overview ? (
            <>
              <dl className="kv">
                <dt>Events (24h)</dt><dd><strong>{overview.eventCount24h}</strong></dd>
                <dt>By severity</dt><dd><div className="row" style={{ gap: 4, flexWrap: "wrap" }}>{SEVERITIES.map((severity) => <Badge key={severity} tone={severityTone(severity)}>{severity}: {overview.bySeverity?.[severity] ?? 0}</Badge>)}</div></dd>
                <dt>High / critical events</dt><dd>{overview.sustainedEvents}</dd>
                <dt>Active signing key</dt><dd className="mono">{overview.signingKeys?.activeKeyId ?? "—"} ({overview.signingKeys?.tokenFormat ?? "—"})</dd>
              </dl>
              {overview.authActivity && overview.authActivity.length > 0 ? (
                <div className="stack" style={{ gap: 6 }}>
                  <h3 className="card-title">Recent authentication activity</h3>
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>Time</th><th>Action</th><th>Actor</th></tr></thead>
                      <tbody>
                        {overview.authActivity.slice(0, 10).map((entry, index) => (
                          <tr key={index}><td>{formatDateTime(entry.timestamp)}</td><td className="mono">{entry.action}</td><td>{entry.actor}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
              <p className="field-hint">{overview.riskDisclaimer}</p>
            </>
          ) : !overviewError ? (
            <p className="field-hint">Overview data is loaded from stored records when an application is selected.</p>
          ) : null}
        </SectionCard>

        <SectionCard title="Risk assessment (deterministic rules)" description="Counts recent persisted events by type within a 10-minute window and maps them to a bounded 0-100 score.">
          {assessError ? <ErrorNotice message={assessError} /> : null}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="sc-assess-install">Installation ID (optional)</label>
              <input id="sc-assess-install" type="text" value={assessInstallation} onChange={(event) => setAssessInstallation(event.target.value)} placeholder="Leave empty for all installations" disabled={busy} />
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void assess()} disabled={busy || !selectedApplicationId}>{busy ? "Assessing…" : "Assess risk"}</button>
          </div>
          {assessment ? (
            <div className="stack">
              <div className="row"><Badge tone={assessment.level === "high" ? "danger" : assessment.level === "medium" ? "warning" : "success"}>Risk: {assessment.level}</Badge><strong>Score {assessment.score}/100</strong><span className="cell-muted">evaluated {formatDateTime(assessment.evaluatedAt)}</span></div>
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Rule</th><th>Count</th><th>Weight</th><th>Points</th></tr></thead>
                  <tbody>
                    {assessment.factors.map((factor) => (
                      <tr key={factor.rule}><td className="mono">{factor.rule}</td><td>{factor.count}</td><td>{factor.weight}</td><td>{factor.points}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="field-hint">{assessment.disclaimer}</p>
            </div>
          ) : null}
        </SectionCard>
      </div>

      <SectionCard title="Revocation actions" description="Revoke a compromised or lost installation in the selected application and environment. This blocks future authorization and revokes all active sessions for the installation.">
        {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}
        {revokeResult ? <div className="banner banner-success" role="status">{revokeResult}</div> : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="sc-revoke-install">Installation ID</label>
            <input id="sc-revoke-install" type="text" value={revokeInstallation} onChange={(event) => setRevokeInstallation(event.target.value)} placeholder="ap_inst_…" disabled={busy || !writable} />
            <span className="field-hint">Applies to {selectedApplicationId || "no application"} in {environment}.</span>
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmRevoke(true)} disabled={busy || !writable || !selectedApplicationId || revokeInstallation.trim().length < 3}>Revoke installation…</button>
        </div>
      </SectionCard>

      <SectionCard
        title="Security event history"
        description="Real persisted events across all applications, newest first. Filter by severity, type, installation or text."
        actions={<button type="button" className="btn btn-sm" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>Refresh</button>}
      >
        <div className="form-grid">
          <div className="field">
            <label htmlFor="sc-severity">Severity</label>
            <select id="sc-severity" value={filters.severity} onChange={(event) => setFilters({ ...filters, severity: event.target.value })}>
              <option value="">All severities</option>
              {SEVERITIES.map((severity) => <option key={severity} value={severity}>{severity}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sc-type">Event type</label>
            <select id="sc-type" value={filters.type} onChange={(event) => setFilters({ ...filters, type: event.target.value })}>
              <option value="">All event types</option>
              {EVENT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sc-install">Installation ID</label>
            <input id="sc-install" type="text" value={filters.installationId} onChange={(event) => setFilters({ ...filters, installationId: event.target.value })} placeholder="Exact installation ID" />
          </div>
          <div className="field">
            <label htmlFor="sc-search">Search message or actor</label>
            <input id="sc-search" type="search" value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} placeholder="Search…" />
          </div>
        </div>
        {error ? <ErrorNotice message={error} onRetry={() => void loadEvents()} /> : null}
        {loading && events.length === 0 ? (
          <LoadingState label="Loading security events…" />
        ) : events.length === 0 ? (
          <EmptyState title="No security events" description="Events appear here when the server records real security-relevant activity. Nothing is fabricated." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Time</th><th>Severity</th><th>Type</th><th>Application / environment</th><th>Installation</th><th>Actor</th><th>Message</th><th>Metadata</th></tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>{formatDateTime(event.timestamp)}</td>
                    <td><Badge tone={severityTone(event.severity)}>{event.severity}</Badge></td>
                    <td className="mono cell-wrap">{event.type}</td>
                    <td className="cell-wrap">{event.applicationId ? `${event.applicationId} / ${event.environment ?? "—"}` : "—"}</td>
                    <td className="mono cell-wrap">{event.installationId ?? "—"}</td>
                    <td className="cell-wrap">{event.actor ?? "—"}</td>
                    <td className="cell-wrap">{event.message}</td>
                    <td className="cell-wrap mono">{Object.keys(event.metadata ?? {}).length ? JSON.stringify(event.metadata) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmDialog
        open={confirmRevoke}
        title="Revoke installation?"
        description={`This revokes ${reveal(revokeInstallation)} in ${environment} for the selected application. Future authorization is blocked and all active sessions for the installation are revoked immediately. Offline clients learn about the revocation the next time they reach the server.`}
        confirmLabel="Revoke installation"
        destructive
        busy={busy}
        onConfirm={() => void revoke()}
        onCancel={() => setConfirmRevoke(false)}
      />
    </div>
  );
}

function reveal(value: string): string {
  return value.trim() || "the installation";
}

export default function SecurityCenterPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Security Center" description="Security event history, risk assessment, signing key status and revocation actions." />
        <SecurityContent />
      </div>
    </AppShell>
  );
}
