"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useConsole } from "@/components/Providers";
import { EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { buildQuery } from "@/lib/client/api";
import type { AuditView, Paged } from "@/types/contracts";

function ActivityContent() {
  const { selectedApplicationId, environment, request } = useConsole();
  const [items, setItems] = useState<AuditView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<"current" | "all">("current");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = buildQuery({
        applicationId: scope === "current" && selectedApplicationId ? selectedApplicationId : null,
        environment: scope === "current" ? environment : null,
        limit: 100,
      });
      const page = await request<Paged<AuditView>>(`/api/v1/admin/activity${query}`);
      setItems(page.items);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load activity.");
    } finally {
      setLoading(false);
    }
  }, [request, scope, selectedApplicationId, environment]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const query = buildQuery({
        applicationId: scope === "current" && selectedApplicationId ? selectedApplicationId : null,
        environment: scope === "current" ? environment : null,
        limit: 100,
        cursor: nextCursor,
      });
      const page = await request<Paged<AuditView>>(`/api/v1/admin/activity${query}`);
      setItems((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load more activity.");
    } finally {
      setLoadingMore(false);
    }
  };

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return items;
    return items.filter((item) =>
      [item.action, item.actor, item.applicationId ?? "", item.environment ?? "", item.targetType ?? "", item.targetId ?? "", JSON.stringify(item.details)]
        .join(" ")
        .toLowerCase()
        .includes(term)
    );
  }, [items, search]);

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Activity</h1>
          <p className="page-description">Audit events for provisioning, code management, device and session changes. Records come directly from the audit namespace in Vercel Blob.</p>
        </div>
        <div className="actions">
          <div className="segmented" role="group" aria-label="Activity scope">
            <button type="button" aria-pressed={scope === "current"} onClick={() => setScope("current")}>Current app & env</button>
            <button type="button" aria-pressed={scope === "all"} onClick={() => setScope("all")}>All activity</button>
          </div>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      <div className="card">
        <div className="card-header">
          <div className="row" style={{ flex: 1 }}>
            <input
              type="search"
              aria-label="Filter activity"
              placeholder="Filter by action, actor, target…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              style={{ maxWidth: 360 }}
            />
            <span className="cell-muted">{filtered.length} event(s) loaded</span>
          </div>
        </div>
        {loading ? (
          <LoadingState label="Loading activity…" />
        ) : filtered.length === 0 ? (
          <EmptyState title="No activity for this scope" description="Provisioning and administrator actions are recorded here." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Application / environment</th>
                  <th>Target</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((event) => (
                  <tr key={event.id}>
                    <td className="cell-muted" style={{ whiteSpace: "nowrap" }}>{new Date(event.timestamp).toLocaleString()}</td>
                    <td className="mono">{event.action}</td>
                    <td className="cell-wrap">{event.actor}</td>
                    <td className="cell-wrap">
                      {event.applicationId ? <div className="mono">{event.applicationId}</div> : null}
                      {event.environment ? <div className="cell-muted">{event.environment}</div> : null}
                      {!event.applicationId && !event.environment ? "—" : null}
                    </td>
                    <td className="cell-wrap">{event.targetType ? `${event.targetType}: ${event.targetId ?? "—"}` : "—"}</td>
                    <td className="cell-wrap mono">{Object.keys(event.details).length > 0 ? JSON.stringify(event.details) : "—"}</td>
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
    </div>
  );
}

export default function ActivityPage() {
  return (
    <AppShell>
      <ActivityContent />
    </AppShell>
  );
}
