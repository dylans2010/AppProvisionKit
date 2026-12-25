"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState, Modal, statusTone } from "@/components/ui";
import { appUrl, canWrite, downloadText, formatDateTime, fromLocalInput, messageOf } from "@/lib/client/console";

interface DraftShape {
  values: Record<string, unknown>;
  schema: unknown[];
  overrides: unknown[];
  updatedAt?: string;
  updatedBy?: string;
}

interface RevisionRecord {
  revision: number;
  status: string;
  values: Record<string, unknown>;
  schema: unknown[];
  overrides: unknown[];
  publishAt: string | null;
  publishedAt: string;
  publishedBy: string;
  note: string;
  rollbackOf: number | null;
}

interface RevisionSummary {
  revision: number;
  status: string;
  publishedAt: string;
  publishAt: string | null;
  note: string;
  publishedBy: string;
  rollbackOf: number | null;
}

interface ConfigurationView {
  applicationId: string;
  environment: string;
  document: { draft: DraftShape | null; draftRevision: number; updatedAt: string };
  effectiveRevision: RevisionRecord | null;
  latestRevision: number;
  latestPublishedRevision: number;
  revisions: RevisionSummary[];
}

interface CompareResult {
  left: number;
  right: number;
  added: string[];
  removed: string[];
  changed: { key: string; before: unknown; after: unknown }[];
}

const VALIDATION_KEY = /["\\\n\r]/;

function pretty(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2);
}

