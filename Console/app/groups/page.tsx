"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef } from "@/components/ResourceManager";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, fromLocalInput, messageOf } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "name", label: "Group name", type: "text", required: true, placeholder: "Beta testers" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "organizationId", label: "Organization ID (optional)", type: "text" },
  { name: "environments", label: "Environments", type: "multiselect", options: [{ value: "development", label: "development" }, { value: "beta", label: "beta" }, { value: "production", label: "production" }], hint: "Empty selection applies to all environments." },
  { name: "capabilities", label: "Assigned capabilities", type: "tags", hint: "Capability identifiers granted to members of this group." },
  { name: "profileIds", label: "Assigned provisioning profiles", type: "tags" },
  { name: "releaseChannelId", label: "Release channel ID", type: "text" },
  { name: "featureFlagTargets", label: "Feature flag targeting", type: "tags", hint: "Feature flag keys or IDs targeted to this group." },
  { name: "configurationTargets", label: "Remote configuration targeting", type: "tags", hint: "Configuration keys targeted to this group." },
  { name: "restrictions.deniedCapabilities", label: "Denied capabilities", type: "tags", hint: "Explicit denies for group members. Denies always win." },
  { name: "restrictions.minimumAppVersion", label: "Minimum app version restriction", type: "text" },
  { name: "archived", label: "Archived", type: "checkbox" },
];

interface GroupRow {
  id: string;
  name: string;
  environments: string[];
  archived: boolean;
}

interface MembershipRow {
  id: string;
  groupId: string;
  memberId: string;
  memberType: string;
  environment: string;
  status: string;
  expiresAt: string | null;
  addedAt: string;
  addedBy: string;
  removedAt: string | null;
}

interface ActivityRow {
  id?: string;
  timestamp: string;
  actor: string;
  action: string;
  environment?: string | null;
}

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Group", render: (item) => <div><strong>{String(item.name)}</strong>{item.organizationId ? <div className="cell-muted">org: {String(item.organizationId)}</div> : null}</div> },
  { key: "environments", label: "Environments", render: (item) => Array.isArray(item.environments) ? item.environments.join(", ") : "—" },
  { key: "capabilities", label: "Capabilities", render: (item) => Array.isArray(item.capabilities) && item.capabilities.length > 0 ? item.capabilities.map((cap) => <Badge key={String(cap)} tone="accent">{String(cap)}</Badge>) : "—" },
  { key: "profileIds", label: "Profiles", render: (item) => Array.isArray(item.profileIds) && item.profileIds.length > 0 ? item.profileIds.join(", ") : "—" },
  { key: "featureFlagTargets", label: "Targeting", render: (item) => {
    const flags = Array.isArray(item.featureFlagTargets) ? item.featureFlagTargets.length : 0;
    const config = Array.isArray(item.configurationTargets) ? item.configurationTargets.length : 0;
    return `flags ${flags} · config ${config}`;
  } },
  { key: "archived", label: "State", render: (item) => <Badge tone={item.archived ? "danger" : "success"}>{item.archived ? "archived" : "active"}</Badge> },
];

function GroupsContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [groupId, setGroupId] = useState("");
  const [members, setMembers] = useState<MembershipRow[]>([]);
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [addForm, setAddForm] = useState<{ memberId: string; memberType: string; environment: string; expiresAt: string }>({ memberId: "", memberType: "installation", environment, expiresAt: "" });
  const [bulkText, setBulkText] = useState("");
  const [bulkAction, setBulkAction] = useState<"add" | "remove">("add");
  const [bulkResult, setBulkResult] = useState<{ succeeded: string[]; failed: { memberId: string; reason: string }[] } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<MembershipRow | null>(null);
  const [busy, setBusy] = useState(false);

  const loadGroups = useCallback(async () => {
    if (!selectedApplicationId) return;
    try {
      const data = await request<{ groups: GroupRow[] }>(appUrl(selectedApplicationId, "groups"));
      const list = data.groups ?? [];
      setGroups(list);
      setGroupId((current) => (current && list.some((group) => group.id === current) ? current : list[0]?.id ?? ""));
      if (list.length === 0) {
        setMembers([]);
        setActivity([]);
      }
    } catch (err) {
      setError(messageOf(err, "Could not load access groups."));
    }
  }, [request, selectedApplicationId]);

  const loadGroupDetail = useCallback(async () => {
    if (!selectedApplicationId || !groupId) return;
    setLoading(true);
    setError(null);
    try {
      const [memberData, activityData] = await Promise.all([
        request<{ memberships: MembershipRow[] }>(appUrl(selectedApplicationId, `groups/${groupId}/members`)),
        request<{ items: ActivityRow[] }>(appUrl(selectedApplicationId, `groups/${groupId}/activity`)),
      ]);
      setMembers(memberData.memberships ?? []);
      setActivity(activityData.items ?? []);
    } catch (err) {
      setError(messageOf(err, "Could not load group memberships."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, groupId]);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups, refreshKey]);
  useEffect(() => {
    void loadGroupDetail();
  }, [loadGroupDetail, refreshKey]);
  useEffect(() => {
    setAddForm((current) => ({ ...current, environment }));
  }, [environment]);

  const submitAdd = async () => {
    if (!writable || !groupId) return;
    setError(null);
    if (addForm.memberId.trim().length < 3) {
      setError("Enter a member ID (at least 3 characters).");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = { memberId: addForm.memberId.trim(), memberType: addForm.memberType, environment: addForm.environment };
      const expiresAt = fromLocalInput(addForm.expiresAt);
      if (expiresAt) body.expiresAt = expiresAt;
      await request(appUrl(selectedApplicationId, `groups/${groupId}/members`), { method: "POST", body });
      notify("Group member added.", "success");
      setAddForm({ ...addForm, memberId: "", expiresAt: "" });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Could not add the group member."));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget || !selectedApplicationId) return;
    setBusy(true);
    try {
      await request(appUrl(selectedApplicationId, `groups/${removeTarget.groupId}/members/remove`), {
        method: "POST",
        body: { memberId: removeTarget.memberId, memberType: removeTarget.memberType, environment: removeTarget.environment },
      });
      notify("Group member removed.", "success");
      setRemoveTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not remove the group member."), "error");
    } finally {
      setBusy(false);
    }
  };

  const submitBulk = async () => {
    if (!writable || !groupId) return;
    setError(null);
    const ids = bulkText.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
    if (ids.length === 0) {
      setError("Enter one or more member IDs separated by spaces, commas or new lines.");
      return;
    }
    setBusy(true);
    setBulkResult(null);
    try {
      const result = await request<{ succeeded: string[]; failed: { memberId: string; reason: string }[] }>(appUrl(selectedApplicationId, `groups/${groupId}/members/bulk`), {
        method: "POST",
        body: { action: bulkAction, members: ids, environment: addForm.environment, memberType: addForm.memberType },
      });
      setBulkResult(result);
      notify(`Bulk ${bulkAction}: ${result.succeeded.length} succeeded, ${result.failed.length} failed.`, "success");
      setBulkText("");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Bulk operation failed."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        Group membership is always authoritative on the server. Client-supplied group membership is never trusted; the SDK receives group, capability and profile data only from verified signed snapshots. Memberships support temporary expiration and are isolated by environment.
      </div>
      <ResourceManager
        key={selectedApplicationId}
        title="Access groups"
        description="Application-specific and optionally organization-scoped groups with capability, profile, channel and targeting assignments."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "groups") : ""}
        listKey="groups"
        fields={FIELDS}
        createFields={["name", "description", "organizationId", "environments", "capabilities", "profileIds", "releaseChannelId", "featureFlagTargets", "configurationTargets", "restrictions.deniedCapabilities", "restrictions.minimumAppVersion"]}
        editFields={FIELDS.map((field) => field.name)}
        columns={COLUMNS}
        createLabel="New group"
        emptyTitle="No access groups"
        emptyDescription="Create a group, then add installations or identities as members."
        toPayload={(values) => {
          const payload = { ...values };
          if (Array.isArray(payload.environments) && payload.environments.length === 0) delete payload.environments;
          return payload;
        }}
        onChanged={() => setRefreshKey((key) => key + 1)}
      />

      <SectionCard
        title="Memberships, bulk operations and activity"
        description="Add or remove installations and authorized identities. Removal marks membership as removed and takes effect at the next verification."
        actions={
          <>
            <button type="button" className="btn btn-sm" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>Refresh</button>
          </>
        }
      >
        {error ? <ErrorNotice message={error} onRetry={() => setRefreshKey((key) => key + 1)} /> : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="members-group">Group</label>
            <select id="members-group" value={groupId} onChange={(event) => setGroupId(event.target.value)} disabled={busy || groups.length === 0}>
              {groups.length === 0 ? <option value="">No groups</option> : null}
              {groups.map((group) => <option key={group.id} value={group.id}>{group.name} ({group.id})</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="member-id">Member ID</label>
            <input id="member-id" type="text" value={addForm.memberId} onChange={(event) => setAddForm({ ...addForm, memberId: event.target.value })} placeholder="Installation ID or identity" disabled={busy || !writable} />
          </div>
          <div className="field">
            <label htmlFor="member-type">Member type</label>
            <select id="member-type" value={addForm.memberType} onChange={(event) => setAddForm({ ...addForm, memberType: event.target.value })} disabled={busy || !writable}>
              <option value="installation">Installation</option>
              <option value="identity">Authorized identity</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="member-env">Environment</label>
            <select id="member-env" value={addForm.environment} onChange={(event) => setAddForm({ ...addForm, environment: event.target.value })} disabled={busy || !writable}>
              <option value="development">development</option>
              <option value="beta">beta</option>
              <option value="production">production</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="member-expires">Membership expiration (optional)</label>
            <input id="member-expires" type="datetime-local" value={addForm.expiresAt} onChange={(event) => setAddForm({ ...addForm, expiresAt: event.target.value })} disabled={busy || !writable} />
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void submitAdd()} disabled={busy || !writable || !groupId}>
            {busy ? "Saving…" : "Add member"}
          </button>
        </div>

        {loading && members.length === 0 ? (
          <LoadingState label="Loading group memberships…" />
        ) : members.length === 0 ? (
          <EmptyState title="No memberships for this group" description="Add a member above, or use the bulk operation." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Type</th>
                  <th>Environment</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th>Added</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.id}>
                    <td className="mono cell-wrap">{member.memberId}</td>
                    <td>{member.memberType}</td>
                    <td>{member.environment}</td>
                    <td><Badge tone={member.status === "active" ? "success" : "neutral"}>{member.status}</Badge></td>
                    <td>{formatDateTime(member.expiresAt)}</td>
                    <td>{member.addedBy} · {formatDateTime(member.addedAt)}</td>
                    <td>
                      {member.status === "active" ? (
                        <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setRemoveTarget(member)} disabled={busy || !writable}>Remove</button>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="stack" style={{ gap: 8 }}>
          <h3 className="card-title">Bulk operation</h3>
          <div className="form-grid">
            <div className="field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor="bulk-members">Member IDs (one per line or comma separated, max 500)</label>
              <textarea id="bulk-members" rows={3} value={bulkText} onChange={(event) => setBulkText(event.target.value)} disabled={busy || !writable || !groupId} placeholder={"ap_inst_aaa\nap_inst_bbb"} />
            </div>
            <div className="field">
              <label htmlFor="bulk-action">Action</label>
              <select id="bulk-action" value={bulkAction} onChange={(event) => setBulkAction(event.target.value as "add" | "remove")} disabled={busy || !writable}>
                <option value="add">Add members</option>
                <option value="remove">Remove members</option>
              </select>
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn" onClick={() => void submitBulk()} disabled={busy || !writable || !groupId}>
              {busy ? "Working…" : "Run bulk operation"}
            </button>
          </div>
          {bulkResult ? (
            <div className="banner banner-info">
              Succeeded: {bulkResult.succeeded.length}{bulkResult.failed.length > 0 ? ` · Failed: ${bulkResult.failed.map((item) => `${item.memberId} (${item.reason})`).join("; ")}` : ""}
            </div>
          ) : null}
        </div>

        <div className="stack" style={{ gap: 8 }}>
          <h3 className="card-title">Group activity history</h3>
          {activity.length === 0 ? (
            <p className="field-hint">No group activity recorded yet for this group.</p>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Action</th>
                    <th>Actor</th>
                    <th>Environment</th>
                  </tr>
                </thead>
                <tbody>
                  {activity.map((entry, index) => (
                    <tr key={entry.id ?? index}>
                      <td>{formatDateTime(entry.timestamp)}</td>
                      <td className="mono">{entry.action}</td>
                      <td>{entry.actor}</td>
                      <td>{entry.environment ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </SectionCard>

      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove group member"
        description={removeTarget ? `Remove ${removeTarget.memberId} from this group in ${removeTarget.environment}?` : ""}
        confirmLabel="Remove"
        destructive
        busy={busy}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}

export default function GroupsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Access Groups" description="Server-authoritative groups with capability, profile, channel and targeting assignments." />
        <GroupsContent />
      </div>
    </AppShell>
  );
}
