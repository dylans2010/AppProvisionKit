"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, ErrorNotice, LoadingState } from "@/components/ui";
import { canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface VercelConnectionView {
  connected: boolean;
  authMethod: "oauth" | "token" | null;
  status: "disconnected" | "connected" | "invalid" | "error";
  account: { id: string; username: string; email: string | null; name: string | null } | null;
  scope: { type: "personal" | "team"; id: string | null; slug: string; name: string } | null;
  project: { id: string; name: string } | null;
  blobStore: { id: string; name: string; region: string | null; access: string | null } | null;
  tokenFingerprint: string | null;
  lastValidatedAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  updatedAt: string | null;
  oauthAvailable: boolean;
  blobTokenConfigured: boolean;
}

interface Team {
  id: string;
  slug: string;
  name: string;
}

interface ProjectRow {
  id: string;
  name: string;
}

interface StoreRow {
  id: string;
  name: string;
  region?: string | null;
  access?: string | null;
}

function statusTone(status: string): "success" | "danger" | "warning" | "neutral" {
  if (status === "connected") return "success";
  if (status === "invalid" || status === "error") return "danger";
  if (status === "disconnected") return "neutral";
  return "warning";
}

function VercelContent() {
  const { request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [connection, setConnection] = useState<VercelConnectionView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [callbackBanner, setCallbackBanner] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [scopes, setScopes] = useState<{ personal: { type: "personal"; id: string | null; slug: string; name: string }; teams: Team[] } | null>(null);
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [projectName, setProjectName] = useState("");
  const [projectConfirm, setProjectConfirm] = useState(false);
  const [stores, setStores] = useState<StoreRow[] | null>(null);
  const [storeForm, setStoreForm] = useState({ name: "", region: "", connectProject: true, confirm: false });
  const [tokenStatus, setTokenStatus] = useState<{ hasBlobToken: boolean; projectId: string | null } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel"));
      setConnection(data.connection);
    } catch (err) {
      setError(messageOf(err, "Could not load the Vercel connection."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
    try {
      const params = new URLSearchParams(window.location.search);
      const result = params.get("vercel");
      if (result === "connected") setCallbackBanner({ tone: "success", message: "Vercel account connected through OAuth. Select a scope, project and Blob store below." });
      else if (result === "error") setCallbackBanner({ tone: "error", message: params.get("message") || "Vercel OAuth failed." });
      if (result) window.history.replaceState({}, "", "/settings/vercel");
    } catch {
      // Ignore URL parsing issues.
    }
  }, [load]);

  const run = async (label: string, action: () => Promise<void>) => {
    if (!writable) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
      if (label) notify(label, "success");
    } catch (err) {
      setActionError(messageOf(err, "The Vercel request failed."));
    } finally {
      setBusy(false);
    }
  };

  const applyConnection = (view: VercelConnectionView) => setConnection(view);

  const connectToken = () => run("Vercel access token connected. Credentials are stored encrypted on the server.", async () => {
    if (!tokenInput.trim()) throw new Error("Enter a Vercel access token.");
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/connect"), { method: "POST", body: { token: tokenInput.trim() } });
    applyConnection(data.connection);
    setTokenInput("");
  });

  const startOAuth = () => run("", async () => {
    const data = await request<{ authorizeUrl: string; stateExpiresAt: string }>(sysUrl("vercel/oauth/start"), { method: "POST", body: {} });
    window.location.href = data.authorizeUrl;
  });

  const disconnect = () => run("Vercel account disconnected and stored token removed.", async () => {
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/disconnect"), { method: "POST", body: {} });
    applyConnection(data.connection);
    setConfirmDisconnect(false);
    setScopes(null);
    setProjects(null);
    setStores(null);
    setTokenStatus(null);
  });

  const validate = () => run("Vercel credentials validated.", async () => {
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/validate"), { method: "POST", body: {} });
    applyConnection(data.connection);
  });

  const loadTokenStatus = () => run("", async () => {
    setTokenStatus(await request<{ hasBlobToken: boolean; projectId: string | null }>(sysUrl("vercel/token-status")));
  });

  const loadScopes = () => run("", async () => {
    setScopes(await request<{ personal: { type: "personal"; id: string | null; slug: string; name: string }; teams: Team[] }>(sysUrl("vercel/scopes")));
  });

  const selectScope = (scope: { type: "personal" | "team"; id: string | null; slug: string; name: string }) => run("Scope selected.", async () => {
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/scope"), { method: "POST", body: scope });
    applyConnection(data.connection);
    setProjects(null);
    setStores(null);
  });

  const loadProjects = () => run("", async () => {
    const data = await request<{ projects: ProjectRow[] }>(sysUrl("vercel/projects"));
    setProjects(data.projects ?? []);
  });

  const createProject = () => run("Vercel project created and selected.", async () => {
    if (!projectName.trim()) throw new Error("Enter a project name.");
    if (!projectConfirm) throw new Error("Check the confirmation box to create a project in your Vercel account.");
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/projects/create"), { method: "POST", body: { name: projectName.trim(), confirm: true } });
    applyConnection(data.connection);
    setProjectName("");
    setProjectConfirm(false);
  });

  const selectProject = (project: ProjectRow) => run("Project selected.", async () => {
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/projects/select"), { method: "POST", body: { id: project.id, name: project.name } });
    applyConnection(data.connection);
  });

  const loadStores = () => run("", async () => {
    const data = await request<{ stores: StoreRow[] }>(sysUrl("vercel/stores"));
    setStores(data.stores ?? []);
  });

  const createStore = () => run("Private Blob store created and selected.", async () => {
    if (!storeForm.name.trim()) throw new Error("Enter a store name.");
    if (!storeForm.confirm) throw new Error("Check the confirmation box to create a private Blob store in your Vercel account.");
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/stores/create"), {
      method: "POST",
      body: { name: storeForm.name.trim(), region: storeForm.region.trim() || null, connectProject: storeForm.connectProject, confirm: true },
    });
    applyConnection(data.connection);
    setStoreForm({ name: "", region: "", connectProject: true, confirm: false });
  });

  const selectStore = (store: StoreRow) => run("Blob store selected.", async () => {
    const data = await request<{ connection: VercelConnectionView }>(sysUrl("vercel/stores/select"), { method: "POST", body: { id: store.id } });
    applyConnection(data.connection);
  });

  if (loading && !connection) return <LoadingState label="Loading Vercel connection…" />;

  return (
    <div className="stack">
      <div className="banner banner-info">
        AppProvisionKit never uses a Vercel account owned by its creator and never hardcodes projects, Blob URLs or backend endpoints. Connect your own Vercel account here (OAuth through your own Vercel integration, or a manual access token). The access token is encrypted with AES-256-GCM on the server and is never returned to browser JavaScript or the Swift package. Creating projects and Blob stores requires explicit confirmation and happens in your account only.
      </div>
      {callbackBanner ? <div className={`banner banner-${callbackBanner.tone}`} role="status">{callbackBanner.message}</div> : null}
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {actionError ? <div className="banner banner-error" role="alert">{actionError}</div> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only. Connection changes require the admin role.</div> : null}

      <SectionCard
        title="Vercel connection"
        description="Status of the server-side connection to your Vercel account."
        actions={<button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>Refresh</button>}
      >
        {connection ? (
          <dl className="kv">
            <dt>Status</dt><dd><Badge tone={statusTone(connection.status)}>{connection.status}</Badge>{connection.connected ? <span className="cell-muted"> · {connection.authMethod === "oauth" ? "OAuth" : "access token"}</span> : null}</dd>
            <dt>Account</dt><dd>{connection.account ? `${connection.account.username}${connection.account.email ? ` (${connection.account.email})` : ""} · ID ${connection.account.id}` : "—"}</dd>
            <dt>Scope</dt><dd>{connection.scope ? `${connection.scope.type === "team" ? "Team" : "Personal"}: ${connection.scope.name} (${connection.scope.slug})` : "Not selected"}</dd>
            <dt>Project</dt><dd>{connection.project ? `${connection.project.name} (${connection.project.id})` : "Not selected"}</dd>
            <dt>Blob store</dt><dd>{connection.blobStore ? `${connection.blobStore.name} · ${connection.blobStore.id} · ${connection.blobStore.region ?? "unknown region"} · access: ${connection.blobStore.access ?? "unknown"}` : "Not selected"}</dd>
            <dt>Token fingerprint</dt><dd className="mono">{connection.tokenFingerprint ?? "—"}</dd>
            <dt>Last validated</dt><dd>{formatDateTime(connection.lastValidatedAt)}</dd>
            <dt>Connected at</dt><dd>{formatDateTime(connection.connectedAt)}</dd>
            <dt>Last error</dt><dd className="cell-wrap">{connection.lastError ?? "—"}</dd>
            <dt>Server BLOB_READ_WRITE_TOKEN</dt><dd><Badge tone={connection.blobTokenConfigured ? "success" : "warning"}>{connection.blobTokenConfigured ? "configured in server environment" : "not configured in server environment"}</Badge></dd>
          </dl>
        ) : null}
        <div className="row" style={{ flexWrap: "wrap" }}>
          {connection?.connected ? (
            <>
              <button type="button" className="btn" onClick={() => void validate()} disabled={busy || !writable}>Validate credentials</button>
              <button type="button" className="btn" onClick={() => void loadTokenStatus()} disabled={busy}>Check project Blob token</button>
              <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmDisconnect(true)} disabled={busy || !writable}>Disconnect…</button>
            </>
          ) : null}
        </div>
        {tokenStatus ? (
          <div className={`banner ${tokenStatus.hasBlobToken ? "banner-success" : "banner-warning"}`}>
            {tokenStatus.projectId ? `Project ${tokenStatus.projectId}: ` : ""}{tokenStatus.hasBlobToken ? "a Blob read/write token environment variable exists on the project. Copy its value from Vercel into BLOB_READ_WRITE_TOKEN in Console/.env.local and restart." : "No Blob token environment variable was found on the selected project. Create a private Blob store and connect it to the project, or read the token from the store's Vercel page."}
          </div>
        ) : null}
      </SectionCard>

      <div className="form-grid">
        <SectionCard title="Connect with OAuth" description={connection?.oauthAvailable ? "Uses your own Vercel integration (AP_VERCEL_CLIENT_ID and AP_VERCEL_CLIENT_SECRET). The callback is /api/v1/admin/vercel/callback on this server." : "OAuth is not configured on this server."}>
          {connection?.oauthAvailable ? (
            <button type="button" className="btn btn-primary" onClick={() => void startOAuth()} disabled={busy || !writable}>{busy ? "Working…" : "Connect with Vercel (OAuth)"}</button>
          ) : (
            <div className="stack">
              <div className="banner banner-warning">To enable OAuth, register your own Vercel integration and set <span className="mono">AP_VERCEL_CLIENT_ID</span> and <span className="mono">AP_VERCEL_CLIENT_SECRET</span> in Console/.env.local. The redirect URL is <span className="mono">$AP_SERVER_URL/api/v1/admin/vercel/callback</span>. Without OAuth, use a manual access token below.</div>
              <button type="button" className="btn" onClick={() => void startOAuth()} disabled={busy || !writable}>Try OAuth anyway</button>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Connect with a manual access token" description="Create a Vercel access token in your Vercel account settings and paste it here. It is sent once over this connection, encrypted on the server and never shown again.">
          <div className="field">
            <label htmlFor="vercel-token">Vercel access token</label>
            <input id="vercel-token" type="password" autoComplete="off" value={tokenInput} onChange={(event) => setTokenInput(event.target.value)} placeholder="Paste token" disabled={busy || !writable} />
            <span className="field-hint">The token is validated against GET /v2/user before it is stored. Revoking it in Vercel causes validation to mark this connection invalid.</span>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void connectToken()} disabled={busy || !writable || tokenInput.trim().length < 8}>{busy ? "Connecting…" : "Connect access token"}</button>
          </div>
        </SectionCard>
      </div>

      {connection?.connected ? (
        <>
          <SectionCard title="1. Select account or team" description="Choose the personal account or team that owns your project and Blob store." actions={<button type="button" className="btn btn-sm" onClick={() => void loadScopes()} disabled={busy}>Load accounts and teams</button>}>
            {scopes ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Scope</th><th>Type</th><th>Slug</th><th>Actions</th></tr></thead>
                  <tbody>
                    <tr>
                      <td>{scopes.personal.name}</td><td>personal</td><td className="mono">{scopes.personal.slug || "—"}</td>
                      <td><button type="button" className="btn btn-sm" onClick={() => void selectScope(scopes.personal)} disabled={busy || !writable}>Select personal</button></td>
                    </tr>
                    {(scopes.teams ?? []).map((team) => (
                      <tr key={team.id}>
                        <td>{team.name}</td><td>team</td><td className="mono">{team.slug}</td>
                        <td><button type="button" className="btn btn-sm" onClick={() => void selectScope({ type: "team", id: team.id, slug: team.slug, name: team.name })} disabled={busy || !writable}>Select team</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="field-hint">Load your personal account and teams from Vercel. The selected scope is stored with your connection.</p>}
          </SectionCard>

          <SectionCard title="2. Connect a Vercel project" description="Select an existing project or create a new one in the selected scope. Creation is a real, billable change in your Vercel account and requires explicit confirmation." actions={<button type="button" className="btn btn-sm" onClick={() => void loadProjects()} disabled={busy || !connection.scope}>Load projects</button>}>
            {!connection.scope ? <div className="banner banner-info">Select an account or team first.</div> : null}
            {projects ? (
              projects.length === 0 ? <p className="field-hint">No projects were returned for this scope.</p> : (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Project</th><th>ID</th><th>Actions</th></tr></thead>
                    <tbody>
                      {projects.map((project) => (
                        <tr key={project.id}>
                          <td>{project.name}{connection.project?.id === project.id ? <Badge tone="success">selected</Badge> : null}</td>
                          <td className="mono">{project.id}</td>
                          <td><button type="button" className="btn btn-sm" onClick={() => void selectProject(project)} disabled={busy || !writable || !connection.scope}>Select</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : null}
            <div className="stack" style={{ gap: 8 }}>
              <h3 className="card-title">Or create a project</h3>
              <div className="form-grid">
                <div className="field"><label htmlFor="vercel-project-name">New project name</label><input id="vercel-project-name" type="text" value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="appprovision-backend" disabled={busy || !writable || !connection.scope} /></div>
                <div className="field checkbox-row"><input id="vercel-project-confirm" type="checkbox" checked={projectConfirm} onChange={(event) => setProjectConfirm(event.target.checked)} disabled={busy || !writable || !connection.scope} /><label htmlFor="vercel-project-confirm">I confirm that a new project will be created in my Vercel account, subject to my plan, quotas and billing.</label></div>
              </div>
              <div className="row">
                <button type="button" className="btn" onClick={() => void createProject()} disabled={busy || !writable || !connection.scope || !projectName.trim() || !projectConfirm}>Create project</button>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="3. Configure a private Blob store" description="Select an existing store or create a private Blob store (access: private) in the selected scope and optionally connect it to the selected project. Store tokens are never returned to the browser; copy the read/write token from your Vercel dashboard into BLOB_READ_WRITE_TOKEN in Console/.env.local and restart the console." actions={<button type="button" className="btn btn-sm" onClick={() => void loadStores()} disabled={busy || !connection.scope}>Load Blob stores</button>}>
            {!connection.scope ? <div className="banner banner-info">Select an account or team first.</div> : null}
            {connection.blobStore ? (
              <div className="banner banner-success">Selected store: {connection.blobStore.name} ({connection.blobStore.id}), region {connection.blobStore.region ?? "unknown"}, access {connection.blobStore.access ?? "unknown"}. Next: set BLOB_READ_WRITE_TOKEN in Console/.env.local, restart the console, then run <Link href="/onboarding">storage verification</Link>.</div>
            ) : null}
            {stores ? (
              stores.length === 0 ? <p className="field-hint">No Blob stores were returned for this scope.</p> : (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Store</th><th>ID</th><th>Region</th><th>Access</th><th>Actions</th></tr></thead>
                    <tbody>
                      {stores.map((store) => (
                        <tr key={store.id}>
                          <td>{store.name}{connection.blobStore?.id === store.id ? <Badge tone="success">selected</Badge> : null}</td>
                          <td className="mono cell-wrap">{store.id}</td>
                          <td>{store.region ?? "—"}</td>
                          <td>{store.access ? <Badge tone={store.access === "private" ? "success" : "warning"}>{store.access}</Badge> : "—"}</td>
                          <td><button type="button" className="btn btn-sm" onClick={() => void selectStore(store)} disabled={busy || !writable || !connection.scope}>Select</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : null}
            <div className="stack" style={{ gap: 8 }}>
              <h3 className="card-title">Or create a private Blob store</h3>
              <div className="form-grid">
                <div className="field"><label htmlFor="vercel-store-name">Store name</label><input id="vercel-store-name" type="text" value={storeForm.name} onChange={(event) => setStoreForm({ ...storeForm, name: event.target.value })} placeholder="appprovision-blob" disabled={busy || !writable || !connection.scope} /></div>
                <div className="field"><label htmlFor="vercel-store-region">Region (optional)</label><input id="vercel-store-region" type="text" value={storeForm.region} onChange={(event) => setStoreForm({ ...storeForm, region: event.target.value })} placeholder="iad1" disabled={busy || !writable || !connection.scope} /></div>
                <div className="field checkbox-row"><input id="vercel-store-connect" type="checkbox" checked={storeForm.connectProject} onChange={(event) => setStoreForm({ ...storeForm, connectProject: event.target.checked })} disabled={busy || !writable || !connection.scope || !connection.project} /><label htmlFor="vercel-store-connect">Connect the store to the selected project (requires a selected project)</label></div>
                <div className="field checkbox-row" style={{ gridColumn: "1 / -1" }}><input id="vercel-store-confirm" type="checkbox" checked={storeForm.confirm} onChange={(event) => setStoreForm({ ...storeForm, confirm: event.target.checked })} disabled={busy || !writable || !connection.scope} /><label htmlFor="vercel-store-confirm">I confirm that a private Vercel Blob store will be created in my Vercel account, subject to my plan, quotas and billing.</label></div>
              </div>
              <div className="row">
                <button type="button" className="btn" onClick={() => void createStore()} disabled={busy || !writable || !connection.scope || !storeForm.name.trim() || !storeForm.confirm}>Create private Blob store</button>
              </div>
            </div>
          </SectionCard>
        </>
      ) : null}

      <SectionCard title="How the console uses your Blob store" description="The Vercel connection is used to select and validate infrastructure. Data access always uses the BLOB_READ_WRITE_TOKEN of your own store from the server environment.">
        <ol style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 8 }}>
          <li>Select or create your private Blob store above so the console records which store belongs to this deployment.</li>
          <li>In the Vercel dashboard, open the store (or the project&apos;s Environment Variables) and copy the <span className="mono">BLOB_READ_WRITE_TOKEN</span> read/write token.</li>
          <li>Put it in <span className="mono">Console/.env.local</span> (local use) or in your deployment&apos;s environment variables. Never put it in client code or commit it.</li>
          <li>Restart the console and run <Link href="/onboarding">storage verification</Link> or <Link href="/storage-management">Storage Management</Link> to confirm read/write/delete access.</li>
          <li>To migrate infrastructure, create or select another store, update BLOB_READ_WRITE_TOKEN, and move data with your own export/backup process. Disconnecting removes the stored Vercel token but never deletes your Vercel projects, stores or data.</li>
        </ol>
      </SectionCard>

      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Vercel account?"
        description="The encrypted Vercel access token is deleted from the server. Your Vercel project, Blob store and data are not touched. The console keeps using BLOB_READ_WRITE_TOKEN from its environment for storage."
        confirmLabel="Disconnect"
        destructive
        busy={busy}
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </div>
  );
}

export default function VercelSettingsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader
          title="Vercel Integration"
          description="Connect your own Vercel account, select a scope, project and private Blob store, and validate credentials."
          actions={<Link href="/onboarding" className="btn btn-sm">Setup checklist</Link>}
        />
        <VercelContent />
      </div>
    </AppShell>
  );
}
