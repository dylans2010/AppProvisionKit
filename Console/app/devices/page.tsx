"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { buildQuery } from "@/lib/client/api";
import type { DeviceView, Paged } from "@/types/contracts";

function DevicesContent() {
  const { selectedApplication, selectedApplicationId, environment, request, notify, applicationsLoading } = useConsole();
  const [items, setItems] = useState<DeviceView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [revoking, setRevoking] = useState<DeviceView | null>(null);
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
      return request<Paged<DeviceView>>(`/api/v1/admin/applications/${encodeURIComponent(selectedApplicationId)}/devices${query}`);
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
      setError(err instanceof Error ? err.message : "Could not load devices.");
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
      notify(err instanceof Error ? err.message : "Could not load more devices.", "error");
    } finally {
      setLoadingMore(false);
    }
  };

  const confirmRevoke = async () => {
    if (!selectedApplication || !revoking) return;
    setRevokeBusy(true);
    try {
      const response = await request<{ device: DeviceView; revokedSessions: number }>(
        `/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/devices/${encodeURIComponent(revoking.installationId)}/revoke?environment=${environment}`,
        { method: "POST", body: {} }
      );
      notify(
        `Device revoked.${response.revokedSessions > 0 ? ` ${response.revokedSessions} session(s) revoked.` : ""}`,
        "success"
      );
      setRevoking(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not revoke the device.", "error");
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
          description="Select an application to review installations and revoke authorized devices."
          action={<Link href="/applications" className="btn btn-primary">Go to Applications</Link>}
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Devices</h1>
          <p className="page-description">
            Registered installations for {selectedApplication.name} in {environment}. Revoking a device blocks future authorization and revokes all of its sessions.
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
              aria-label="Search devices"
              placeholder="Search installation, platform, OS, app version, code ID…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              style={{ maxWidth: 340 }}
            />
            <select aria-label="Filter devices by status" value={status} onChange={(event) => setStatus(event.target.value)} style={{ width: 160 }}>
              <option value="all">All statuses</option>
              <option value="authorized">Authorized</option>
              <option value="unauthorized">Unauthorized</option>
              <option value="revoked">Revoked</option>
            </select>
          </div>
        </div>

        {loading && items.length === 0 ? (
          <LoadingState label="Loading devices…" />
        ) : items.length === 0 ? (
          <EmptyState
            title={debouncedSearch || status !== "all" ? "No devices match these filters" : "No devices registered"}
            description={
              debouncedSearch || status !== "all"
                ? "Adjust the search or status filter."
                : "Devices register when the SDK calls the register-device or redeem endpoint."
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Installation</th>
                  <th>Platform</th>
                  <th>App</th>
                  <th>Status</th>
                  <th>Code</th>
                  <th>Registered</th>
                  <th>Last seen</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((device) => (
                  <tr key={device.id}>
                    <td className="mono cell-wrap">{device.installationId}</td>
                    <td>{device.platform} {device.osVersion || ""}</td>
                    <td>{device.appVersion || "—"} ({device.buildNumber || "—"})</td>
                    <td>
                      <Badge tone={device.revoked ? "danger" : device.authorized ? "success" : "neutral"}>
                        {device.revoked ? "revoked" : device.authorized ? "authorized" : "unauthorized"}
                      </Badge>
                    </td>
                    <td className="mono cell-wrap">{device.codeId ?? "—"}</td>
                    <td className="cell-muted">{new Date(device.registeredAt).toLocaleString()}</td>
                    <td className="cell-muted">{new Date(device.lastSeenAt).toLocaleString()}</td>
                    <td>
                      {device.revoked ? (
                        <span className="cell-muted">Revoked {device.revokedAt ? new Date(device.revokedAt).toLocaleDateString() : ""}</span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setRevoking(device)}>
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
        title="Revoke device"
        description={
          <>
            Installation <code className="mono">{revoking?.installationId}</code> will lose access. Its active sessions are revoked and it cannot authorize again until an administrator restores access by another means (there is no un-revoke action in the console).
          </>
        }
        confirmLabel="Revoke device and sessions"
        destructive
        busy={revokeBusy}
        onCancel={() => { if (!revokeBusy) setRevoking(null); }}
        onConfirm={() => void confirmRevoke()}
      />
    </div>
  );
}

export default function DevicesPage() {
  return (
    <AppShell>
      <DevicesContent />
    </AppShell>
  );
}
