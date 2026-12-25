"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { AdminSessionView } from "@/types/contracts";

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {description ? <p className="page-description">{description}</p> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </div>
  );
}

export function ReadOnlyBanner({ session }: { session: AdminSessionView | null }) {
  if (!session?.authenticated || (session.role ?? "viewer") !== "viewer") return null;
  return (
    <div className="banner banner-info" role="note">
      Your role is <strong>viewer</strong> (read-only). Management actions are disabled. Ask an owner to change your role if you need write access.
    </div>
  );
}

export function NoApplicationCard() {
  return (
    <div className="card">
      <div className="empty-state">
        <h3>No application selected</h3>
        <p>Register an application first, or select one in the sidebar.</p>
        <div style={{ marginTop: 14 }}>
          <Link href="/applications" className="btn btn-primary">Go to Applications</Link>
        </div>
      </div>
    </div>
  );
}

export function SectionCard({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">{title}</h2>
          {description ? <p className="page-description" style={{ marginBottom: 0 }}>{description}</p> : null}
        </div>
        {actions ? <div className="row">{actions}</div> : null}
      </div>
      <div className="card-body stack">{children}</div>
    </div>
  );
}

export function keyValueRows(entries: { label: string; value: ReactNode }[]) {
  return entries.map((entry) => (
    <div key={entry.label} style={{ display: "contents" }}>
      <dt>{entry.label}</dt>
      <dd className="cell-wrap">{entry.value}</dd>
    </div>
  ));
}
