"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { CopyBlock } from "@/components/CopyBlock";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { QrCode } from "@/components/QrCode";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef } from "@/components/ResourceManager";
import { Badge, EmptyState, ErrorNotice } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "name", label: "Template name", type: "text", required: true, placeholder: "Beta invitation" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "generator", label: "Generator options (JSON)", type: "json", placeholder: '{ "prefix": "BETA-", "randomLength": 10, "uppercase": true, "numbers": true, "separator": "-", "groupSize": 5, "excludeAmbiguous": true }', hint: "Uses the same options as the access-code generator. Leave empty to use the default generator." },
  { name: "expirationPolicy.expiresInSeconds", label: "Expiration after creation (seconds)", type: "number", hint: "Optional. Applied as expiresAt when codes are created from this template." },
  { name: "authorizationDurationSeconds", label: "Authorization duration (seconds)", type: "number" },
  { name: "deviceBindingRequired", label: "Device binding required", type: "checkbox" },
  { name: "capabilityGrants", label: "Capability grants", type: "tags", hint: "Comma-separated capability identifiers, for example cloud.sync, early.access" },
  { name: "capabilityDenies", label: "Capability denies", type: "tags" },
  { name: "profileIds", label: "Profile IDs", type: "tags" },
  { name: "groupIds", label: "Group IDs", type: "tags" },
];

