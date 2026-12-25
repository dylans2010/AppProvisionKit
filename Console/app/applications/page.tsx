"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState, Modal } from "@/components/ui";
import { ENVIRONMENTS, type APEnvironment, type ApplicationView, type PolicyView } from "@/types/contracts";

interface AppFormState {
  name: string;
  bundleIdentifier: string;
  environments: APEnvironment[];
}

const EMPTY_FORM: AppFormState = { name: "", bundleIdentifier: "", environments: [...ENVIRONMENTS] };

function ApplicationsContent() {
  const { applications, applicationsLoading, refreshApplications, request, notify, selectedApplicationId, setSelectedApplicationId, session } = useConsole();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ApplicationView | null>(null);
  const [form, setForm] = useState<AppFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<ApplicationView | null>(null);
  const [details, setDetails] = useState<{ application: ApplicationView; policies: PolicyView[] } | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (app: ApplicationView) => {
    setEditing(app);
    setForm({ name: app.name, bundleIdentifier: app.bundleIdentifier, environments: [...app.environments] });
    setFormError(null);
    setFormOpen(true);
  };

  const toggleEnvironment = (env: APEnvironment) => {
    setForm((current) => ({
      ...current,
      environments: current.environments.includes(env)
        ? current.environments.filter((item) => item !== env)
        : [...current.environments, env],
    }));
  };

  const submitForm = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!form.name.trim()) {
      setFormError("Enter an application name.");
      return;
    }
    if (!form.bundleIdentifier.trim()) {
      setFormError("Enter a bundle identifier.");
      return;
    }
    if (form.environments.length === 0) {
      setFormError("Select at least one environment.");
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const result = await request<{ application: ApplicationView }>(`/api/v1/admin/applications/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: { name: form.name.trim(), bundleIdentifier: form.bundleIdentifier.trim(), environments: form.environments },
        });
        notify(`Updated ${result.application.name}.`, "success");
      } else {
        const result = await request<{ application: ApplicationView }>("/api/v1/admin/applications", {
          method: "POST",
          body: { name: form.name.trim(), bundleIdentifier: form.bundleIdentifier.trim(), environments: form.environments },
        });
        setSelectedApplicationId(result.application.id);
        notify(`Registered ${result.application.name}.`, "success");
      }
      setFormOpen(false);
      await refreshApplications();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save the application.");
    } finally {
      setSaving(false);
    }
  };

  const patchApplication = async (app: ApplicationView, patch: Record<string, unknown>, message: string) => {
    setPageError(null);
    try {
      await request(`/api/v1/admin/applications/${encodeURIComponent(app.id)}`, { method: "PATCH", body: patch });
      notify(message, "success");
      await refreshApplications();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : "Could not update the application.");
    }
  };

  const confirmToggleArchive = async () => {
    if (!confirmArchive) return;
    const app = confirmArchive;
    setConfirmArchive(null);
    await patchApplication(
      app,
      { archived: !app.archived },
      app.archived ? `Restored ${app.name}.` : `Archived ${app.name}.`
    );
  };

  const showDetails = async (app: ApplicationView) => {
    setDetailsLoading(true);
    setPageError(null);
    try {
      const result = await request<{ application: ApplicationView; policies: PolicyView[] }>(`/api/v1/admin/applications/${encodeURIComponent(app.id)}`);
      setDetails(result);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : "Could not load application details.");
    } finally {
      setDetailsLoading(false);
    }
  };

  const serverURL = session?.config.serverUrl || "http://localhost:3000";
  const keyId = session?.config.signingKeyId || "YOUR_KEY_ID";
  const publicKey = session?.config.signingPublicKey || "YOUR_PUBLIC_KEY_BASE64";
  const selectedEnvironment = details?.policies[0]?.environment ?? "production";
  const snippet = details
    ? `import Foundation
import AppProvisionKit

let configuration = APConfiguration(
    applicationID: "${details.application.id}",
    bundleIdentifier: "${details.application.bundleIdentifier}",
    environment: .${selectedEnvironment === "production" ? "production" : selectedEnvironment},
    serverURL: URL(string: "${serverURL}")!,
    trustedSigningKeys: [
        APTrustedSigningKey(
            keyID: "${keyId}",
            publicKeyBase64: "${publicKey}"
        )
    ],
    appVersion: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String,
    buildNumber: Bundle.main.infoDictionary?["CFBundleVersion"] as? String,
    allowsInsecureHTTP: ${serverURL.startsWith("http://") ? "true" : "false"} // development only
)

let manager = APProvisionManager(configuration: configuration)
let state = await manager.initialize()`
    : "";

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Applications</h1>
          <p className="page-description">
            Register applications, assign a bundle identifier, choose environments, and enable or disable provisioning. Policy data, codes, devices and sessions are isolated per application and environment.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void refreshApplications()} disabled={applicationsLoading}>
            Refresh
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            Register application
          </button>
        </div>
      </div>

      {pageError ? <ErrorNotice message={pageError} /> : null}

      {applicationsLoading && applications.length === 0 ? (
        <LoadingState label="Loading applications…" />
      ) : applications.length === 0 ? (
        <div className="card">
          <EmptyState
            title="No applications registered"
            description="Register your first application to create its environments and default access policies in Vercel Blob."
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                Register application
              </button>
            }
          />
        </div>
      ) : (
        <div className="card">
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Application</th>
                  <th>Bundle identifier</th>
                  <th>Environments</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {applications.map((app) => (
                  <tr key={app.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{app.name}</div>
                      <div className="cell-muted mono">{app.id}</div>
                      {selectedApplicationId === app.id ? <Badge tone="accent">Selected</Badge> : null}
                    </td>
                    <td className="mono cell-wrap">{app.bundleIdentifier}</td>
                    <td>{app.environments.join(", ")}</td>
                    <td>
                      <div className="row">
                        {app.archived ? <Badge tone="neutral">Archived</Badge> : <Badge tone="success">Active</Badge>}
                        <Badge tone={app.provisioningEnabled ? "accent" : "warning"}>
                          {app.provisioningEnabled ? "Provisioning on" : "Provisioning off"}
                        </Badge>
                      </div>
                    </td>
                    <td className="cell-muted">{new Date(app.updatedAt).toLocaleString()}</td>
                    <td>
                      <div className="row">
                        <button type="button" className="btn btn-sm" onClick={() => setSelectedApplicationId(app.id)}>
                          Select
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => openEdit(app)}>Edit</button>
                        <button type="button" className="btn btn-sm" onClick={() => void showDetails(app)} disabled={detailsLoading}>
                          Integration
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void patchApplication(app, { provisioningEnabled: !app.provisioningEnabled }, app.provisioningEnabled ? "Provisioning disabled." : "Provisioning enabled.")}
                        >
                          {app.provisioningEnabled ? "Disable" : "Enable"}
                        </button>
                        <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => setConfirmArchive(app)}>
                          {app.archived ? "Restore" : "Archive"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={formOpen} title={editing ? `Edit ${editing.name}` : "Register application"} onClose={() => setFormOpen(false)}>
        <form onSubmit={submitForm} className="stack" noValidate>
          {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
          <div className="field">
            <label htmlFor="app-name">Application name</label>
            <input id="app-name" type="text" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} maxLength={80} disabled={saving} autoFocus />
          </div>
          <div className="field">
            <label htmlFor="app-bundle">Bundle identifier</label>
            <input id="app-bundle" type="text" value={form.bundleIdentifier} onChange={(event) => setForm({ ...form, bundleIdentifier: event.target.value })} placeholder="com.example.app" maxLength={200} disabled={saving} />
            <span className="field-hint">The SDK sends this identifier with requests. It is not proof of application authenticity.</span>
          </div>
          <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
            <legend className="field-label" style={{ marginBottom: 6 }}>Supported environments</legend>
            <div className="inline-options">
              {ENVIRONMENTS.map((env) => (
                <label key={env} className="checkbox-row">
                  <input type="checkbox" checked={form.environments.includes(env)} onChange={() => toggleEnvironment(env)} disabled={saving} />
                  {env}
                </label>
              ))}
            </div>
            <span className="field-hint">Removing an environment hides it from new SDK calls; existing stored records remain in Blob.</span>
          </fieldset>
          {!editing ? (
            <div className="banner banner-info">
              A unique application identifier is generated on the server. Each selected environment starts with an access-code-required policy at revision 1.
            </div>
          ) : null}
          <div className="modal-footer" style={{ padding: 0, border: "none" }}>
            <button type="button" className="btn" onClick={() => setFormOpen(false)} disabled={saving}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Register application"}</button>
          </div>
        </form>
      </Modal>

      <Modal open={details !== null} title="Integration instructions" wide onClose={() => setDetails(null)}>
        {details ? (
          <div className="stack">
            <dl className="kv">
              <dt>Application ID</dt>
              <dd className="mono">{details.application.id}</dd>
              <dt>Bundle identifier</dt>
              <dd className="mono">{details.application.bundleIdentifier}</dd>
              <dt>Policies</dt>
              <dd>
                {details.policies.length === 0
                  ? "No policies found."
                  : details.policies.map((policy) => (
                      <div key={policy.environment}>
                        <strong>{policy.environment}</strong>: {policy.mode} · revision {policy.revision} · generation {policy.authorizationGeneration}
                      </div>
                    ))}
              </dd>
            </dl>
            <div>
              <div className="field-label" style={{ marginBottom: 6 }}>Swift configuration</div>
              <pre className="code-block">{snippet}</pre>
            </div>
            <div className="banner banner-warning">
              Client-side checks cannot stop a modified binary. Gate your root content, background work and sensitive requests on <code>accessState.allowsAccess</code>, and protect backend resources on your server.
            </div>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirmArchive !== null}
        title={confirmArchive?.archived ? "Restore application" : "Archive application"}
        description={
          confirmArchive?.archived
            ? "Restoring makes the application usable again. Existing records remain unchanged."
            : "Archived applications are rejected by the public API. Existing codes, devices and sessions remain stored but cannot be used until the application is restored."
        }
        confirmLabel={confirmArchive?.archived ? "Restore" : "Archive"}
        destructive={!confirmArchive?.archived}
        onCancel={() => setConfirmArchive(null)}
        onConfirm={() => void confirmToggleArchive()}
      />
    </div>
  );
}

export default function ApplicationsPage() {
  return (
    <AppShell>
      <ApplicationsContent />
    </AppShell>
  );
}
