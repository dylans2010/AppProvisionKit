import { buildQuery } from "@/lib/client/api";
import type { AdminSessionView } from "@/types/contracts";

/** Builds an app-scoped admin API path. */
export function appUrl(applicationId: string, resource: string, environment?: string | null, extra?: Record<string, string | number | null | undefined>): string {
  const query = buildQuery({ environment: environment ?? undefined, ...(extra ?? {}) });
  return `/api/v1/admin/apps/${encodeURIComponent(applicationId)}/${resource}${query}`;
}

/** Builds a system-scoped admin API path. */
export function sysUrl(resource: string, query?: Record<string, string | number | null | undefined>): string {
  return `/api/v1/admin/system/${resource}${query ? buildQuery(query) : ""}`;
}

export function formatDateTime(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function formatDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString();
}

/** Converts an ISO timestamp to a value for <input type="datetime-local">. */
export function toLocalInput(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Converts a datetime-local input value to an ISO timestamp, or null when empty/invalid. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function canWrite(session: AdminSessionView | null): boolean {
  return Boolean(session) && (session?.role ?? "viewer") !== "viewer";
}

export function roleLabel(session: AdminSessionView | null): string {
  if (!session?.authenticated) return "signed out";
  return session.role ?? "viewer";
}

export function messageOf(error: unknown, fallback = "The request failed."): string {
  return error instanceof Error ? error.message : fallback;
}

/** Triggers a browser download for generated text content (for example CSV exports). */
export function downloadText(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  const cell = (value: unknown): string => {
    const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((column) => cell(row[column])).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** Appends a text value to an array field held in form state. */
export function splitTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value !== "string") return [];
  return value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function copyToClipboard(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