const COLUMNS: ColumnDef[] = [
  { key: "name", label: "Name" },
  { key: "generator", label: "Generator", render: (item) => { const g = item.generator as Record<string, unknown> | undefined; return g ? <span className="mono">{String(g.prefix ?? "")}{String(g.randomLength ?? "?")} chars{String(g.suffix ?? "")}</span> : "—"; } },
  { key: "expirationPolicy", label: "Expires in", render: (item) => { const policy = item.expirationPolicy as { expiresInSeconds?: number | null } | undefined; return policy?.expiresInSeconds ? `${policy.expiresInSeconds}s` : "—"; } },
  { key: "capabilityGrants", label: "Capabilities", render: (item) => Array.isArray(item.capabilityGrants) && item.capabilityGrants.length > 0 ? item.capabilityGrants.map((c) => <Badge key={String(c)} tone="accent">{String(c)}</Badge>) : "—" },
  { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
];

interface UniversalResult {
  plaintexts: string[];
  codes: { id: string; applicationId: string; environment: string }[];
  targets: { applicationId: string; environment: string }[];
  notices: string[];
}

function TemplateContent() {
  const { selectedApplicationId, environment, request, notify, session, applications } = useConsole();
  const writable = canWrite(session);
  const [mode, setMode] = useState<"generate" | "custom">("generate");
  const [count, setCount] = useState("1");
  const [customCode, setCustomCode] = useState("");
  const [label, setLabel] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UniversalResult | null>(null);

  useEffect(() => {
    setTargets(selectedApplicationId ? [`${selectedApplicationId}|${environment}`] : []);
  }, [selectedApplicationId, environment]);

  const toggleTarget = (value: string) => {
    setTargets((current) => (current.includes(value) ? current.filter((item) => item !== value) : [...current, value]));
  };

  const submitUniversal = async () => {
    setError(null);
    if (!writable) return;
    if (targets.length === 0) {
      setError("Select at least one application and environment target.");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        mode,
        targets: targets.map((value) => {
          const [applicationId, env] = value.split("|");
          return { applicationId, environment: env };
        }),
        label,
      };
      if (mode === "generate") body.count = Number(count) || 1;
      if (mode === "custom") body.code = customCode.trim();
      const response = await request<UniversalResult>(appUrl(selectedApplicationId, "codes/universal"), { method: "POST", body });
      setResult(response);
      setCustomCode("");
      notify("Universal code created for the selected targets.", "success");
    } catch (err) {
      setError(messageOf(err, "Could not create universal codes."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <ResourceManager
        title="Code templates"
        description="Reusable code-generation configurations: prefix, suffix, alphabet, separator, expiration, authorization duration, capabilities, profiles and groups."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "code-templates") : ""}
        listKey="templates"
        fields={FIELDS}
        columns={COLUMNS}
        createLabel="New template"
        emptyTitle="No code templates"
        emptyDescription="Save a template to reuse generator settings and entitlements when creating codes."
      />

      <SectionCard
        title="Universal access codes"
        description="One code that authorizes multiple explicitly selected applications and environments. Each resulting authorization stays bound to its own application and environment. Codes outside the selected scope are rejected."
      >
        {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}
        {error ? <ErrorNotice message={error} /> : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="universal-mode">Mode</label>
            <select id="universal-mode" value={mode} onChange={(event) => setMode(event.target.value as "generate" | "custom")} disabled={busy}>
              <option value="generate">Generate new code</option>
              <option value="custom">Custom code</option>
            </select>
          </div>
          {mode === "generate" ? (
            <div className="field">
              <label htmlFor="universal-count">Count</label>
              <input id="universal-count" type="number" min={1} max={200} value={count} onChange={(event) => setCount(event.target.value)} disabled={busy} />
            </div>
          ) : (
            <div className="field">
              <label htmlFor="universal-code">Custom code</label>
              <input id="universal-code" type="text" value={customCode} onChange={(event) => setCustomCode(event.target.value)} disabled={busy} placeholder="TEAM-2026-LAUNCH" />
            </div>
          )}
          <div className="field">
            <label htmlFor="universal-label">Label</label>
            <input id="universal-label" type="text" value={label} onChange={(event) => setLabel(event.target.value)} disabled={busy} placeholder="Cross-application launch" />
          </div>
          <div className="field" style={{ gridColumn: "1 / -1" }}>
            <span className="field-label">Targets ({targets.length} selected)</span>
            <div className="inline-options" style={{ flexWrap: "wrap", gap: 12 }}>
              {applications.length === 0 ? <span className="field-hint">No applications available.</span> : null}
              {applications.map((app) => (app.environments ?? []).map((env) => {
                const value = `${app.id}|${env}`;
                return (
                  <label key={value} className="checkbox-row" style={{ margin: 0 }}>
                    <input type="checkbox" checked={targets.includes(value)} onChange={() => toggleTarget(value)} disabled={busy} />
                    {app.name} <span className="mono">({env})</span>
                  </label>
                );
              }))}
            </div>
            <span className="field-hint">Only these application/environment pairs are authorized by the code. Unrelated applications are never authorized implicitly.</span>
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void submitUniversal()} disabled={busy || !writable}>
            {busy ? "Creating…" : "Create universal code"}
          </button>
        </div>
        {result ? (
          <div className="stack">
            {result.notices.map((notice, index) => <div key={index} className="banner banner-warning">{notice}</div>)}
            <div className="row" style={{ alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
              {result.plaintexts.map((plaintext) => (
                <div key={plaintext} className="stack" style={{ gap: 8, minWidth: 280 }}>
                  <QrCode text={plaintext} label={`QR code for ${label || "universal access code"}`} />
                  <CopyBlock value={plaintext} label="Copy code" secret warning="This plaintext code is shown only once. Store it securely and share it only with the intended recipients." />
                </div>
              ))}
            </div>
            <div className="field-hint">
              Created {result.codes.length} code record(s) for {result.targets.map((target) => `${target.applicationId} (${target.environment})`).join(", ")}.
            </div>
          </div>
        ) : null}
      </SectionCard>
      {!result && applications.length === 0 ? <EmptyState title="No applications" description="Register an application before creating universal codes." /> : null}
    </div>
  );
}

export default function CodeTemplatesPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Code Templates" description="Save reusable code-generation configurations and create universal codes scoped to explicit applications and environments." />
        <TemplateContent />
      </div>
    </AppShell>
  );
}
