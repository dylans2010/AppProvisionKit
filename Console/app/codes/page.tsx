"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { QrCode } from "@/components/QrCode";
import { useConsole } from "@/components/Providers";
import { downloadText, toCsv } from "@/lib/client/console";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState, Modal, statusTone } from "@/components/ui";
import { buildQuery } from "@/lib/client/api";
import {
  DEFAULT_GENERATOR_OPTIONS,
  previewCode,
  validateCustomCode,
  validateGeneratorOptions,
} from "@/lib/code-format";
import type { CodeView, GeneratorOptions, Paged } from "@/types/contracts";

function toIsoOrNull(localValue: string): string | null {
  if (!localValue) return null;
  const date = new Date(localValue);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface MetadataFieldsProps {
  idPrefix: string;
  label: string;
  notes: string;
  activationAt: string;
  expiresAt: string;
  maxRedemptions: string;
  deviceBinding: "" | "true" | "false";
  authorizationDuration: string;
  disabled: boolean;
  onChange: (patch: {
    label?: string;
    notes?: string;
    activationAt?: string;
    expiresAt?: string;
    maxRedemptions?: string;
    deviceBinding?: "" | "true" | "false";
    authorizationDuration?: string;
  }) => void;
}

function MetadataFields(props: MetadataFieldsProps) {
  return (
    <div className="form-grid">
      <div className="field">
        <label htmlFor={`${props.idPrefix}-label`}>Label</label>
        <input id={`${props.idPrefix}-label`} type="text" value={props.label} maxLength={100} disabled={props.disabled} onChange={(event) => props.onChange({ label: event.target.value })} placeholder="Beta testers wave 1" />
      </div>
      <div className="field">
        <label htmlFor={`${props.idPrefix}-max`}>Maximum redemptions</label>
        <input id={`${props.idPrefix}-max`} type="number" min={1} max={1000000} value={props.maxRedemptions} disabled={props.disabled} onChange={(event) => props.onChange({ maxRedemptions: event.target.value })} placeholder="Unlimited" />
        <span className="field-hint">Empty means unlimited. A race between clients is resolved atomically in Blob.</span>
      </div>
      <div className="field">
        <label htmlFor={`${props.idPrefix}-act`}>Activation time (optional)</label>
        <input id={`${props.idPrefix}-act`} type="datetime-local" value={props.activationAt} disabled={props.disabled} onChange={(event) => props.onChange({ activationAt: event.target.value })} />
      </div>
      <div className="field">
        <label htmlFor={`${props.idPrefix}-exp`}>Expiration time (optional)</label>
        <input id={`${props.idPrefix}-exp`} type="datetime-local" value={props.expiresAt} disabled={props.disabled} onChange={(event) => props.onChange({ expiresAt: event.target.value })} />
      </div>
      <div className="field">
        <label htmlFor={`${props.idPrefix}-bind`}>Device binding</label>
        <select id={`${props.idPrefix}-bind`} value={props.deviceBinding} disabled={props.disabled} onChange={(event) => props.onChange({ deviceBinding: event.target.value as "" | "true" | "false" })}>
          <option value="">Use policy default</option>
          <option value="true">Required for this code</option>
          <option value="false">Not required for this code</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${props.idPrefix}-dur`}>Authorization duration (seconds)</label>
        <input id={`${props.idPrefix}-dur`} type="number" min={60} value={props.authorizationDuration} disabled={props.disabled} onChange={(event) => props.onChange({ authorizationDuration: event.target.value })} placeholder="Use policy default" />
      </div>
      <div className="field form-grid-full">
        <label htmlFor={`${props.idPrefix}-notes`}>Notes</label>
        <textarea id={`${props.idPrefix}-notes`} value={props.notes} maxLength={1000} disabled={props.disabled} onChange={(event) => props.onChange({ notes: event.target.value })} />
      </div>
    </div>
  );
}

function metadataPayload(fields: {
  label: string;
  notes: string;
  activationAt: string;
  expiresAt: string;
  maxRedemptions: string;
  deviceBinding: "" | "true" | "false";
  authorizationDuration: string;
}): Record<string, unknown> {
  return {
    label: fields.label.trim(),
    notes: fields.notes.trim(),
    activationAt: toIsoOrNull(fields.activationAt),
    expiresAt: toIsoOrNull(fields.expiresAt),
    maxRedemptions: fields.maxRedemptions.trim() === "" ? null : Number(fields.maxRedemptions),
    deviceBindingRequired: fields.deviceBinding === "" ? null : fields.deviceBinding === "true",
    authorizationDurationSeconds: fields.authorizationDuration.trim() === "" ? null : Number(fields.authorizationDuration),
  };
}

interface MetadataState {
  label: string;
  notes: string;
  activationAt: string;
  expiresAt: string;
  maxRedemptions: string;
  deviceBinding: "" | "true" | "false";
  authorizationDuration: string;
}

const EMPTY_METADATA: MetadataState = {
  label: "",
  notes: "",
  activationAt: "",
  expiresAt: "",
  maxRedemptions: "",
  deviceBinding: "",
  authorizationDuration: "",
};

function CodesContent() {
  const { selectedApplication, selectedApplicationId, environment, request, notify, applicationsLoading } = useConsole();

  const [tab, setTab] = useState<"generate" | "custom">("generate");
  const [generator, setGenerator] = useState<GeneratorOptions>({ ...DEFAULT_GENERATOR_OPTIONS });
  const [count, setCount] = useState("1");
  const [genMeta, setGenMeta] = useState<MetadataState>({ ...EMPTY_METADATA });
  const [customCode, setCustomCode] = useState("");
  const [customCase, setCustomCase] = useState(false);
  const [customMeta, setCustomMeta] = useState<MetadataState>({ ...EMPTY_METADATA });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [result, setResult] = useState<{ plaintexts: string[]; notices: string[]; codes: CodeView[] } | null>(null);

  const [items, setItems] = useState<CodeView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("newest");
  const initialQueryApplied = useRef(false);

  const [revoking, setRevoking] = useState<CodeView | null>(null);
  const [revokeSessions, setRevokeSessions] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [editing, setEditing] = useState<CodeView | null>(null);
  const [editMeta, setEditMeta] = useState<MetadataState>({ ...EMPTY_METADATA });
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  useEffect(() => {
    if (initialQueryApplied.current) return;
    initialQueryApplied.current = true;
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q");
    if (q) {
      setSearch(q);
      setDebouncedSearch(q);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (!selectedApplicationId) return;
      const query = buildQuery({
        environment,
        search: debouncedSearch,
        status: status === "all" ? null : status,
        sort,
        limit: 100,
        cursor,
      });
      return request<Paged<CodeView>>(`/api/v1/admin/applications/${encodeURIComponent(selectedApplicationId)}/codes${query}`);
    },
    [selectedApplicationId, environment, debouncedSearch, status, sort, request]
  );

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setListError(null);
    try {
      const page = await fetchPage(null);
      if (page) {
        setItems(page.items);
        setNextCursor(page.nextCursor);
      }
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Could not load access codes.");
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
      notify(err instanceof Error ? err.message : "Could not load more codes.", "error");
    } finally {
      setLoadingMore(false);
    }
  };

  const validation = useMemo(() => validateGeneratorOptions(generator), [generator]);
  const preview = useMemo(() => previewCode(generator), [generator]);
  const customErrors = useMemo(() => validateCustomCode(customCode, { caseSensitive: customCase }), [customCode, customCase]);

  const updateGenerator = <K extends keyof GeneratorOptions>(key: K, value: GeneratorOptions[K]) => {
    setGenerator((current) => ({ ...current, [key]: value }));
  };

  const submitGenerate = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreateError(null);
    if (!selectedApplication) return;
    if (validation.errors.length > 0) {
      setCreateError(validation.errors.join(" "));
      return;
    }
    const countValue = Number(count);
    if (!Number.isInteger(countValue) || countValue < 1 || countValue > 200) {
      setCreateError("Count must be a whole number from 1 to 200.");
      return;
    }
    setCreating(true);
    try {
      const response = await request<{ codes: CodeView[]; plaintexts: string[]; notices: string[] }>(
        `/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/codes?environment=${environment}`,
        {
          method: "POST",
          body: {
            mode: "generate",
            generator,
            count: countValue,
            ...metadataPayload(genMeta),
          },
        }
      );
      setResult({ plaintexts: response.plaintexts, notices: response.notices, codes: response.codes });
      notify(`${response.codes.length} access code(s) generated. Plaintext values are shown once.`, "success");
      setGenMeta({ ...EMPTY_METADATA });
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not generate access codes.");
    } finally {
      setCreating(false);
    }
  };

  const submitCustom = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreateError(null);
    if (!selectedApplication) return;
    if (!customCode.trim()) {
      setCreateError("Enter a custom access code.");
      return;
    }
    if (customErrors.length > 0) {
      setCreateError(customErrors.join(" "));
      return;
    }
    setCreating(true);
    try {
      const response = await request<{ codes: CodeView[]; plaintexts: string[]; notices: string[] }>(
        `/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/codes?environment=${environment}`,
        {
          method: "POST",
          body: {
            mode: "custom",
            code: customCode.trim(),
            caseSensitive: customCase,
            ...metadataPayload(customMeta),
          },
        }
      );
      setResult({ plaintexts: response.plaintexts, notices: response.notices, codes: response.codes });
      notify("Custom access code created. Its plaintext is shown once.", "success");
      setCustomCode("");
      setCustomMeta({ ...EMPTY_METADATA });
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not create the access code.");
    } finally {
      setCreating(false);
    }
  };

  const copyPlaintexts = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.plaintexts.join("\n"));
      notify("Plaintext codes copied to the clipboard.", "success");
    } catch {
      notify("Could not copy to the clipboard. Select the text and copy it manually.", "error");
    }
  };

  const downloadPlaintexts = () => {
    if (!result) return;
    const content = `${result.plaintexts.join("\n")}\n`;
    downloadText(`app-provision-kit-codes-${environment}-${Date.now()}.txt`, content, "text/plain;charset=utf-8");
  };

  const exportPlaintextCsv = () => {
    if (!result) return;
    const rows = result.plaintexts.map((plaintext, index) => {
      const code = result.codes[index] ?? result.codes.find((item) => item.hint === `…${plaintext.slice(-4)}`);
      return {
        plaintextCode: plaintext,
        id: code?.id ?? "",
        label: code?.label ?? "",
        status: code?.status ?? "",
        createdAt: code?.createdAt ?? "",
        expiresAt: code?.expiresAt ?? "",
        maxRedemptions: code?.maxRedemptions ?? "",
      };
    });
    downloadText(`app-provision-kit-codes-${environment}-${Date.now()}-plaintext.csv`, toCsv(rows, ["plaintextCode", "id", "label", "status", "createdAt", "expiresAt", "maxRedemptions"]), "text/csv;charset=utf-8");
    notify("Plaintext CSV exported. Treat this file as sensitive.", "success");
  };

  const exportPlaintextJson = () => {
    if (!result) return;
    const rows = result.plaintexts.map((plaintext, index) => ({ plaintextCode: plaintext, code: result.codes[index] ?? null }));
    downloadText(`app-provision-kit-codes-${environment}-${Date.now()}-plaintext.json`, JSON.stringify({ exportedAt: new Date().toISOString(), applicationId: selectedApplicationId, environment, warning: "Plaintext access codes. Store securely.", codes: rows }, null, 2), "application/json");
    notify("Plaintext JSON exported. Treat this file as sensitive.", "success");
  };

  const downloadMetadata = async (format: "csv" | "json") => {
    if (!selectedApplicationId) return;
    try {
      const response = await fetch(`/api/v1/admin/apps/${encodeURIComponent(selectedApplicationId)}/codes/export?environment=${environment}&format=${format}`, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error(`Export failed (${response.status}).`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `access-codes-${environment}-metadata.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(`Safe code metadata exported as ${format.toUpperCase()} (no plaintext codes).`, "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Metadata export failed.", "error");
    }
  };

  const toggleDisabled = async (code: CodeView) => {
    if (!selectedApplication) return;
    setTogglingId(code.id);
    try {
      await request(`/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/codes/${encodeURIComponent(code.id)}?environment=${environment}`, {
        method: "PATCH",
        body: { disabled: code.status === "active" },
      });
      notify(code.status === "active" ? "Access code disabled. Existing sessions stay active unless revoked." : "Access code reactivated.", "success");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not update the access code.", "error");
    } finally {
      setTogglingId(null);
    }
  };

  const openEdit = (code: CodeView) => {
    setEditing(code);
    setEditError(null);
    setEditMeta({
      label: code.label,
      notes: code.notes,
      activationAt: toLocalInput(code.activationAt),
      expiresAt: toLocalInput(code.expiresAt),
      maxRedemptions: code.maxRedemptions === null ? "" : String(code.maxRedemptions),
      deviceBinding: code.deviceBindingRequired === null ? "" : code.deviceBindingRequired ? "true" : "false",
      authorizationDuration: code.authorizationDurationSeconds === null ? "" : String(code.authorizationDurationSeconds),
    });
  };

  const submitEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedApplication || !editing) return;
    setEditBusy(true);
    setEditError(null);
    try {
      const payload = metadataPayload(editMeta);
      await request(`/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/codes/${encodeURIComponent(editing.id)}?environment=${environment}`, {
        method: "PATCH",
        body: payload,
      });
      notify("Access code metadata updated.", "success");
      setEditing(null);
      await load();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Could not update the access code.");
    } finally {
      setEditBusy(false);
    }
  };

  const confirmRevoke = async () => {
    if (!selectedApplication || !revoking) return;
    setRevokeBusy(true);
    try {
      const response = await request<{ code: CodeView; revokedSessions: number; alreadyRevoked: boolean }>(
        `/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/codes/${encodeURIComponent(revoking.id)}/revoke?environment=${environment}`,
        { method: "POST", body: { invalidateSessions: revokeSessions } }
      );
      notify(
        `Access code revoked.${response.revokedSessions > 0 ? ` ${response.revokedSessions} session(s) revoked.` : ""}`,
        "success"
      );
      setRevoking(null);
      setRevokeSessions(false);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not revoke the access code.", "error");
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
          description="Register or select an application to generate and manage access codes."
          action={<Link href="/applications" className="btn btn-primary">Go to Applications</Link>}
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Access Codes</h1>
          <p className="page-description">
            Codes for {selectedApplication.name} in {environment}. Only a keyed lookup hash and a salted digest are stored. Plaintext codes appear once after creation.
          </p>
        </div>
        <div className="actions">
          <Link href="/code-templates" className="btn">Templates &amp; universal codes</Link>
          <button type="button" className="btn" onClick={() => void downloadMetadata("csv")} disabled={!selectedApplicationId}>Export metadata CSV</button>
          <button type="button" className="btn" onClick={() => void downloadMetadata("json")} disabled={!selectedApplicationId}>Export metadata JSON</button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>

      {result ? (
        <div className="card" style={{ borderColor: "var(--accent)" }}>
          <div className="card-header">
            <h2 className="card-title">New plaintext access code(s) — shown once</h2>
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={() => void copyPlaintexts()}>Copy all</button>
              <button type="button" className="btn btn-sm" onClick={downloadPlaintexts}>Export .txt</button>
              <button type="button" className="btn btn-sm" onClick={exportPlaintextCsv}>Export CSV</button>
              <button type="button" className="btn btn-sm" onClick={exportPlaintextJson}>Export JSON</button>
              <button type="button" className="btn btn-sm" onClick={() => setResult(null)}>Dismiss</button>
            </div>
          </div>
          <div className="card-body stack">
            {result.notices.map((notice, index) => (
              <div key={index} className="banner banner-warning">{notice}</div>
            ))}
            <textarea readOnly value={result.plaintexts.join("\n")} rows={Math.min(12, Math.max(3, result.plaintexts.length))} aria-label="Plaintext access codes" className="mono" />
            <div className="stack" style={{ gap: 8 }}>
              <h3 className="card-title">QR codes (generated locally in this console)</h3>
              {result.plaintexts.length > 24 ? <p className="field-hint">Showing QR codes for the first 24 codes. All plaintext codes are included in the export buttons above.</p> : null}
              <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
                {result.plaintexts.slice(0, 24).map((plaintext, index) => (
                  <div key={`${plaintext}-${index}`} className="stack" style={{ gap: 4, alignItems: "center" }}>
                    <QrCode text={plaintext} label={`QR code for access code ${index + 1}`} pixelSize={132} />
                    <span className="mono" style={{ fontSize: 12 }}>{plaintext}</span>
                  </div>
                ))}
              </div>
              <p className="field-hint">QR codes are rendered locally from the plaintext value. No code or payload is sent to any external QR service.</p>
            </div>
            <div className="banner banner-error">
              Store these codes in a secure place now. The server cannot recover them: after this panel is dismissed, only digests and hints remain. Exported plaintext CSV, JSON and text files are sensitive: anyone with them can redeem the codes. Metadata exports (safe fields only) are available from the page header.
            </div>
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Create access codes</h2>
        </div>
        <div className="card-body">
          <div className="tabs" role="tablist" aria-label="Code creation method">
            <button type="button" role="tab" className="tab" aria-selected={tab === "generate"} onClick={() => { setTab("generate"); setCreateError(null); }}>
              Generate random codes
            </button>
            <button type="button" role="tab" className="tab" aria-selected={tab === "custom"} onClick={() => { setTab("custom"); setCreateError(null); }}>
              Custom code
            </button>
          </div>

          {createError ? <div className="banner banner-error" role="alert" style={{ marginBottom: 14 }}>{createError}</div> : null}

          {tab === "generate" ? (
            <form onSubmit={submitGenerate} className="stack" noValidate>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="gen-prefix">Prefix</label>
                  <input id="gen-prefix" type="text" value={generator.prefix} maxLength={32} onChange={(event) => updateGenerator("prefix", event.target.value)} disabled={creating} />
                </div>
                <div className="field">
                  <label htmlFor="gen-suffix">Suffix</label>
                  <input id="gen-suffix" type="text" value={generator.suffix} maxLength={32} onChange={(event) => updateGenerator("suffix", event.target.value)} disabled={creating} />
                </div>
                <div className="field">
                  <label htmlFor="gen-length">Random characters</label>
                  <input id="gen-length" type="number" min={4} max={256} value={generator.randomLength} onChange={(event) => updateGenerator("randomLength", Number(event.target.value))} disabled={creating} />
                </div>
                <div className="field">
                  <label htmlFor="gen-group">Group size</label>
                  <input id="gen-group" type="number" min={0} max={64} value={generator.groupSize} onChange={(event) => updateGenerator("groupSize", Number(event.target.value))} disabled={creating} />
                  <span className="field-hint">0 disables grouping.</span>
                </div>
                <div className="field">
                  <label htmlFor="gen-sep">Separator</label>
                  <input id="gen-sep" type="text" value={generator.separator} maxLength={1} onChange={(event) => updateGenerator("separator", event.target.value)} disabled={creating} />
                </div>
                <div className="field">
                  <label htmlFor="gen-count">Number of codes</label>
                  <input id="gen-count" type="number" min={1} max={200} value={count} onChange={(event) => setCount(event.target.value)} disabled={creating} />
                </div>
              </div>

              <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
                <legend className="field-label" style={{ marginBottom: 6 }}>Character sets</legend>
                <div className="inline-options">
                  <label className="checkbox-row">
                    <input type="checkbox" checked={generator.uppercase} onChange={(event) => updateGenerator("uppercase", event.target.checked)} disabled={creating} />
                    Uppercase (A–Z)
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={generator.lowercase} onChange={(event) => updateGenerator("lowercase", event.target.checked)} disabled={creating} />
                    Lowercase (a–z)
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={generator.numbers} onChange={(event) => updateGenerator("numbers", event.target.checked)} disabled={creating} />
                    Numbers (0–9)
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={generator.symbols} onChange={(event) => updateGenerator("symbols", event.target.checked)} disabled={creating} />
                    Symbols
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={generator.excludeAmbiguous} onChange={(event) => updateGenerator("excludeAmbiguous", event.target.checked)} disabled={creating} />
                    Exclude ambiguous characters (0 O o 1 l I | `)
                  </label>
                </div>
              </fieldset>

              <div className="form-grid">
                <div className="field">
                  <label htmlFor="gen-custom-alphabet">Custom alphabet (optional)</label>
                  <input id="gen-custom-alphabet" type="text" value={generator.customAlphabet} onChange={(event) => updateGenerator("customAlphabet", event.target.value)} placeholder="Overrides character sets" disabled={creating} />
                </div>
                <div className="field">
                  <label htmlFor="gen-case">Redemption case sensitivity</label>
                  <div className="inline-options" id="gen-case">
                    <label className="checkbox-row">
                      <input type="checkbox" checked={generator.caseSensitive} onChange={(event) => updateGenerator("caseSensitive", event.target.checked)} disabled={creating} />
                      Codes are case-sensitive (lowercase requires this)
                    </label>
                  </div>
                </div>
              </div>

              <div className="banner banner-info">
                <div><strong>Format preview:</strong> <code>{preview}</code> <span className="cell-muted">(deterministic sample, not a real code)</span></div>
                <div>
                  Length {validation.formattedLength} · Alphabet {validation.alphabet.length} chars · Randomness ≈ {validation.entropyBits} bits
                </div>
                {validation.warnings.map((warning, index) => (
                  <div key={index} style={{ color: "var(--warning)", marginTop: 4 }}>Warning: {warning}</div>
                ))}
                {validation.errors.map((validationError, index) => (
                  <div key={index} style={{ color: "var(--danger)", marginTop: 4 }}>Error: {validationError}</div>
                ))}
              </div>

              <MetadataFields
                idPrefix="gen"
                {...genMeta}
                disabled={creating}
                onChange={(patch) => setGenMeta((current) => ({ ...current, ...patch }))}
              />

              <div className="row">
                <button type="submit" className="btn btn-primary" disabled={creating || validation.errors.length > 0}>
                  {creating ? "Generating…" : `Generate ${count || "?"} code(s)`}
                </button>
                <button type="button" className="btn" onClick={() => { setGenerator({ ...DEFAULT_GENERATOR_OPTIONS }); setCount("1"); }} disabled={creating}>
                  Reset generator
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={submitCustom} className="stack" noValidate>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="custom-code">Access code</label>
                  <input id="custom-code" type="text" className="mono" value={customCode} maxLength={128} onChange={(event) => setCustomCode(event.target.value)} placeholder="YOUR-CUSTOM-CODE-2026" disabled={creating} />
                  <span className="field-hint">10–128 printable ASCII characters, no spaces, at least 4 distinct characters. Must be unique per application and environment.</span>
                </div>
                <div className="field">
                  <label htmlFor="custom-case">Case sensitivity</label>
                  <div className="inline-options" id="custom-case">
                    <label className="checkbox-row">
                      <input type="checkbox" checked={customCase} onChange={(event) => setCustomCase(event.target.checked)} disabled={creating} />
                      Case-sensitive (otherwise uppercase only)
                    </label>
                  </div>
                </div>
              </div>
              {customCode.length > 0 && customErrors.length > 0 ? (
                <div className="banner banner-warning">
                  {customErrors.map((item, index) => <div key={index}>{item}</div>)}
                </div>
              ) : null}
              <MetadataFields
                idPrefix="custom"
                {...customMeta}
                disabled={creating}
                onChange={(patch) => setCustomMeta((current) => ({ ...current, ...patch }))}
              />
              <div className="row">
                <button type="submit" className="btn btn-primary" disabled={creating || !customCode.trim() || customErrors.length > 0}>
                  {creating ? "Creating…" : "Create custom code"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Codes in {environment}</h2>
          <div className="row">
            <input
              type="search"
              aria-label="Search access codes"
              placeholder="Search hint, label, notes, prefix…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              style={{ width: 240 }}
            />
            <select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)} style={{ width: 140 }}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
              <option value="scheduled">Scheduled</option>
              <option value="expired">Expired</option>
              <option value="revoked">Revoked</option>
            </select>
            <select aria-label="Sort codes" value={sort} onChange={(event) => setSort(event.target.value)} style={{ width: 150 }}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="label">By label</option>
              <option value="redemptions">Most redeemed</option>
            </select>
          </div>
        </div>

        {listError ? <div className="card-body"><ErrorNotice message={listError} onRetry={() => void load()} /></div> : null}

        {loading && items.length === 0 ? (
          <LoadingState label="Loading access codes…" />
        ) : items.length === 0 && !listError ? (
          <EmptyState
            title={debouncedSearch || status !== "all" ? "No codes match these filters" : "No access codes yet"}
            description={debouncedSearch || status !== "all" ? "Adjust the search or status filter." : "Generate random codes or create a custom code above."}
          />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Code hint</th>
                  <th>Label / notes</th>
                  <th>Status</th>
                  <th>Redemptions</th>
                  <th>Expiration</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((code) => (
                  <tr key={code.id}>
                    <td>
                      <div className="mono" style={{ fontWeight: 600 }}>{code.hint}</div>
                      <div className="cell-muted mono">{code.id}</div>
                      <div className="cell-muted">{code.source}{code.caseSensitive ? " · case-sensitive" : ""}{code.deviceBindingRequired === null ? "" : code.deviceBindingRequired ? " · device-bound" : " · not device-bound"}</div>
                    </td>
                    <td className="cell-wrap">
                      <div>{code.label || "—"}</div>
                      {code.notes ? <div className="cell-muted">{code.notes}</div> : null}
                    </td>
                    <td>
                      <Badge tone={statusTone(code.effectiveStatus)}>{code.effectiveStatus}</Badge>
                      {code.effectiveStatus !== code.status ? <div className="cell-muted">stored: {code.status}</div> : null}
                    </td>
                    <td>{code.redemptionCount}{code.maxRedemptions !== null ? ` / ${code.maxRedemptions}` : " / ∞"}</td>
                    <td className="cell-muted">{code.expiresAt ? new Date(code.expiresAt).toLocaleString() : "Never"}</td>
                    <td className="cell-muted">{new Date(code.createdAt).toLocaleString()}</td>
                    <td>
                      <div className="row">
                        {code.status !== "revoked" ? (
                          <button type="button" className="btn btn-sm" onClick={() => openEdit(code)}>Edit</button>
                        ) : null}
                        {code.status === "active" || code.status === "disabled" ? (
                          <button type="button" className="btn btn-sm" onClick={() => void toggleDisabled(code)} disabled={togglingId === code.id}>
                            {togglingId === code.id ? "…" : code.status === "active" ? "Disable" : "Reactivate"}
                          </button>
                        ) : null}
                        {code.status !== "revoked" ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-ghost"
                            onClick={() => { setRevoking(code); setRevokeSessions(false); }}
                          >
                            Revoke
                          </button>
                        ) : <span className="cell-muted">Revoked {code.revokedAt ? new Date(code.revokedAt).toLocaleDateString() : ""}</span>}
                      </div>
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
        title="Revoke access code"
        description={
          <>
            Code <code>{revoking?.hint}</code> will be permanently revoked and can no longer be redeemed. This cannot be undone.
          </>
        }
        confirmLabel="Revoke code"
        destructive
        busy={revokeBusy}
        onCancel={() => { if (!revokeBusy) { setRevoking(null); setRevokeSessions(false); } }}
        onConfirm={() => void confirmRevoke()}
      >
        <label className="checkbox-row">
          <input type="checkbox" checked={revokeSessions} onChange={(event) => setRevokeSessions(event.target.checked)} disabled={revokeBusy} />
          Also invalidate sessions established with this code
        </label>
        <p className="field-hint">
          If unchecked, existing sessions stay valid until they expire or are revoked. Offline devices learn about the revocation at their next server contact.
        </p>
      </ConfirmDialog>

      <Modal
        open={editing !== null}
        title={`Edit code ${editing?.hint ?? ""}`}
        onClose={() => { if (!editBusy) setEditing(null); }}
      >
        {editing ? (
          <form onSubmit={submitEdit} className="stack" noValidate>
            {editError ? <div className="banner banner-error" role="alert">{editError}</div> : null}
            <div className="banner banner-info">
              The code value itself cannot be changed. Create a new code if the value is compromised.
            </div>
            <MetadataFields
              idPrefix="edit"
              {...editMeta}
              disabled={editBusy}
              onChange={(patch) => setEditMeta((current) => ({ ...current, ...patch }))}
            />
            <div className="modal-footer" style={{ padding: 0, border: "none" }}>
              <button type="button" className="btn" onClick={() => setEditing(null)} disabled={editBusy}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={editBusy}>{editBusy ? "Saving…" : "Save changes"}</button>
            </div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}

export default function CodesPage() {
  return (
    <AppShell>
      <CodesContent />
    </AppShell>
  );
}
