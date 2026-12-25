"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef, type RowActionDef } from "@/components/ResourceManager";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf } from "@/lib/client/console";

const EXAMPLE_PROFILES = ["Internal Development", "Public Beta", "Early Access", "Administrator", "Quality Assurance", "Temporary Access", "Production Access"];

const FIELDS: FieldDef[] = [
  { name: "name", label: "Profile name", type: "text", required: true, placeholder: "Public Beta" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "precedence", label: "Precedence", type: "number", defaultValue: 0, hint: "Higher precedence wins conflicts. Ties are broken deterministically by profile ID." },
  { name: "environments", label: "Environments", type: "multiselect", options: [{ value: "development", label: "development" }, { value: "beta", label: "beta" }, { value: "production", label: "production" }], hint: "Empty selection applies to all environments of the application." },
  { name: "accessDurationSeconds", label: "Access duration (seconds)", type: "number" },
  { name: "sessionDurationSeconds", label: "Session duration (seconds)", type: "number" },
  { name: "capabilityGrants", label: "Capability grants", type: "tags" },
  { name: "capabilityDenies", label: "Capability denies", type: "tags", hint: "Explicit denies always win over conflicting grants." },
  { name: "groupIds", label: "Assigned access groups", type: "tags" },
  { name: "deviceBindingRequired", label: "Device binding required", type: "checkbox" },
  { name: "proofOfPossessionRequired", label: "Proof of possession required", type: "checkbox" },
  { name: "allowOfflineAuthorization", label: "Allow offline authorization", type: "checkbox", defaultValue: true },
  { name: "maximumOfflineDurationSeconds", label: "Maximum offline duration (seconds)", type: "number" },
  { name: "minimumAppVersion", label: "Minimum app version", type: "text", placeholder: "1.0.0" },
  { name: "maximumAppVersion", label: "Maximum app version", type: "text" },
  { name: "minimumBuildNumber", label: "Minimum build number", type: "text" },
  { name: "activationAt", label: "Activation date (optional)", type: "datetime", nullable: true },
  { name: "expiresAt", label: "Expiration date (optional)", type: "datetime", nullable: true },
  { name: "builtInExample", label: "Example reference name", type: "select", nullable: true, options: EXAMPLE_PROFILES.map((name) => ({ value: name, label: name })), hint: "Optional metadata only. Example profiles are never created automatically." },
  { name: "enabled", label: "Enabled", type: "checkbox", defaultValue: true },
  { name: "archived", label: "Archived", type: "checkbox" },
];

interface AssignmentRow {
  id: string;
  profileId: string;
  targetType: string;
  targetId: string;
  environment: string | null;
  assignedAt: string;
  assignedBy: string;
}

interface References {
  [profileId: string]: { codes: number; groups: number; accessRequests: number; assignments: number };
}

