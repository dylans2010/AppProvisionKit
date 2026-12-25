"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef } from "@/components/ResourceManager";
import { Badge, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, formatDateTime, messageOf } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "title", label: "Title", type: "text", required: true, placeholder: "Scheduled maintenance on Sunday" },
  { name: "message", label: "Message", type: "textarea", required: true, rows: 3 },
  { name: "kind", label: "Announcement kind", type: "select", options: [{ value: "general", label: "General" }, { value: "maintenance", label: "Maintenance notice" }, { value: "release", label: "Release announcement" }, { value: "security", label: "Security notice" }, { value: "developer", label: "Developer announcement" }], defaultValue: "general" },
  { name: "priority", label: "Priority", type: "select", options: [{ value: "low", label: "Low" }, { value: "normal", label: "Normal" }, { value: "high", label: "High" }, { value: "critical", label: "Critical" }], defaultValue: "normal" },
  { name: "activationAt", label: "Activation date (optional)", type: "datetime", nullable: true },
  { name: "expiresAt", label: "Expiration date (optional)", type: "datetime", nullable: true },
  { name: "platforms", label: "Platforms (empty = all)", type: "tags" },
  { name: "groupIds", label: "Target group IDs", type: "tags" },
  { name: "channelKeys", label: "Target release channels", type: "tags" },
  { name: "dismissalPolicy", label: "Dismissal policy", type: "select", options: [{ value: "dismissible", label: "Dismissible" }, { value: "sticky", label: "Sticky (cannot be dismissed)" }], defaultValue: "dismissible" },
  { name: "dismissDurationSeconds", label: "Re-show after dismissal (seconds, optional)", type: "number" },
  { name: "action.label", label: "Action button label (optional)", type: "text", placeholder: "Read release notes" },
  { name: "action.url", label: "Action URL (http/https, optional)", type: "text", placeholder: "https://developer.example.com/releases" },
  { name: "archived", label: "Archived", type: "checkbox" },
];

const COLUMNS: ColumnDef[] = [
  { key: "title", label: "Announcement", render: (item) => <div><strong>{String(item.title)}</strong><div className="cell-muted">{String(item.message)}</div></div> },
  { key: "kind", label: "Kind / priority", render: (item) => (
    <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
      <Badge tone="neutral">{String(item.kind)}</Badge>
      <Badge tone={item.priority === "critical" || item.priority === "high" ? "danger" : item.priority === "low" ? "neutral" : "accent"}>{String(item.priority)}</Badge>
    </div>
  ) },
  { key: "window", label: "Window", render: (item) => <div className="cell-muted">from {formatDateTime(item.activationAt)}<br />until {formatDateTime(item.expiresAt)}</div> },
  { key: "targeting", label: "Targeting", render: (item) => {
    const platforms = Array.isArray(item.platforms) && item.platforms.length ? item.platforms.join(", ") : "all platforms";
    const groups = Array.isArray(item.groupIds) && item.groupIds.length ? `${item.groupIds.length} group(s)` : "all groups";
    return <span className="cell-muted">{platforms} · {groups}</span>;
  } },
  { key: "dismissalPolicy", label: "Dismissal", render: (item) => String(item.dismissalPolicy ?? "dismissible") },
  { key: "state", label: "State", render: (item) => <Badge tone={item.archived ? "danger" : "success"}>{item.archived ? "archived" : "active record"}</Badge> },
  { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
];

interface AnnouncementRow {
  id: string;
  title: string;
  message: string;
  kind: string;
  priority: string;
  activationAt: string | null;
  expiresAt: string | null;
  dismissalPolicy: string;
  action: { label: string; url: string } | null;
}

function AnnouncementsContent() {
  const { selectedApplicationId, environment, request } = useConsole();
  const [activeList, setActiveList] = useState<AnnouncementRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [platform, setPlatform] = useState("");

  const loadActive = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ announcements: AnnouncementRow[] }>(appUrl(selectedApplicationId, "announcements/active", environment, { platform: platform || null }));
      setActiveList(data.announcements ?? []);
    } catch (err) {
      setError(messageOf(err, "Could not evaluate active announcements."));
      setActiveList(null);
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, environment, platform]);

  useEffect(() => {
    void loadActive();
  }, [loadActive]);

  return (
    <div className="stack">
      <div className="banner banner-info">
        Announcements are inert data delivered to applications through signed snapshots. The SDK never displays alerts, banners or modals automatically, and action metadata (label and http/https URL) is never executed. Dismissal state is stored locally by the SDK. Only announcements whose activation window is active and whose platform, group and channel targeting match are returned.
      </div>

      <ResourceManager
        key={`${selectedApplicationId}:${environment}`}
        title={`Announcements (${environment})`}
        description="General, maintenance, release, security and developer announcements with priority, audience targeting, activation and expiration dates, dismissal policy and optional action metadata."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "announcements", environment) : ""}
        listKey="announcements"
        fields={FIELDS}
        createFields={FIELDS.filter((field) => field.name !== "archived").map((field) => field.name)}
        columns={COLUMNS}
        createLabel="New announcement"
        emptyTitle="No announcements"
        emptyDescription="Create an announcement with an activation window and optional targeting."
        onChanged={() => void loadActive()}
      />

      <SectionCard
        title="Active announcements preview"
        description="Real server evaluation of the announcements that are active now for the given platform (no group or channel context)."
        actions={<button type="button" className="btn btn-sm" onClick={() => void loadActive()} disabled={loading}>Refresh</button>}
      >
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ann-platform">Platform filter (optional)</label>
            <input id="ann-platform" type="text" value={platform} onChange={(event) => setPlatform(event.target.value)} placeholder="ios" />
          </div>
        </div>
        {error ? <ErrorNotice message={error} onRetry={() => void loadActive()} /> : null}
        {loading && activeList === null ? (
          <LoadingState label="Evaluating announcements…" />
        ) : !activeList || activeList.length === 0 ? (
          <EmptyState title="No active announcements" description="Announcements appear here when their activation window is active and targeting matches." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Title</th><th>Kind</th><th>Priority</th><th>Active until</th><th>Dismissal</th><th>Action (inert data)</th></tr></thead>
              <tbody>
                {activeList.map((item) => (
                  <tr key={item.id}>
                    <td className="cell-wrap"><strong>{item.title}</strong><div className="cell-muted">{item.message}</div></td>
                    <td>{item.kind}</td>
                    <td><Badge tone={item.priority === "critical" ? "danger" : item.priority === "high" ? "warning" : "accent"}>{item.priority}</Badge></td>
                    <td>{formatDateTime(item.expiresAt)}</td>
                    <td>{item.dismissalPolicy}</td>
                    <td className="cell-wrap">{item.action ? `${item.action.label} → ${item.action.url}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

export default function AnnouncementsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Announcements" description="Remote announcements delivered as data in signed snapshots." />
        <AnnouncementsContent />
      </div>
    </AppShell>
  );
}
