"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ConfirmDialog, EmptyState, ErrorNotice, LoadingState, Modal } from "./ui";
import { useConsole } from "./Providers";
import { canWrite, formatDateTime, fromLocalInput, messageOf, splitTags, toLocalInput } from "@/lib/client/console";

export type ResourceItem = Record<string, unknown>;
export type FieldType = "text" | "textarea" | "number" | "checkbox" | "select" | "datetime" | "json" | "tags" | "multiselect" | "password";

export interface FieldDef {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  options?: { value: string; label: string }[];
  nullable?: boolean;
  rows?: number;
  defaultValue?: unknown;
}

export interface ColumnDef {
  key: string;
  label: string;
  render?: (item: ResourceItem) => ReactNode;
}

export interface RowActionDef {
  label: string;
  confirm?: string;
  tone?: "danger";
  show?: (item: ResourceItem) => boolean;
  run: (item: ResourceItem) => Promise<unknown>;
}

export interface ResourceManagerProps {
  title?: string;
  description?: string;
  listPath: string;
  listKey: string;
  itemPath?: (item: ResourceItem) => string;
  createPath?: string;
  updateMethod?: "PATCH" | "PUT" | "POST";
  fields: FieldDef[];
  createFields?: string[];
  editFields?: string[];
  columns: ColumnDef[];
  fromItem?: (item: ResourceItem) => Record<string, unknown>;
  toPayload?: (values: Record<string, unknown>, mode: "create" | "edit") => Record<string, unknown>;
  rowActions?: RowActionDef[];
  canCreate?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  createLabel?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  onChanged?: () => void;
  refreshKey?: number;
  children?: ReactNode;
}

export function getPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const part of path.split(".")) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    const next = current[part];
    if (next === null || next === undefined || typeof next !== "object" || Array.isArray(next)) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

export function initialFormValues(
  fields: FieldDef[],
  raw: (name: string) => unknown
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const value = raw(field.name);
    switch (field.type) {
      case "checkbox":
        values[field.name] = Boolean(value);
        break;
      case "multiselect":
        values[field.name] = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
        break;
      case "json":
        values[field.name] = value === undefined || value === null ? "" : JSON.stringify(value, null, 2);
        break;
      case "datetime":
        values[field.name] = toLocalInput(value);
        break;
      case "tags":
        values[field.name] = Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : "";
        break;
      default:
        values[field.name] = value === null || value === undefined ? "" : String(value);
    }
  }
  return values;
}

export function buildPayload(fields: FieldDef[], values: Record<string, unknown>, mode: "create" | "edit"): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.name];
    switch (field.type) {
      case "checkbox":
        if (mode === "create" || raw !== undefined) setPath(payload, field.name, Boolean(raw));
        break;
      case "number": {
        const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
        if (text === "") {
          if (field.required) throw new Error(`${field.label} is required.`);
          if (field.nullable) setPath(payload, field.name, null);
          break;
        }
        const numeric = Number(text);
        if (!Number.isFinite(numeric)) throw new Error(`${field.label} must be a number.`);
        setPath(payload, field.name, numeric);
        break;
      }
      case "json": {
        const text = typeof raw === "string" ? raw.trim() : "";
        if (text === "") {
          if (field.nullable) setPath(payload, field.name, null);
          break;
        }
        try {
          setPath(payload, field.name, JSON.parse(text));
        } catch {
          throw new Error(`${field.label} is not valid JSON.`);
        }
        break;
      }
      case "tags":
        setPath(payload, field.name, splitTags(raw));
        break;
      case "multiselect":
        setPath(payload, field.name, Array.isArray(raw) ? raw : []);
        break;
      case "datetime": {
        const text = typeof raw === "string" ? raw.trim() : "";
        if (text === "") {
          if (field.nullable) setPath(payload, field.name, null);
          else if (field.required) throw new Error(`${field.label} is required.`);
          break;
        }
        const iso = fromLocalInput(text);
        if (!iso) throw new Error(`${field.label} is not a valid date and time.`);
        setPath(payload, field.name, iso);
        break;
      }
      default: {
        const text = typeof raw === "string" ? raw : raw === null || raw === undefined ? "" : String(raw);
        if (text.trim() === "") {
          if (field.required) throw new Error(`${field.label} is required.`);
          if (field.nullable) setPath(payload, field.name, null);
          else if (field.type === "textarea" && mode === "edit") setPath(payload, field.name, "");
          break;
        }
        setPath(payload, field.name, text);
      }
    }
  }
  return payload;
}

