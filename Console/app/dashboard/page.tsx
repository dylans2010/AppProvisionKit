"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { selectedApplicationQuery, useConsole } from "@/components/Providers";
import { Badge, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import type { OverviewStats } from "@/types/contracts";

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function OverviewContent() {
  const { selectedApplication, selectedApplicationId, environment, request, applicationsLoading, session } = useConsole();
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onboardingIncomplete, setOnboardingIncomplete] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const view = await request<{ completed: boolean }>("/api/v1/admin/system/setup/onboarding");
        if (!cancelled) setOnboardingIncomplete(view.completed === false);
      } catch {
        // Onboarding status is optional.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [request]);

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await request<OverviewStats>(`/api/v1/admin/overview${selectedApplicationQuery(selectedApplicationId, environment)}`);
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the overview.");
      setOverview(null);
    } finally {
      setLoading(false);
    }
  }, [selectedApplicationId, environment, request]);

  useEffect(() => {
    void load();
  }, [load]);

  if (applicationsLoading && !selectedApplication) return <LoadingState label="Loading applications…" />;

  if (!selectedApplication) {
    return (
      <div className="card">
        <EmptyState
          title="No application selected"
          description="Register an application first. The overview shows only real data from persistent Vercel Blob storage."
          action={
            <Link href="/applications" className="btn btn-primary">
              Go to Applications
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-description">
            {selectedApplication.name} · {selectedApplication.bundleIdentifier} · <span className="mono">{selectedApplication.id}</span> · {environment}
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {onboardingIncomplete ? (
        <div className="banner banner-info" role="note">
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
            <span>Your AppProvisionKit infrastructure setup is not complete yet: connect your own Vercel account, private Blob store, credentials and first application.</span>
            <Link href="/onboarding" className="btn btn-sm btn-primary">Continue setup</Link>
          </div>
        </div>
      ) : null}

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      {loading && !overview ? <LoadingState label="Loading overview…" /> : null}

      {overview ? (
        <>
          <div className="grid-stats">
            <div className="stat">
              <div className="stat-label">Applications</div>
              <div className="stat-value">{overview.registeredApplications}</div>
              <div className="stat-hint">{overview.restrictedApplications} restricted</div>
            </div>
            <div className="stat">
              <div className="stat-label">Active codes</div>
              <div className="stat-value">{overview.activeCodes}</div>
              <div className="stat-hint">{overview.revokedCodes} revoked</div>
            </div>
            <div className="stat">
              <div className="stat-label">Authorized devices</div>
              <div className="stat-value">{overview.authorizedDevices}</div>
              <div className="stat-hint">in {environment}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Active sessions</div>
              <div className="stat-value">{overview.activeSessions}</div>
              <div className="stat-hint">not revoked and not expired</div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Backend health</h2>
              <Badge tone={overview.storage.reachable && overview.storage.configured ? "success" : "danger"}>
                {overview.storage.reachable && overview.storage.configured ? "Storage reachable" : "Storage unavailable"}
              </Badge>
            </div>
            <div className="card-body">
              <dl className="kv">
                <dt>Vercel Blob</dt>
                <dd>{overview.storage.configured ? (overview.storage.reachable ? "Connected" : "Configured but unreachable") : "Not configured"}</dd>
                <dt>Check latency</dt>
                <dd>{overview.storage.latencyMs} ms</dd>
                <dt>Namespace</dt>
                <dd className="mono">{overview.storage.namespace}</dd>
                <dt>Checked at</dt>
                <dd>{formatTime(overview.storage.checkedAt)}</dd>
                <dt>Server URL</dt>
                <dd className="mono">{session?.config.serverUrl || "—"}</dd>
                {overview.storage.error ? (
                  <>
                    <dt>Error</dt>
                    <dd>{overview.storage.error}</dd>
                  </>
                ) : null}
              </dl>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Recent provisioning activity</h2>
              <Link href="/activity" className="btn btn-sm">View all</Link>
            </div>
            {overview.recentActivity.length === 0 ? (
              <EmptyState title="No activity yet" description="Provisioning events appear here as soon as codes are redeemed or administrators change records." />
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Action</th>
                      <th>Actor</th>
                      <th>Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.recentActivity.map((event) => (
                      <tr key={event.id}>
                        <td>{formatTime(event.timestamp)}</td>
                        <td><span className="mono">{event.action}</span></td>
                        <td className="cell-wrap">{event.actor}</td>
                        <td className="cell-wrap">{event.targetType ? `${event.targetType}: ${event.targetId ?? "—"}` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}

      <div className="row">
        <Link href="/codes" className="btn btn-sm">Manage access codes</Link>
        <Link href="/devices" className="btn btn-sm">Manage devices</Link>
        <Link href="/sessions" className="btn btn-sm">Manage sessions</Link>
        <Link href="/policies" className="btn btn-sm">Edit policy</Link>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <AppShell>
      <OverviewContent />
    </AppShell>
  );
}
