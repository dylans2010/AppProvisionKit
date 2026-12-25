"use client";

import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef, type RowActionDef } from "@/components/ResourceManager";
import { Badge, statusTone } from "@/components/ui";
import { appUrl, formatDateTime } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "name", label: "Campaign name", type: "text", required: true, placeholder: "Public beta invitations" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "activationAt", label: "Activation time (optional)", type: "datetime", nullable: true },
  { name: "expiresAt", label: "Expiration time (optional)", type: "datetime", nullable: true, hint: "Codes in an expired campaign are rejected, even when the console is offline." },
  { name: "capabilityGrants", label: "Capability grants", type: "tags" },
  { name: "profileIds", label: "Profile IDs", type: "tags" },
  { name: "groupIds", label: "Group IDs", type: "tags" },
  { name: "metadata", label: "Metadata (JSON object)", type: "json", placeholder: '{ "owner": "growth", "wave": 2 }', hint: "Optional string, number or boolean metadata for export and filtering." },
];

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Campaign" },
  { key: "status", label: "Status", render: (item) => <Badge tone={statusTone(String(item.status))}>{String(item.status)}</Badge> },
  { key: "description", label: "Description" },
  { key: "activationAt", label: "Activates", render: (item) => formatDateTime(item.activationAt) },
  { key: "expiresAt", label: "Expires", render: (item) => formatDateTime(item.expiresAt) },
  { key: "capabilityGrants", label: "Capabilities", render: (item) => Array.isArray(item.capabilityGrants) ? item.capabilityGrants.map((cap) => <Badge key={String(cap)} tone="accent">{String(cap)}</Badge>) : "—" },
  { key: "createdAt", label: "Created", render: (item) => formatDateTime(item.createdAt) },
];

function CampaignContent() {
  const { selectedApplicationId, request } = useConsole();
  const base = selectedApplicationId ? appUrl(selectedApplicationId, "code-campaigns") : "";
  const action = (actionName: string) => async (item: Record<string, unknown>) => {
    await request(appUrl(selectedApplicationId, `code-campaigns/${String(item.id)}/action`), { method: "POST", body: { action: actionName } });
  };
  const rowActions: RowActionDef[] = [
    { label: "Activate", show: (item) => item.status !== "active" && item.status !== "revoked", run: action("activate") },
    { label: "Disable", show: (item) => item.status === "active", run: action("disable") },
    { label: "Expire", show: (item) => item.status === "active" || item.status === "draft", run: action("expire") },
    { label: "Revoke codes", tone: "danger", confirm: "This marks the campaign as revoked and revokes every code created in it across all environments of this application. Existing sessions stay valid until they expire or are revoked. Continue?", show: (item) => item.status !== "revoked", run: action("revoke") },
  ];
  const editFields = FIELDS.map((field) => field.name);
  return (
    <ResourceManager
      title="Code campaigns"
      description="Group codes into campaigns such as beta invitations, internal testing or launch events. New codes are created with the Access Codes page by selecting a campaign ID in the request (campaignId)."
      listPath={base}
      listKey="campaigns"
      fields={FIELDS}
      createFields={editFields}
      editFields={editFields}
      columns={COLUMNS}
      rowActions={rowActions}
      createLabel="New campaign"
      emptyTitle="No campaigns"
      emptyDescription="Create a campaign, activate it, then attach codes to it."
    />
  );
}

export default function CodeCampaignsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Code Campaigns" description="Activate, expire, disable and revoke groups of access codes." />
        <CampaignContent />
      </div>
    </AppShell>
  );
}