function defaultValue(field: FieldDef): unknown {
  if (field.defaultValue !== undefined) return field.defaultValue;
  switch (field.type) {
    case "checkbox":
      return false;
    case "multiselect":
      return [];
    case "select":
      return field.options?.[0]?.value ?? "";
    default:
      return "";
  }
}

function FieldControl({
  field,
  idPrefix,
  value,
  disabled,
  onChange,
}: {
  field: FieldDef;
  idPrefix: string;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  const id = `${idPrefix}-${field.name.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const labelled = field.type !== "checkbox";
  return (
    <div className={`field${field.type === "checkbox" ? " checkbox-row" : ""}`} style={field.type === "textarea" || field.type === "json" ? { gridColumn: "1 / -1" } : undefined}>
      {field.type === "checkbox" ? (
        <>
          <input id={id} type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
          <label htmlFor={id}>{field.label}</label>
        </>
      ) : (
        labelled ? <label htmlFor={id}>{field.label}{field.required ? " *" : ""}</label> : null
      )}
      {field.type === "textarea" || field.type === "json" ? (
        <textarea
          id={id}
          rows={field.rows ?? (field.type === "json" ? 5 : 3)}
          value={typeof value === "string" ? value : ""}
          placeholder={field.placeholder}
          disabled={disabled}
          spellCheck={field.type === "json" ? false : undefined}
          className={field.type === "json" ? "mono" : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : field.type === "select" ? (
        <select id={id} value={typeof value === "string" ? value : ""} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          {field.nullable || !field.required ? <option value="">—</option> : null}
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      ) : field.type === "multiselect" ? (
        <div id={id} role="group" aria-label={field.label} className="inline-options" style={{ flexWrap: "wrap", gap: 12 }}>
          {(field.options ?? []).map((option) => {
            const selected = Array.isArray(value) ? (value as string[]) : [];
            return (
              <label key={option.value} className="checkbox-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={selected.includes(option.value)}
                  disabled={disabled}
                  onChange={(event) => {
                    const next = event.target.checked ? [...selected, option.value] : selected.filter((item) => item !== option.value);
                    onChange(next);
                  }}
                />
                {option.label}
              </label>
            );
          })}
        </div>
      ) : (
        <input
          id={id}
          type={field.type === "datetime" ? "datetime-local" : field.type === "password" ? "password" : field.type === "number" ? "number" : "text"}
          value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
          placeholder={field.placeholder}
          disabled={disabled}
          autoComplete={field.type === "password" ? "off" : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.hint ? <span className="field-hint">{field.hint}</span> : null}
    </div>
  );
}

function displayValue(value: unknown): ReactNode {
  if (value === null || value === undefined || value === "") return <span className="cell-muted">—</span>;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.length === 0 ? <span className="cell-muted">—</span> : value.map((item) => (typeof item === "object" ? JSON.stringify(item) : String(item))).join(", ");
  if (typeof value === "object") {
    const text = JSON.stringify(value);
    return <span className="mono">{text.length > 90 ? `${text.slice(0, 90)}…` : text}</span>;
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return formatDateTime(value);
  const text = String(value);
  return text.length > 100 ? `${text.slice(0, 100)}…` : text;
}

export function ResourceManager(props: ResourceManagerProps) {
  const { request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [items, setItems] = useState<ResourceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createValues, setCreateValues] = useState<Record<string, unknown>>({});
  const [editItem, setEditItem] = useState<ResourceItem | null>(null);
  const [editValues, setEditValues] = useState<Record<string, unknown>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteItem, setDeleteItem] = useState<ResourceItem | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ action: RowActionDef; item: ResourceItem } | null>(null);

  const createFields = useMemo(() => {
    const names = props.createFields;
    return names ? props.fields.filter((field) => names.includes(field.name)) : props.fields;
  }, [props.fields, props.createFields]);
  const editFields = useMemo(() => {
    const names = props.editFields;
    return names ? props.fields.filter((field) => names.includes(field.name)) : props.fields;
  }, [props.fields, props.editFields]);

  const load = useCallback(async () => {
    if (!props.listPath) return;
    setLoading(true);
    setError(null);
    try {
      const data = await request<Record<string, unknown>>(props.listPath);
      const raw = data[props.listKey];
      setItems(Array.isArray(raw) ? (raw as ResourceItem[]) : []);
    } catch (err) {
      setError(messageOf(err, "Could not load records."));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [request, props.listPath, props.listKey]);

  useEffect(() => {
    void load();
  }, [load, props.refreshKey]);

  const openCreate = () => {
    const values: Record<string, unknown> = {};
    for (const field of createFields) values[field.name] = defaultValue(field);
    setCreateValues(values);
    setFormError(null);
    setCreateOpen(true);
  };

  const openEdit = (item: ResourceItem) => {
    const mapped = props.fromItem ? props.fromItem(item) : item;
    const values: Record<string, unknown> = {};
    for (const field of editFields) values[field.name] = getPath(mapped, field.name);
    setEditValues(initialFormValues(editFields, (name) => values[name]));
    setFormError(null);
    setEditItem(item);
  };

  const createPath = props.createPath ?? props.listPath;
  const itemPath = props.itemPath ?? ((item: ResourceItem) => `${props.listPath.replace(/\/$/, "")}/${encodeURIComponent(String(item.id ?? ""))}`);

  const submitCreate = async () => {
    setFormError(null);
    setBusy(true);
    try {
      const built = buildPayload(createFields, createValues, "create");
      const payload = props.toPayload ? props.toPayload(built, "create") : built;
      await request(createPath, { method: "POST", body: payload });
      notify(`${props.title ?? "Record"} created.`, "success");
      setCreateOpen(false);
      await load();
      props.onChanged?.();
    } catch (err) {
      setFormError(messageOf(err, "Could not create the record."));
    } finally {
      setBusy(false);
    }
  };

  const submitEdit = async () => {
    if (!editItem) return;
    setFormError(null);
    setBusy(true);
    try {
      const built = buildPayload(editFields, editValues, "edit");
      const payload = props.toPayload ? props.toPayload(built, "edit") : built;
      await request(itemPath(editItem), { method: props.updateMethod ?? "PATCH", body: payload });
      notify("Changes saved.", "success");
      setEditItem(null);
      await load();
      props.onChanged?.();
    } catch (err) {
      setFormError(messageOf(err, "Could not save the changes."));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteItem) return;
    setBusy(true);
    try {
      await request(itemPath(deleteItem), { method: "DELETE" });
      notify("Record deleted.", "success");
      setDeleteItem(null);
      await load();
      props.onChanged?.();
    } catch (err) {
      notify(messageOf(err, "Could not delete the record."), "error");
    } finally {
      setBusy(false);
    }
  };

  const runRowAction = async (action: RowActionDef, item: ResourceItem) => {
    setBusy(true);
    try {
      await action.run(item);
      notify(`${action.label} completed.`, "success");
      await load();
      props.onChanged?.();
    } catch (err) {
      notify(messageOf(err, `${action.label} failed.`), "error");
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  };

  const triggerRowAction = (action: RowActionDef, item: ResourceItem) => {
    if (action.confirm) setConfirmAction({ action, item });
    else void runRowAction(action, item);
  };

  const allowCreate = (props.canCreate ?? true) && writable;
  const allowEdit = (props.canEdit ?? true) && writable;
  const allowDelete = (props.canDelete ?? true) && writable;
  const showActions = allowEdit || allowDelete || Boolean(props.rowActions?.length);

  if (!props.listPath) {
    return (
      <div className="card">
        <EmptyState title="No application selected" description="Register or select an application to manage this resource." />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">{props.title ?? "Records"}</h2>
            {props.description ? <p className="page-description" style={{ marginBottom: 0 }}>{props.description}</p> : null}
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Refresh</button>
            {allowCreate ? (
              <button type="button" className="btn btn-sm btn-primary" onClick={openCreate}>{props.createLabel ?? "Create"}</button>
            ) : null}
          </div>
        </div>
        {!writable ? <div className="banner banner-info" style={{ margin: "0 16px 12px" }}>Your role is read-only. Management actions are disabled.</div> : null}
        {error ? <div style={{ padding: 16 }}><ErrorNotice message={error} onRetry={() => void load()} /></div> : null}
        {loading && items.length === 0 ? (
          <LoadingState label="Loading records…" />
        ) : items.length === 0 && !error ? (
          <EmptyState title={props.emptyTitle ?? "No records yet"} description={props.emptyDescription ?? "Create the first record to get started."} />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  {props.columns.map((column) => <th key={column.key}>{column.label}</th>)}
                  {showActions ? <th>Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {items.map((item, rowIndex) => (
                  <tr key={String(item.id ?? item.key ?? rowIndex)}>
                    {props.columns.map((column) => (
                      <td key={column.key} className="cell-wrap">
                        {column.render ? column.render(item) : displayValue(getPath(item, column.key))}
                      </td>
                    ))}
                    {showActions ? (
                      <td>
                        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          {allowEdit ? (
                            <button type="button" className="btn btn-sm" onClick={() => openEdit(item)} disabled={busy}>Edit</button>
                          ) : null}
                          {(props.rowActions ?? []).filter((action) => !action.show || action.show(item)).map((action) => (
                            <button
                              key={action.label}
                              type="button"
                              className={`btn btn-sm${action.tone === "danger" ? " btn-danger-ghost" : ""}`}
                              onClick={() => triggerRowAction(action, item)}
                              disabled={busy || !writable}
                            >
                              {action.label}
                            </button>
                          ))}
                          {allowDelete ? (
                            <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setDeleteItem(item)} disabled={busy}>Delete</button>
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {props.children}

      <Modal open={createOpen} title={`Create ${props.title ?? "record"}`} wide onClose={() => { if (!busy) setCreateOpen(false); }}>
        <div className="stack">
          {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
          <div className="form-grid">
            {createFields.map((field) => (
              <FieldControl
                key={field.name}
                field={field}
                idPrefix="create"
                value={createValues[field.name]}
                disabled={busy}
                onChange={(value) => setCreateValues((current) => ({ ...current, [field.name]: value }))}
              />
            ))}
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={() => void submitCreate()} disabled={busy}>{busy ? "Saving…" : "Create"}</button>
          </div>
        </div>
      </Modal>

      <Modal open={editItem !== null} title="Edit record" wide onClose={() => { if (!busy) setEditItem(null); }}>
        <div className="stack">
          {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
          <div className="form-grid">
            {editFields.map((field) => (
              <FieldControl
                key={field.name}
                field={field}
                idPrefix="edit"
                value={editValues[field.name]}
                disabled={busy}
                onChange={(value) => setEditValues((current) => ({ ...current, [field.name]: value }))}
              />
            ))}
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setEditItem(null)} disabled={busy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={() => void submitEdit()} disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteItem !== null}
        title="Delete record"
        description="This permanently removes the record from your Blob store. References to it may stop resolving."
        confirmLabel="Delete"
        destructive
        busy={busy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteItem(null)}
      />
      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction ? `${confirmAction.action.label}?` : ""}
        description={confirmAction?.action.confirm}
        confirmLabel={confirmAction?.action.label ?? "Confirm"}
        destructive={confirmAction?.action.tone === "danger"}
        busy={busy}
        onConfirm={() => { if (confirmAction) void runRowAction(confirmAction.action, confirmAction.item); }}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
