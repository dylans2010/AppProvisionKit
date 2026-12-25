"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface AdminSessionRow {
  key: string;
  username: string;
  role: string | null;
  mfaVerified: boolean;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string | null;
  current: boolean;
}

function SessionsContent() {
  const { request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [sessions, setSessions] = useState<AdminSessionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<AdminSessionRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ sessions: AdminSessionRow[] }>(sysUrl("admin-sessions"));
      setSessions(data.sessions ?? []);
    } catch (err) {
      setError(messageOf(err, "Could not load administrative sessions."));
      setSessions([]);
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const revoke = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await request(sysUrl("admin-sessions"), { method: "DELETE", body: { key: target.key } });
      notify(`Session for ${target.username} revoked.`, "success");
      setTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not revoke the session."), "error");
      setTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        Administrator sessions are stored server-side and identified in the browser by an HttpOnly cookie. Sessions expire after 8 hours and after 2 hours without activity. Session identifiers are never listed: the table shows a SHA-256 key that can only be used to revoke that session. Password changes and MFA enrollment are under <Link href="/settings">Settings → Account security</Link>.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      <SectionCard title="Active administrative sessions" description="All unexpired sessions on this server, newest first." actions={<button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Refresh</button>}>
        {loading && sessions.length === 0 ? (
          <LoadingState label="Loading administrative sessions…" />
        ) : sessions.length === 0 ? (
          <EmptyState title="No active sessions" description="No administrator sessions are currently stored." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Administrator</th><th>Role</th><th>MFA verified</th><th>Created</th><th>Last seen</th><th>Expires</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {sessions.map((item) => (
                  <tr key={item.key}>
                    <td>{item.username} {item.current ? <Badge tone="accent">this session</Badge> : null}</td>
                    <td>{item.role ?? "—"}</td>
                    <td>{item.mfaVerified ? <Badge tone="success">yes</Badge> : <Badge tone="neutral">no</Badge>}</td>
                    <td>{formatDateTime(item.createdAt)}</td>
                    <td>{formatDateTime(item.lastSeenAt)}</td>
                    <td>{formatDateTime(item.expiresAt)}</td>
                    <td>
                      {item.current ? (
                        <span className="field-hint">Use Sign out</span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setTarget(item)} disabled={busy || !writable}>Revoke</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmDialog
        open={target !== null}
        title="Revoke administrative session?"
        description={target ? `Revoke the session for ${target.username} created ${formatDateTime(target.createdAt)}? The browser using it is signed out on its next request.` : ""}
        confirmLabel="Revoke session"
        destructive
        busy={busy}
        onConfirm={() => void revoke()}
        onCancel={() => setTarget(null)}
      />
    </div>
  );
}

export default function AdminSessionsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Administrative Sessions" description="Active administrator sessions with server-side expiration and revocation." />
        <SessionsContent />
      </div>
    </AppShell>
  );
}
