"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState, statusTone } from "@/components/ui";
import { buildQuery } from "@/lib/client/api";
import type { Paged, SessionView } from "@/types/contracts";

function SessionsContent() {
  const { selectedApplication, selectedApplicationId, environment, request, notify, applicationsLoading } = useConsole();
  const [items, setItems] = useState<SessionView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [revoking, setRevoking] = useState<SessionView | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (!selectedApplicationId) return null;
      const query = buildQuery({
        environment,
        search: debouncedSearch,
        status: status === "all" ? null : status,
        limit: 100,
        cursor,
      });
      return request<Paged<SessionView>>(`/api/v1/admin/applications/${encodeURIComponent(selectedApplicationId)}/sessions${query}`);
    },
    [selectedApplicationId, environment, debouncedSearch, status, request]
  );

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage(null);
      if (page) {
        setItems(page.items);
        setNextCursor(page.nextCursor);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load sessions.");
    } finally {
      setLoading(false);
    }
  }, [selectedApplicationId, fetchPage]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(nextCursor);
      if (page) {
        setItems((current) => [...current, ...page.items]);
        setNextCursor(page.nextCursor);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load more sessions.", "error");
    } finally {
      setLoadingMore(false);
    }
  };

  const confirmRevoke = async () => {
    if (!selectedApplication || !revoking) return;
    setRevokeBusy(true);
    try {
      await request(`/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/sessions/${encodeURIComponent(revoking.id)}/revoke?environment=${environment}`, {
        method: "POST",
        body: {},
      });
      notify("Session revoked.", "success");
      setRevoking(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not revoke the session.", "error");
    } finally {
      setRevokeBusy(false);
    }
  };

  if (applicationsLoading && !selectedApplication) return <LoadingState label="Loading applications…" />;

  if (!selectedApplication) {
    return (
      <div className="card">
        <EmptyState
          title="No application selected"
          description="Select an application to inspect sessions and revoke them."
          action={<Link href="/applications" className="btn btn-primary">Go to Applications</Link>}
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Sessions</h1>
          <p className="page-description">
            Issued authorization sessions for {selectedApplication.name} in {environment}. Status is computed from revocation, expiration and policy generation state.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      <div className="card">
        <div className="card-header">
          <div className="row" style={{ flex: 1 }}>
            <input
              type="search"
              aria-label="Search sessions"
              placeholder="Search session, installation, code ID, account…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              style={{ maxWidth: 340 }}
            />
            <select aria-label="Filter sessions by status" value={status} onChange={(event) => setStatus(event.target.value)} style={{ width: 160 }}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="expired">Expired</option>
              <option value="revoked">Revoked</option>
              <option value="stale">Stale</option>
            </select>
          </div>
        </div>

        {loading && items.length === 0 ? (
          <LoadingState label="Loading sessions…" />
        ) : items.length === 0 ? (
          <EmptyState
            title={debouncedSearch || status !== "all" ? "No sessions match these filters" : "No sessions issued"}
            description={
              debouncedSearch || status !== "all"
                ? "Adjust the search or status filter."
                : "Sessions appear after a client redeems an access code or authorizes under the current policy."
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Installation / account</th>
                  <th>Code</th>
                  <th>Status</th>
                  <th>Issued</th>
                  <th>Expires</th>
                  <th>Policy rev / gen</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((session) => (
                  <tr key={session.id}>
                    <td>
                      <div className="mono cell-wrap">{session.id}</div>
                      <div className="cell-muted">Authorization {session.authorizationId}</div>
                      <div className="cell-muted">{session.deviceBound ? "Device-bound" : "Not device-bound"}</div>
                    </td>
                    <td>
                      <div className="mono cell-wrap">{session.installationId}</div>
                      {session.accountId ? <div className="cell-muted">Account: {session.accountId}</div> : null}
                      <div className="cell-muted">App {session.appVersion || "—"} ({session.buildNumber || "—"})</div>
                    </td>
                    <td className="mono cell-wrap">{session.codeId ?? "—"}</td>
                    <td>
                      <Badge tone={statusTone(session.effectiveStatus)}>{session.effectiveStatus}</Badge>
                      {session.revoked && session.revocationReason ? <div className="cell-muted">{session.revocationReason}</div> : null}
                    </td>
                    <td className="cell-muted">{new Date(session.issuedAt).toLocaleString()}</td>
                    <td className="cell-muted">{new Date(session.expiresAt).toLocaleString()}</td>
                    <td>{session.policyRevision} / {session.authorizationGeneration}</td>
                    <td>
                      {session.revoked ? (
                        <span className="cell-muted">Revoked {session.revokedAt ? new Date(session.revokedAt).toLocaleDateString() : ""}</span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setRevoking(session)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {nextCursor ? (
          <div className="card-body" style={{ borderTop: "1px solid var(--border)" }}>
            <button type="button" className="btn" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={revoking !== null}
        title="Revoke session"
        description={
          <>
            Session <code className="mono">{revoking?.id}</code> will be rejected on its next verification or refresh. The client must authorize again with a valid access code.
          </>
        }
        confirmLabel="Revoke session"
        destructive
        busy={revokeBusy}
        onCancel={() => { if (!revokeBusy) setRevoking(null); }}
        onConfirm={() => void confirmRevoke()}
      />
    </div>
  );
}

export default function SessionsPage() {
  return (
    <AppShell>
      <SessionsContent />
    </AppShell>
  );
}