function ProfilesContent() {
  const { selectedApplicationId, request, notify, session, environment } = useConsole();
  const writable = canWrite(session);
  const [references, setReferences] = useState<References>({});
  const [profiles, setProfiles] = useState<{ id: string; name: string; enabled: boolean; archived: boolean }[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [assignForm, setAssignForm] = useState({ profileId: "", targetType: "installation", targetId: "", environment: "" });
  const [busy, setBusy] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<AssignmentRow | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<{ id: string; name: string } | null>(null);
  const [duplicateName, setDuplicateName] = useState("");

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const [profileData, assignmentData] = await Promise.all([
        request<{ profiles: { id: string; name: string; enabled: boolean; archived: boolean }[]; references: References }>(appUrl(selectedApplicationId, "profiles")),
        request<{ assignments: AssignmentRow[] }>(appUrl(selectedApplicationId, "profile-assignments")),
      ]);
      setProfiles(profileData.profiles ?? []);
      setReferences(profileData.references ?? {});
      setAssignments(assignmentData.assignments ?? []);
      setAssignForm((current) => (current.profileId || (profileData.profiles ?? []).length === 0 ? current : { ...current, profileId: profileData.profiles[0].id }));
    } catch (err) {
      setError(messageOf(err, "Could not load profile references and assignments."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const columns: ColumnDef[] = [
    { key: "name", label: "Profile", render: (item) => (
      <div>
        <div><strong>{String(item.name)}</strong> {item.builtInExample ? <span className="cell-muted">({String(item.builtInExample)} example)</span> : null}</div>
        <div className="cell-muted">rev {String(item.revision ?? 1)}</div>
      </div>
    ) },
    { key: "precedence", label: "Precedence" },
    { key: "environments", label: "Environments", render: (item) => Array.isArray(item.environments) ? item.environments.join(", ") : "—" },
    { key: "capabilityGrants", label: "Grants / denies", render: (item) => {
      const grants = Array.isArray(item.capabilityGrants) ? item.capabilityGrants.length : 0;
      const denies = Array.isArray(item.capabilityDenies) ? item.capabilityDenies.length : 0;
      return `+${grants} / −${denies}`;
    } },
    { key: "references", label: "References", render: (item) => {
      const ref = references[String(item.id)];
      if (!ref) return "—";
      return `codes ${ref.codes} · groups ${ref.groups} · requests ${ref.accessRequests} · assignments ${ref.assignments}`;
    } },
    { key: "state", label: "State", render: (item) => (
      <div className="row" style={{ gap: 4 }}>
        <Badge tone={item.enabled ? "success" : "neutral"}>{item.enabled ? "enabled" : "disabled"}</Badge>
        {item.archived ? <Badge tone="danger">archived</Badge> : null}
      </div>
    ) },
    { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
  ];

  const rowActions: RowActionDef[] = [
    {
      label: "Duplicate",
      run: async (item) => {
        setDuplicateTarget({ id: String(item.id), name: String(item.name) });
        setDuplicateName(`${String(item.name)} copy`);
      },
    },
    {
      label: "Assign",
      run: async (item) => {
        setAssignForm({ profileId: String(item.id), targetType: "installation", targetId: "", environment });
      },
    },
  ];

  const submitDuplicate = async () => {
    if (!duplicateTarget) return;
    setBusy(true);
    try {
      await request(appUrl(selectedApplicationId, `profiles/${duplicateTarget.id}/duplicate`), { method: "POST", body: { name: duplicateName.trim() || undefined } });
      notify("Profile duplicated.", "success");
      setDuplicateTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not duplicate the profile."), "error");
    } finally {
      setBusy(false);
    }
  };

  const submitAssignment = async () => {
    if (!writable) return;
    setError(null);
    if (!assignForm.profileId || !assignForm.targetId.trim()) {
      setError("Choose a profile and enter a target ID.");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        profileId: assignForm.profileId,
        targetType: assignForm.targetType,
        targetId: assignForm.targetId.trim(),
        environment: assignForm.environment || null,
      };
      await request(appUrl(selectedApplicationId, "profile-assignments"), { method: "POST", body });
      notify("Profile assigned.", "success");
      setAssignForm({ ...assignForm, targetId: "" });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Could not assign the profile."));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemoveAssignment = async () => {
    if (!removeTarget) return;
    setBusy(true);
    try {
      await request(appUrl(selectedApplicationId, `profile-assignments/${removeTarget.id}`), { method: "DELETE" });
      notify("Profile assignment removed.", "success");
      setRemoveTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (err) {
      notify(messageOf(err, "Could not remove the assignment."), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="banner banner-info">
        <strong>How profile changes apply:</strong> Profile rules (capabilities, denies, precedence, enabled/archived state, version and integrity requirements) are re-evaluated on every session verify, refresh and snapshot for authorizations that reference the profile. Entitlements captured when a code or access request is redeemed are stored on that session, so adding a profile to a code later does not change sessions already issued from it — the installation must redeem again, or the profile must reach it through a group or an installation assignment. Example profile names are available as reference metadata only and are never populated into storage automatically.
      </div>
      <ResourceManager
        key={selectedApplicationId}
        title="Provisioning profiles"
        description="Reusable collections of capabilities, security requirements, duration and version rules. Higher precedence wins; explicit deny rules always win over conflicting grants."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "profiles") : ""}
        listKey="profiles"
        fields={FIELDS}
        createFields={FIELDS.filter((field) => !["archived", "builtInExample"].includes(field.name)).map((field) => field.name)}
        columns={columns}
        rowActions={rowActions}
        createLabel="New profile"
        emptyTitle="No provisioning profiles"
        emptyDescription="Create a profile such as Internal Development, Public Beta or Early Access. Nothing is pre-populated."
        toPayload={(values, mode) => {
          const payload = { ...values };
          if (Array.isArray(payload.environments) && payload.environments.length === 0) delete payload.environments;
          if (mode === "create" && payload.minimumAppVersion === undefined) delete payload.minimumAppVersion;
          return payload;
        }}
        onChanged={() => setRefreshKey((key) => key + 1)}
      />

      <SectionCard title="Profile assignments" description="Assign a profile directly to an installation, group, access code or access request. Group assignments also add the profile to the group record. Installation assignments are applied during effective-state evaluation.">
        {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="assign-profile">Profile</label>
            <select id="assign-profile" value={assignForm.profileId} onChange={(event) => setAssignForm({ ...assignForm, profileId: event.target.value })} disabled={busy}>
              <option value="">Select profile…</option>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name} ({profile.id})</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="assign-type">Target type</label>
            <select id="assign-type" value={assignForm.targetType} onChange={(event) => setAssignForm({ ...assignForm, targetType: event.target.value })} disabled={busy}>
              <option value="installation">Installation</option>
              <option value="group">Access group</option>
              <option value="code">Access code</option>
              <option value="access_request">Access request</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="assign-target">Target ID</label>
            <input id="assign-target" type="text" value={assignForm.targetId} onChange={(event) => setAssignForm({ ...assignForm, targetId: event.target.value })} placeholder="Installation ID, group ID, code ID or request ID" disabled={busy} />
          </div>
          <div className="field">
            <label htmlFor="assign-env">Environment (optional)</label>
            <select id="assign-env" value={assignForm.environment} onChange={(event) => setAssignForm({ ...assignForm, environment: event.target.value })} disabled={busy}>
              <option value="">All environments</option>
              <option value="development">development</option>
              <option value="beta">beta</option>
              <option value="production">production</option>
            </select>
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void submitAssignment()} disabled={busy || !writable || profiles.length === 0}>
            {busy ? "Assigning…" : "Assign profile"}
          </button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
        {loading && assignments.length === 0 ? (
          <LoadingState label="Loading assignments…" />
        ) : assignments.length === 0 ? (
          <EmptyState title="No profile assignments" description="Assignments created from codes, requests or groups appear in their own records; direct assignments appear here." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Target type</th>
                  <th>Target</th>
                  <th>Environment</th>
                  <th>Assigned</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {assignments.map((assignment) => (
                  <tr key={assignment.id}>
                    <td className="mono">{assignment.profileId}</td>
                    <td>{assignment.targetType}</td>
                    <td className="mono cell-wrap">{assignment.targetId}</td>
                    <td>{assignment.environment ?? "all"}</td>
                    <td>{assignment.assignedBy} · {formatDateTime(assignment.assignedAt)}</td>
                    <td>
                      <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setRemoveTarget(assignment)} disabled={busy || !writable}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmDialog
        open={duplicateTarget !== null}
        title="Duplicate profile"
        description={
          <div className="field">
            <label htmlFor="duplicate-profile-name">New profile name</label>
            <input id="duplicate-profile-name" type="text" value={duplicateName} maxLength={100} onChange={(event) => setDuplicateName(event.target.value)} />
          </div>
        }
        confirmLabel="Duplicate"
        busy={busy}
        onConfirm={() => void submitDuplicate()}
        onCancel={() => setDuplicateTarget(null)}
      />
      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove profile assignment"
        description={removeTarget ? `Remove ${removeTarget.profileId} from ${removeTarget.targetType} ${removeTarget.targetId}? The target's effective state is recalculated on its next verification.` : ""}
        confirmLabel="Remove"
        destructive
        busy={busy}
        onConfirm={() => void confirmRemoveAssignment()}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}

export default function ProfilesPage() {
  return (
    <AppShell>
      <PageHeader title="Provisioning Profiles" description="Reusable access policies with deterministic precedence and explicit deny rules." />
      <ProfilesContent />
    </AppShell>
  );
}