function parseJsonField<T>(text: string, label: string): T {
  if (!text.trim()) return [] as unknown as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

function ConfigContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [view, setView] = useState<ConfigurationView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [valuesText, setValuesText] = useState("{}");
  const [schemaText, setSchemaText] = useState("[]");
  const [overridesText, setOverridesText] = useState("[]");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [validation, setValidation] = useState<{ valid: boolean; errors: { key: string; message: string }[]; draftRevision: number } | null>(null);
  const [editKey, setEditKey] = useState("");
  const [editType, setEditType] = useState("string");
  const [editValue, setEditValue] = useState("");
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishNote, setPublishNote] = useState("");
  const [publishAt, setPublishAt] = useState("");
  const [viewRevision, setViewRevision] = useState<RevisionRecord | null>(null);
  const [compareLeft, setCompareLeft] = useState("");
  const [compareRight, setCompareRight] = useState("");
  const [compare, setCompare] = useState<CompareResult | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<RevisionSummary | null>(null);
  const [rollbackNote, setRollbackNote] = useState("");
  const [importText, setImportText] = useState("");
  const [otherEnv, setOtherEnv] = useState(environment === "production" ? "beta" : "production");
  const [envDiff, setEnvDiff] = useState<{ environment: string; added: string[]; removed: string[]; changed: { key: string; current: unknown; other: unknown }[]; currentValues: Record<string, unknown>; otherValues: Record<string, unknown> } | null>(null);

  const applyDraftTexts = useCallback((draft: DraftShape | null | undefined, fallback?: RevisionRecord | null) => {
    const source = draft ?? (fallback ? { values: fallback.values, schema: fallback.schema, overrides: fallback.overrides } : null);
    setValuesText(pretty(source?.values ?? {}));
    setSchemaText(JSON.stringify(source?.schema ?? [], null, 2));
    setOverridesText(JSON.stringify(source?.overrides ?? [], null, 2));
    setDirty(false);
    setValidation(null);
  }, []);

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await request<ConfigurationView>(appUrl(selectedApplicationId, "configuration", environment));
      setView(data);
      applyDraftTexts(data.document.draft, data.effectiveRevision);
      const revisions = data.revisions ?? [];
      if (revisions.length >= 2) {
        setCompareLeft(String(revisions[1].revision));
        setCompareRight(String(revisions[0].revision));
      } else if (revisions.length === 1) {
        setCompareLeft(String(revisions[0].revision));
        setCompareRight(String(revisions[0].revision));
      }
      setCompare(null);
      setEnvDiff(null);
    } catch (err) {
      setError(messageOf(err, "Could not load remote configuration."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, environment, applyDraftTexts]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setOtherEnv(environment === "production" ? "beta" : "production");
  }, [environment]);

  const buildDraftBody = (): Record<string, unknown> => {
    const values = parseJsonField<Record<string, unknown>>(valuesText, "Values");
    if (typeof values !== "object" || values === null || Array.isArray(values)) throw new Error("Values must be a JSON object.");
    const schema = parseJsonField<unknown[]>(schemaText, "Schema");
    if (!Array.isArray(schema)) throw new Error("Schema must be a JSON array.");
    const overrides = parseJsonField<unknown[]>(overridesText, "Targeted overrides");
    if (!Array.isArray(overrides)) throw new Error("Targeted overrides must be a JSON array.");
    return { values, schema, overrides };
  };

  const saveDraft = async () => {
    if (!writable) return;
    setDraftError(null);
    setBusy(true);
    try {
      const body = buildDraftBody();
      await request(appUrl(selectedApplicationId, "configuration/draft", environment), { method: "PUT", body });
      notify("Draft saved.", "success");
      setDirty(false);
      await load();
    } catch (err) {
      setDraftError(messageOf(err, "Could not save the draft."));
    } finally {
      setBusy(false);
    }
  };

  const validateDraft = async () => {
    setDraftError(null);
    setBusy(true);
    try {
      const result = await request<{ valid: boolean; errors: { key: string; message: string }[]; draftRevision: number }>(appUrl(selectedApplicationId, "configuration/validate", environment), { method: "POST" });
      setValidation(result);
    } catch (err) {
      setDraftError(messageOf(err, "Could not validate the draft."));
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    setDraftError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {};
      if (publishNote.trim()) body.note = publishNote.trim();
      const iso = fromLocalInput(publishAt);
      if (iso) body.publishAt = iso;
      await request(appUrl(selectedApplicationId, "configuration/publish", environment), { method: "POST", body });
      notify(iso ? "Configuration staged for publication." : "Configuration published.", "success");
      setPublishOpen(false);
      setPublishNote("");
      setPublishAt("");
      await load();
    } catch (err) {
      setDraftError(messageOf(err, "Publish failed."));
      setPublishOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const openRevision = async (revision: number) => {
    try {
      const data = await request<{ revision: RevisionRecord }>(appUrl(selectedApplicationId, `configuration/revisions/${revision}`, environment));
      setViewRevision(data.revision);
    } catch (err) {
      notify(messageOf(err, "Could not load the revision."), "error");
    }
  };

  const runCompare = async () => {
    if (!selectedApplicationId) return;
    setError(null);
    try {
      const data = await request<CompareResult>(appUrl(selectedApplicationId, "configuration/compare", environment, { left: compareLeft, right: compareRight }));
      setCompare(data);
    } catch (err) {
      setError(messageOf(err, "Could not compare revisions."));
    }
  };

  const confirmRollback = async () => {
    if (!rollbackTarget) return;
    setBusy(true);
    try {
      await request(appUrl(selectedApplicationId, "configuration/rollback", environment), { method: "POST", body: { revision: rollbackTarget.revision, confirm: true, note: rollbackNote.trim() || undefined } });
      notify(`Rolled back to revision ${rollbackTarget.revision} as a new revision.`, "success");
      setRollbackTarget(null);
      setRollbackNote("");
      await load();
    } catch (err) {
      notify(messageOf(err, "Rollback failed."), "error");
    } finally {
      setBusy(false);
    }
  };

  const exportDraft = async () => {
    try {
      const data = await request<Record<string, unknown>>(appUrl(selectedApplicationId, "configuration/export", environment));
      downloadText(`configuration-${selectedApplicationId}-${environment}.json`, JSON.stringify(data, null, 2), "application/json");
      notify("Configuration export downloaded.", "success");
    } catch (err) {
      notify(messageOf(err, "Export failed."), "error");
    }
  };

  const importDraft = async () => {
    setDraftError(null);
    setBusy(true);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(importText);
      } catch {
        throw new Error("Import payload is not valid JSON.");
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Import payload must be a JSON object.");
      await request(appUrl(selectedApplicationId, "configuration/import", environment), { method: "POST", body: parsed });
      notify("Configuration imported into the draft. Validate and publish when ready.", "success");
      setImportText("");
      await load();
    } catch (err) {
      setDraftError(messageOf(err, "Import failed."));
    } finally {
      setBusy(false);
    }
  };

  const applyTypedValue = () => {
    setDraftError(null);
    try {
      if (!/^[A-Za-z0-9_.-]{1,120}$/.test(editKey)) throw new Error("Key must use letters, digits, dots, underscores or hyphens.");
      if (VALIDATION_KEY.test(editKey)) throw new Error("Key is not valid.");
      let parsed: unknown;
      if (editType === "boolean") {
        if (editValue !== "true" && editValue !== "false") throw new Error("Boolean values must be true or false.");
        parsed = editValue === "true";
      } else if (editType === "integer") {
        const number = Number(editValue);
        if (!Number.isInteger(number)) throw new Error("Integer value is not valid.");
        parsed = number;
      } else if (editType === "number") {
        const number = Number(editValue);
        if (!Number.isFinite(number)) throw new Error("Number value is not valid.");
        parsed = number;
      } else if (editType === "string" || editType === "url") {
        if (editType === "url") {
          try {
            const url = new URL(editValue);
            if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("bad");
          } catch {
            throw new Error("URL value must be a valid http or https URL.");
          }
        }
        parsed = editValue;
      } else {
        try {
          parsed = JSON.parse(editValue);
        } catch {
          throw new Error("Value is not valid JSON for this type.");
        }
      }
      let current: Record<string, unknown>;
      try {
        current = JSON.parse(valuesText) as Record<string, unknown>;
        if (typeof current !== "object" || current === null || Array.isArray(current)) throw new Error("bad");
      } catch {
        throw new Error("The values editor does not contain a valid JSON object. Fix it first.");
      }
      current[editKey] = parsed;
      setValuesText(JSON.stringify(current, null, 2));
      setDirty(true);
      notify(`Set ${editKey} in the draft.`, "success");
    } catch (err) {
      setDraftError(messageOf(err, "Could not apply the value."));
    }
  };

  const compareEnvironments = async () => {
    if (!selectedApplicationId) return;
    setError(null);
    try {
      const data = await request<ConfigurationView>(appUrl(selectedApplicationId, "configuration", otherEnv));
      const currentValues = view?.effectiveRevision?.values ?? {};
      const otherValues = data.effectiveRevision?.values ?? {};
      const currentKeys = new Set(Object.keys(currentValues));
      const otherKeys = new Set(Object.keys(otherValues));
      setEnvDiff({
        environment: otherEnv,
        currentValues,
        otherValues,
        added: Array.from(otherKeys).filter((key) => !currentKeys.has(key)).sort(),
        removed: Array.from(currentKeys).filter((key) => !otherKeys.has(key)).sort(),
        changed: Array.from(currentKeys).filter((key) => otherKeys.has(key) && JSON.stringify(currentValues[key]) !== JSON.stringify(otherValues[key])).sort().map((key) => ({ key, current: currentValues[key], other: otherValues[key] })),
      });
    } catch (err) {
      setError(messageOf(err, "Could not compare environments."));
    }
  };

  const effectiveValues = useMemo(() => JSON.stringify(view?.effectiveRevision?.values ?? {}, null, 2), [view]);
  const draftLabel = view?.document.draft ? `Draft revision ${view.document.draftRevision} · saved ${formatDateTime(view.document.draft.updatedAt)} by ${view.document.draft.updatedBy}` : "No saved draft. The editor is loaded from the effective revision.";

  if (loading && !view) {
    return <div className="stack">{error ? <ErrorNotice message={error} onRetry={() => void load()} /> : <LoadingState label="Loading configuration…" />}</div>;
  }

  return (
    <div className="stack">
      <div className="banner banner-info">
        Remote configuration is data only. It never downloads or executes Swift, JavaScript or native code and must never contain private server credentials, tokens or secrets (those keys are rejected). Publish validates the draft against its schema first. Staged publication with a future <code className="mono">publishAt</code> becomes effective from that timestamp. Rollback creates a new revision with the selected values.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only. Editing and publishing are disabled.</div> : null}

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Configuration ({environment})</h2>
            <p className="page-description" style={{ marginBottom: 0 }}>
              Effective revision: {view?.effectiveRevision ? `#${view.effectiveRevision.revision} (${view.effectiveRevision.status})` : "none"} · Latest revision: {view?.latestRevision ?? 0} · Latest published: {view?.latestPublishedRevision ?? 0}
            </p>
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Reload</button>
            <button type="button" className="btn btn-sm" onClick={() => void exportDraft()}>Export</button>
          </div>
        </div>
        <div className="card-body stack">
          <div className="field-hint">{draftLabel}{dirty ? " · Unsaved editor changes" : ""}</div>

          <div className="form-grid-full stack" style={{ gap: 8 }}>
            <h3 className="card-title">Typed value editor</h3>
            <div className="form-grid">
              <div className="field"><label htmlFor="rc-key">Configuration key</label><input id="rc-key" type="text" value={editKey} onChange={(event) => setEditKey(event.target.value)} placeholder="refresh.interval" disabled={busy} /></div>
              <div className="field">
                <label htmlFor="rc-type">Value type</label>
                <select id="rc-type" value={editType} onChange={(event) => setEditType(event.target.value)} disabled={busy}>
                  <option value="boolean">boolean</option>
                  <option value="integer">integer</option>
                  <option value="number">number (floating-point)</option>
                  <option value="string">string</option>
                  <option value="url">url</option>
                  <option value="array">array (JSON)</option>
                  <option value="dictionary">dictionary (JSON)</option>
                  <option value="json">json (JSON)</option>
                </select>
              </div>
              <div className="field"><label htmlFor="rc-value">Value</label><input id="rc-value" type="text" value={editValue} onChange={(event) => setEditValue(event.target.value)} placeholder={editType === "boolean" ? "true" : editType === "integer" ? "60" : editType === "url" ? "https://example.com" : "value"} disabled={busy} /></div>
            </div>
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={applyTypedValue} disabled={busy || !editKey.trim()}>Set value in draft editor</button>
              <span className="field-hint">Updates the values JSON below. Save the draft to persist it.</span>
            </div>
          </div>

          {draftError ? <div className="banner banner-error" role="alert">{draftError}</div> : null}

          <div className="stack" style={{ gap: 8 }}>
            <div className="field">
              <label htmlFor="rc-values">Values (JSON object)</label>
              <textarea id="rc-values" className="mono" rows={10} value={valuesText} disabled={busy} onChange={(event) => { setValuesText(event.target.value); setDirty(true); setValidation(null); }} />
              <span className="field-hint">Keys use dots for grouping, for example refresh.interval. Nested objects and arrays are allowed.</span>
            </div>
            <div className="field">
              <label htmlFor="rc-schema">Schema (JSON array)</label>
              <textarea id="rc-schema" className="mono" rows={6} value={schemaText} disabled={busy} onChange={(event) => { setSchemaText(event.target.value); setDirty(true); setValidation(null); }} />
              <span className="field-hint">Each entry: {'{ "key": "refresh.interval", "type": "integer", "description": "…", "required": true, "defaultValue": 60, "minimum": 10, "maximum": 3600 }'}. Types: boolean, integer, number, string, url, array, dictionary, json. Optional enumValues, minimum, maximum, maxLength.</span>
            </div>
            <div className="field">
              <label htmlFor="rc-overrides">Targeted overrides (JSON array)</label>
              <textarea id="rc-overrides" className="mono" rows={5} value={overridesText} disabled={busy} onChange={(event) => { setOverridesText(event.target.value); setDirty(true); setValidation(null); }} />
              <span className="field-hint">Each override: {'{ "id": "beta-search", "description": "…", "priority": 10, "conditions": { "groupIds": ["ap_grp_…"], "platforms": ["ios"], "minimumAppVersion": "2.0.0", "percentage": 25 }, "values": { "search.mode": "semantic" } }'}.</span>
            </div>
          </div>

          <div className="row" style={{ flexWrap: "wrap" }}>
            <button type="button" className="btn" onClick={() => void saveDraft()} disabled={busy || !writable}>{busy ? "Working…" : "Save draft"}</button>
            <button type="button" className="btn" onClick={() => void validateDraft()} disabled={busy || !view?.document.draft}>Validate saved draft</button>
            <button type="button" className="btn btn-primary" onClick={() => { setDraftError(null); setPublishOpen(true); }} disabled={busy || !writable || !view?.document.draft}>Publish…</button>
            <button type="button" className="btn" onClick={() => applyDraftTexts(view?.document.draft, view?.effectiveRevision)} disabled={busy}>Discard editor changes</button>
          </div>
          {validation ? (
            validation.valid ? (
              <div className="banner banner-success">Validation passed for draft revision {validation.draftRevision}.</div>
            ) : (
              <div className="banner banner-error" role="alert">
                <strong>Validation failed for draft revision {validation.draftRevision}:</strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {validation.errors.map((item, index) => <li key={index}><span className="mono">{item.key}</span>: {item.message}</li>)}
                </ul>
              </div>
            )
          ) : null}
        </div>
      </div>

      <div className="form-grid">
        <SectionCard title="Effective published values" description={view?.effectiveRevision ? `Revision #${view.effectiveRevision.revision}${view.effectiveRevision.publishAt ? ` (staged for ${formatDateTime(view.effectiveRevision.publishAt)})` : ""}` : "Nothing published yet."}>
          <pre className="code-block" style={{ maxHeight: 320, overflow: "auto" }}>{effectiveValues}</pre>
        </SectionCard>

        <SectionCard title="Import configuration" description="Paste an exported JSON document or a draft object ({values, schema, overrides}). Import replaces the draft; nothing is published until you publish.">
          <div className="field">
            <label htmlFor="rc-import">Import JSON</label>
            <textarea id="rc-import" className="mono" rows={8} value={importText} onChange={(event) => setImportText(event.target.value)} placeholder='{ "values": { "refresh.interval": 60 }, "schema": [], "overrides": [] }' disabled={busy || !writable} />
          </div>
          <div className="row">
            <button type="button" className="btn" onClick={() => void importDraft()} disabled={busy || !writable || !importText.trim()}>Import into draft</button>
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Revision history" description="Every publication and rollback creates an immutable revision record.">
        {!view || view.revisions.length === 0 ? (
          <EmptyState title="No revisions yet" description="Save a draft and publish it to create revision 1." />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Revision</th><th>Status</th><th>Published</th><th>Staged for</th><th>By</th><th>Note</th><th>Rollback of</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {view.revisions.map((revision) => (
                  <tr key={revision.revision}>
                    <td className="mono">#{revision.revision}</td>
                    <td><Badge tone={statusTone(revision.status === "published" ? "active" : revision.status === "scheduled" ? "scheduled" : "maintenance")}>{revision.status}</Badge></td>
                    <td>{formatDateTime(revision.publishedAt)}</td>
                    <td>{formatDateTime(revision.publishAt)}</td>
                    <td>{revision.publishedBy}</td>
                    <td className="cell-wrap">{revision.note || "—"}</td>
                    <td>{revision.rollbackOf ? `#${revision.rollbackOf}` : "—"}</td>
                    <td>
                      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-sm" onClick={() => void openRevision(revision.revision)}>View</button>
                        <button type="button" className="btn btn-sm" onClick={() => { setRollbackTarget(revision); setRollbackNote(""); }} disabled={busy || !writable}>Rollback…</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {view && view.revisions.length > 0 ? (
          <div className="stack" style={{ gap: 8 }}>
            <h3 className="card-title">Compare revisions</h3>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <select aria-label="Left revision" value={compareLeft} onChange={(event) => setCompareLeft(event.target.value)} style={{ width: 160 }}>
                {view.revisions.map((rev) => <option key={rev.revision} value={rev.revision}>#{rev.revision} ({rev.status})</option>)}
              </select>
              <span>→</span>
              <select aria-label="Right revision" value={compareRight} onChange={(event) => setCompareRight(event.target.value)} style={{ width: 160 }}>
                {view.revisions.map((rev) => <option key={rev.revision} value={rev.revision}>#{rev.revision} ({rev.status})</option>)}
              </select>
              <button type="button" className="btn btn-sm" onClick={() => void runCompare()} disabled={!compareLeft || !compareRight}>Compare</button>
            </div>
            {compare ? (
              <div className="banner banner-info">
                <strong>#{compare.left} → #{compare.right}:</strong> added [{compare.added.join(", ") || "none"}] · removed [{compare.removed.join(", ") || "none"}] · changed {compare.changed.length === 0 ? "none" : compare.changed.map((item) => `${item.key}: ${JSON.stringify(item.before)} → ${JSON.stringify(item.after)}`).join("; ")}
              </div>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      <SectionCard title="Environment comparison" description="Compare the effective published values of this environment with another environment. Only keys and values are compared; nothing is copied.">
        <div className="row" style={{ flexWrap: "wrap" }}>
          <select aria-label="Environment to compare" value={otherEnv} onChange={(event) => setOtherEnv(event.target.value)} style={{ width: 180 }}>
            {["development", "beta", "production"].filter((item) => item !== environment).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <button type="button" className="btn btn-sm" onClick={() => void compareEnvironments()} disabled={!selectedApplicationId}>Compare with {otherEnv}</button>
        </div>
        {envDiff ? (
          envDiff.added.length + envDiff.removed.length + envDiff.changed.length === 0 ? (
            <div className="banner banner-success">Effective values in {environment} and {envDiff.environment} are identical.</div>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Key</th><th>Difference</th><th>{environment}</th><th>{envDiff.environment}</th></tr></thead>
                <tbody>
                  {envDiff.added.map((key) => <tr key={`a-${key}`}><td className="mono">{key}</td><td><Badge tone="accent">only in {envDiff.environment}</Badge></td><td>—</td><td className="mono cell-wrap">{JSON.stringify(envDiff.otherValues[key] ?? null)}</td></tr>)}
                  {envDiff.removed.map((key) => <tr key={`r-${key}`}><td className="mono">{key}</td><td><Badge tone="warning">only in {environment}</Badge></td><td className="mono cell-wrap">{JSON.stringify(envDiff.currentValues[key] ?? null)}</td><td>—</td></tr>)}
                  {envDiff.changed.map((item) => <tr key={`c-${item.key}`}><td className="mono">{item.key}</td><td><Badge tone="danger">different</Badge></td><td className="mono cell-wrap">{JSON.stringify(item.current)}</td><td className="mono cell-wrap">{JSON.stringify(item.other)}</td></tr>)}
                </tbody>
              </table>
            </div>
          )
        ) : null}
      </SectionCard>

      <Modal open={viewRevision !== null} title={viewRevision ? `Revision #${viewRevision.revision} (${viewRevision.status})` : "Revision"} wide onClose={() => setViewRevision(null)}>
        {viewRevision ? (
          <div className="stack">
            <dl className="kv">
              <dt>Published</dt><dd>{formatDateTime(viewRevision.publishedAt)} by {viewRevision.publishedBy}</dd>
              <dt>Staged for</dt><dd>{formatDateTime(viewRevision.publishAt)}</dd>
              <dt>Note</dt><dd>{viewRevision.note || "—"}</dd>
              <dt>Rollback of</dt><dd>{viewRevision.rollbackOf ? `#${viewRevision.rollbackOf}` : "—"}</dd>
            </dl>
            <div className="field"><span className="field-label">Values</span><pre className="code-block" style={{ maxHeight: 240, overflow: "auto" }}>{JSON.stringify(viewRevision.values, null, 2)}</pre></div>
            <div className="field"><span className="field-label">Schema</span><pre className="code-block" style={{ maxHeight: 180, overflow: "auto" }}>{JSON.stringify(viewRevision.schema, null, 2)}</pre></div>
            <div className="field"><span className="field-label">Targeted overrides</span><pre className="code-block" style={{ maxHeight: 180, overflow: "auto" }}>{JSON.stringify(viewRevision.overrides, null, 2)}</pre></div>
          </div>
        ) : null}
      </Modal>

      <Modal open={publishOpen} title="Publish configuration" onClose={() => { if (!busy) setPublishOpen(false); }}>
        <div className="stack">
          {draftError ? <div className="banner banner-error" role="alert">{draftError}</div> : null}
          <p>The saved draft is validated against its schema before publication. Leave the date empty to publish immediately, or set a future time to stage publication.</p>
          <div className="field">
            <label htmlFor="rc-publish-note">Publication note (optional)</label>
            <input id="rc-publish-note" type="text" value={publishNote} maxLength={500} onChange={(event) => setPublishNote(event.target.value)} disabled={busy} />
          </div>
          <div className="field">
            <label htmlFor="rc-publish-at">Stage publication at (optional, future)</label>
            <input id="rc-publish-at" type="datetime-local" value={publishAt} onChange={(event) => setPublishAt(event.target.value)} disabled={busy} />
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setPublishOpen(false)} disabled={busy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={() => void publish()} disabled={busy}>{busy ? "Publishing…" : publishAt ? "Stage publication" : "Publish now"}</button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={rollbackTarget !== null}
        title={rollbackTarget ? `Roll back to revision #${rollbackTarget.revision}?` : "Roll back"}
        description="Rollback publishes a new revision with the values, schema and overrides of the selected revision. The selected revision must pass current validation."
        confirmLabel="Roll back"
        destructive
        busy={busy}
        onConfirm={() => void confirmRollback()}
        onCancel={() => setRollbackTarget(null)}
      >
        <div className="field">
          <label htmlFor="rc-rollback-note">Rollback note (optional)</label>
          <input id="rc-rollback-note" type="text" value={rollbackNote} maxLength={500} onChange={(event) => setRollbackNote(event.target.value)} disabled={busy} />
        </div>
      </ConfirmDialog>
    </div>
  );
}

export default function RemoteConfigurationPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Remote Configuration" description="Typed configuration values with schemas, drafts, revisions, rollback and targeting." />
        <ConfigContent />
      </div>
    </AppShell>
  );
}
