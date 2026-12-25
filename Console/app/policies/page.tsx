"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useConsole } from "@/components/Providers";
import { Badge, ConfirmDialog, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { POLICY_MODES, type PolicyMode, type PolicyView } from "@/types/contracts";

interface PolicyFormState {
  mode: PolicyMode;
  provisioningEnabled: boolean;
  keepAuthorizedUsersAuthorized: boolean;
  allowNewAuthorizations: boolean;
  requireSessionRevalidation: boolean;
  minimumAppVersion: string;
  minimumBuildNumber: string;
  maximumOfflineAuthorizationDurationSeconds: number;
  allowOfflineAuthorization: boolean;
  sessionDurationSeconds: number;
  revalidationIntervalSeconds: number;
  deviceBindingRequired: boolean;
  allowedAccountIds: string;
  customMessage: string;
  maintenanceMessage: string;
}

function toForm(policy: PolicyView): PolicyFormState {
  return {
    mode: policy.mode,
    provisioningEnabled: policy.provisioningEnabled,
    keepAuthorizedUsersAuthorized: policy.keepAuthorizedUsersAuthorized,
    allowNewAuthorizations: policy.allowNewAuthorizations,
    requireSessionRevalidation: policy.requireSessionRevalidation,
    minimumAppVersion: policy.minimumAppVersion ?? "",
    minimumBuildNumber: policy.minimumBuildNumber ?? "",
    maximumOfflineAuthorizationDurationSeconds: policy.maximumOfflineAuthorizationDurationSeconds,
    allowOfflineAuthorization: policy.allowOfflineAuthorization,
    sessionDurationSeconds: policy.sessionDurationSeconds,
    revalidationIntervalSeconds: policy.revalidationIntervalSeconds,
    deviceBindingRequired: policy.deviceBindingRequired,
    allowedAccountIds: policy.allowedAccountIds.join("\n"),
    customMessage: policy.customMessage ?? "",
    maintenanceMessage: policy.maintenanceMessage ?? "",
  };
}

function PoliciesContent() {
  const { selectedApplication, selectedApplicationId, environment, request, notify, applicationsLoading } = useConsole();
  const [policy, setPolicy] = useState<PolicyView | null>(null);
  const [form, setForm] = useState<PolicyFormState | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidateAll, setInvalidateAll] = useState(false);
  const [confirmSave, setConfirmSave] = useState(false);

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await request<{ policy: PolicyView }>(
        `/api/v1/admin/applications/${encodeURIComponent(selectedApplicationId)}/policy?environment=${environment}`
      );
      setPolicy(result.policy);
      setForm(toForm(result.policy));
      setInvalidateAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the policy.");
      setPolicy(null);
      setForm(null);
    } finally {
      setLoading(false);
    }
  }, [selectedApplicationId, environment, request]);

  useEffect(() => {
    void load();
  }, [load]);

  if (applicationsLoading && !selectedApplication) return <LoadingState label="Loading applications…" />;

  if (!selectedApplication) {
    return (
      <div className="card">
        <EmptyState
          title="No application selected"
          description="Select or register an application to view its access policy."
          action={<Link href="/applications" className="btn btn-primary">Go to Applications</Link>}
        />
      </div>
    );
  }

  const submit = async () => {
    if (!form || !policy) return;
    setSaving(true);
    setError(null);
    try {
      const allowedAccountIds = form.allowedAccountIds
        .split(/[\n,]/)
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      const result = await request<{ policy: PolicyView; revokedSessions: number }>(
        `/api/v1/admin/applications/${encodeURIComponent(selectedApplication.id)}/policy?environment=${environment}`,
        {
          method: "PATCH",
          body: {
            mode: form.mode,
            provisioningEnabled: form.provisioningEnabled,
            keepAuthorizedUsersAuthorized: form.keepAuthorizedUsersAuthorized,
            allowNewAuthorizations: form.allowNewAuthorizations,
            requireSessionRevalidation: form.requireSessionRevalidation,
            minimumAppVersion: form.minimumAppVersion.trim() || null,
            minimumBuildNumber: form.minimumBuildNumber.trim() || null,
            maximumOfflineAuthorizationDurationSeconds: Number(form.maximumOfflineAuthorizationDurationSeconds),
            allowOfflineAuthorization: form.allowOfflineAuthorization,
            sessionDurationSeconds: Number(form.sessionDurationSeconds),
            revalidationIntervalSeconds: Number(form.revalidationIntervalSeconds),
            deviceBindingRequired: form.deviceBindingRequired,
            allowedAccountIds,
            customMessage: form.customMessage,
            maintenanceMessage: form.maintenanceMessage,
            invalidateAllSessions: invalidateAll,
          },
        }
      );
      setPolicy(result.policy);
      setForm(toForm(result.policy));
      setInvalidateAll(false);
      setConfirmSave(false);
      notify(
        result.revokedSessions > 0
          ? `Policy saved. Revision ${result.policy.revision}; ${result.revokedSessions} session(s) revoked.`
          : `Policy saved. Revision ${result.policy.revision}.`,
        "success"
      );
    } catch (err) {
      setConfirmSave(false);
      setError(err instanceof Error ? err.message : "Could not save the policy.");
    } finally {
      setSaving(false);
    }
  };

  const update = <K extends keyof PolicyFormState>(key: K, value: PolicyFormState[K]) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  };

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Policies</h1>
          <p className="page-description">
            Remote access policy for {selectedApplication.name} in {environment}. Saving increments the policy revision. Incrementing the authorization generation invalidates previously issued sessions.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={loading || saving}>Reload</button>
        </div>
      </div>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}

      {loading && !form ? <LoadingState label="Loading policy…" /> : null}

      {form && policy ? (
        <>
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Current policy</h2>
              <div className="row">
                <Badge tone="accent">Mode: {policy.mode}</Badge>
                <Badge tone="neutral">Revision {policy.revision}</Badge>
                <Badge tone="neutral">Generation {policy.authorizationGeneration}</Badge>
              </div>
            </div>
            <div className="card-body">
              <dl className="kv">
                <dt>Application</dt>
                <dd className="mono">{policy.applicationId}</dd>
                <dt>Environment</dt>
                <dd>{policy.environment}</dd>
                <dt>Last modified</dt>
                <dd>{new Date(policy.updatedAt).toLocaleString()} by {policy.updatedBy}</dd>
              </dl>
            </div>
          </div>

          <form
            className="card"
            onSubmit={(event) => {
              event.preventDefault();
              if (invalidateAll) setConfirmSave(true);
              else void submit();
            }}
          >
            <div className="card-header">
              <h2 className="card-title">Policy configuration</h2>
            </div>
            <div className="card-body stack">
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="policy-mode">Access mode</label>
                  <select id="policy-mode" value={form.mode} onChange={(event) => update("mode", event.target.value as PolicyMode)} disabled={saving}>
                    {POLICY_MODES.map((mode) => (
                      <option key={mode} value={mode}>{mode}</option>
                    ))}
                  </select>
                  <span className="field-hint">Public and version-restricted modes do not require an access code. Maintenance and lockdown block access.</span>
                </div>
                <div className="field">
                  <label htmlFor="policy-session">Session duration (seconds)</label>
                  <input id="policy-session" type="number" min={60} max={315360000} value={form.sessionDurationSeconds} onChange={(event) => update("sessionDurationSeconds", Number(event.target.value))} disabled={saving} />
                  <span className="field-hint">Used when a code does not set its own authorization duration.</span>
                </div>
                <div className="field">
                  <label htmlFor="policy-revalidation">Revalidation interval (seconds)</label>
                  <input id="policy-revalidation" type="number" min={1} max={31536000} value={form.revalidationIntervalSeconds} onChange={(event) => update("revalidationIntervalSeconds", Number(event.target.value))} disabled={saving} />
                  <span className="field-hint">How long the SDK may reuse a verified session before checking again.</span>
                </div>
                <div className="field">
                  <label htmlFor="policy-offline">Maximum offline authorization (seconds)</label>
                  <input id="policy-offline" type="number" min={0} max={2592000} value={form.maximumOfflineAuthorizationDurationSeconds} onChange={(event) => update("maximumOfflineAuthorizationDurationSeconds", Number(event.target.value))} disabled={saving} />
                  <span className="field-hint">Zero disables the offline window.</span>
                </div>
                <div className="field">
                  <label htmlFor="policy-min-version">Minimum app version</label>
                  <input id="policy-min-version" type="text" placeholder="1.0.0" value={form.minimumAppVersion} onChange={(event) => update("minimumAppVersion", event.target.value)} disabled={saving} />
                </div>
                <div className="field">
                  <label htmlFor="policy-min-build">Minimum build number</label>
                  <input id="policy-min-build" type="text" placeholder="1" value={form.minimumBuildNumber} onChange={(event) => update("minimumBuildNumber", event.target.value)} disabled={saving} />
                </div>
              </div>

              <div className="inline-options">
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.provisioningEnabled} onChange={(event) => update("provisioningEnabled", event.target.checked)} disabled={saving} />
                  Provisioning enabled
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.keepAuthorizedUsersAuthorized} onChange={(event) => update("keepAuthorizedUsersAuthorized", event.target.checked)} disabled={saving} />
                  Keep previously authorized users authorized
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.allowNewAuthorizations} onChange={(event) => update("allowNewAuthorizations", event.target.checked)} disabled={saving} />
                  Allow new authorizations
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.requireSessionRevalidation} onChange={(event) => update("requireSessionRevalidation", event.target.checked)} disabled={saving} />
                  Revalidate sessions after policy changes
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.allowOfflineAuthorization} onChange={(event) => update("allowOfflineAuthorization", event.target.checked)} disabled={saving} />
                  Allow offline authorization
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.deviceBindingRequired} onChange={(event) => update("deviceBindingRequired", event.target.checked)} disabled={saving} />
                  Bind authorization to the installation
                </label>
              </div>

              <div className="form-grid">
                <div className="field form-grid-full">
                  <label htmlFor="policy-accounts">Allowed account identifiers (account-restricted mode)</label>
                  <textarea id="policy-accounts" value={form.allowedAccountIds} onChange={(event) => update("allowedAccountIds", event.target.value)} placeholder="One account identifier per line" disabled={saving} />
                  <span className="field-hint">Empty means any account identity supplied by the developer is accepted for account-restricted mode.</span>
                </div>
                <div className="field">
                  <label htmlFor="policy-custom">Custom message</label>
                  <textarea id="policy-custom" value={form.customMessage} onChange={(event) => update("customMessage", event.target.value)} maxLength={500} disabled={saving} />
                </div>
                <div className="field">
                  <label htmlFor="policy-maintenance">Maintenance message</label>
                  <textarea id="policy-maintenance" value={form.maintenanceMessage} onChange={(event) => update("maintenanceMessage", event.target.value)} maxLength={500} disabled={saving} />
                </div>
              </div>

              <div className="banner banner-warning">
                <label className="checkbox-row">
                  <input type="checkbox" checked={invalidateAll} onChange={(event) => setInvalidateAll(event.target.checked)} disabled={saving} />
                  Invalidate all existing sessions on save (increments authorization generation and revokes active sessions)
                </label>
              </div>

              <div className="row">
                <button type="submit" className="btn btn-primary" disabled={saving || loading}>
                  {saving ? "Saving…" : invalidateAll ? "Review and save…" : "Save policy"}
                </button>
                <button type="button" className="btn" onClick={() => setForm(toForm(policy))} disabled={saving}>Reset changes</button>
              </div>
            </div>
          </form>
        </>
      ) : null}

      <ConfirmDialog
        open={confirmSave}
        title="Invalidate all existing sessions?"
        description="Saving with this option increments the authorization generation and revokes every active session for this application and environment. Clients must authorize again with a new access code."
        confirmLabel="Save and invalidate sessions"
        destructive
        busy={saving}
        onCancel={() => setConfirmSave(false)}
        onConfirm={() => void submit()}
      />
    </div>
  );
}

export default function PoliciesPage() {
  return (
    <AppShell>
      <PoliciesContent />
    </AppShell>
  );
}
