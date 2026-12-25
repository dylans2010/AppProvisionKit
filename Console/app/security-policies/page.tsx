"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ConfirmDialog, ErrorNotice, LoadingState } from "@/components/ui";
import { canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface SecurityPolicy {
  maxInvalidCodeAttemptsPer10Minutes: number;
  invalidSignatureAlertThreshold: number;
  replayAlertThreshold: number;
  failedDeviceVerificationThreshold: number;
  unauthorizedApiAlertThreshold: number;
  requireAdminMFA: boolean;
  sensitiveOperationConfirmation: boolean;
  updatedAt: string;
  updatedBy: string;
}

const NUMBER_FIELDS: { key: keyof SecurityPolicy; label: string; hint: string }[] = [
  { key: "maxInvalidCodeAttemptsPer10Minutes", label: "Max invalid code attempts per 10 minutes", hint: "Threshold used by the deterministic risk assessment rule." },
  { key: "invalidSignatureAlertThreshold", label: "Invalid signature alert threshold", hint: "Count of invalid signature events in the assessment window that reaches full weight." },
  { key: "replayAlertThreshold", label: "Replay detection alert threshold", hint: "Count of replay events in the assessment window that reaches full weight." },
  { key: "failedDeviceVerificationThreshold", label: "Failed device verification threshold", hint: "Count of failed device verification events in the assessment window that reaches full weight." },
  { key: "unauthorizedApiAlertThreshold", label: "Unauthorized API request threshold", hint: "Count of unauthorized API request events in the assessment window that reaches full weight." },
];

function PolicyContent() {
  const { request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [policy, setPolicy] = useState<SecurityPolicy | null>(null);
  const [form, setForm] = useState<SecurityPolicy | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [pruned, setPruned] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ policy: SecurityPolicy }>(sysUrl("security/policy"));
      setPolicy(data.policy);
      setForm(data.policy);
    } catch (err) {
      setError(messageOf(err, "Could not load the security policy."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!form || !writable) return;
    setFormError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        maxInvalidCodeAttemptsPer10Minutes: Number(form.maxInvalidCodeAttemptsPer10Minutes),
        invalidSignatureAlertThreshold: Number(form.invalidSignatureAlertThreshold),
        replayAlertThreshold: Number(form.replayAlertThreshold),
        failedDeviceVerificationThreshold: Number(form.failedDeviceVerificationThreshold),
        unauthorizedApiAlertThreshold: Number(form.unauthorizedApiAlertThreshold),
        requireAdminMFA: form.requireAdminMFA,
        sensitiveOperationConfirmation: form.sensitiveOperationConfirmation,
      };
      const data = await request<{ policy: SecurityPolicy }>(sysUrl("security/policy"), { method: "PUT", body });
      setPolicy(data.policy);
      setForm(data.policy);
      notify("Security policy saved.", "success");
    } catch (err) {
      setFormError(messageOf(err, "Could not save the security policy."));
    } finally {
      setBusy(false);
    }
  };

  const prune = async () => {
    setBusy(true);
    try {
      const data = await request<{ removed: number }>(sysUrl("security/prune"), { method: "POST", body: {} });
      setPruned(data.removed);
      notify(`Pruned ${data.removed} old security event(s).`, "success");
      setConfirmPrune(false);
    } catch (err) {
      notify(messageOf(err, "Could not prune events."), "error");
      setConfirmPrune(false);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !policy) return <LoadingState label="Loading security policy…" />;

  return (
    <div className="stack">
      <div className="banner banner-info">
        Security policies control event thresholds for deterministic rule-based risk assessment, optional mandatory multifactor authentication for owner and admin sign-in, and whether sensitive administrator operations (approvals, denials, revocations, emergency controls, staged channel changes and configuration rollbacks) require explicit confirmation. Changing these values never fabricates events.
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}

      {form ? (
        <SectionCard title="Security policy" description={policy ? `Last updated ${formatDateTime(policy.updatedAt)} by ${policy.updatedBy}` : undefined}>
          {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
          <div className="form-grid">
            {NUMBER_FIELDS.map((field) => (
              <div className="field" key={field.key}>
                <label htmlFor={`sp-${field.key}`}>{field.label}</label>
                <input
                  id={`sp-${field.key}`}
                  type="number"
                  min={1}
                  max={10000}
                  value={Number(form[field.key])}
                  disabled={busy || !writable}
                  onChange={(event) => setForm({ ...form, [field.key]: Number(event.target.value) })}
                />
                <span className="field-hint">{field.hint}</span>
              </div>
            ))}
            <div className="field checkbox-row" style={{ gridColumn: "1 / -1" }}>
              <input id="sp-mfa" type="checkbox" checked={form.requireAdminMFA} disabled={busy || !writable} onChange={(event) => setForm({ ...form, requireAdminMFA: event.target.checked })} />
              <label htmlFor="sp-mfa">Require multifactor authentication for owner and admin sign-in</label>
              <span className="field-hint">When enabled, owner and admin accounts without TOTP enrolled cannot sign in until they enroll. Enroll under Settings → Account security before enabling this on your only account.</span>
            </div>
            <div className="field checkbox-row" style={{ gridColumn: "1 / -1" }}>
              <input id="sp-confirm" type="checkbox" checked={form.sensitiveOperationConfirmation} disabled={busy || !writable} onChange={(event) => setForm({ ...form, sensitiveOperationConfirmation: event.target.checked })} />
              <label htmlFor="sp-confirm">Require explicit confirmation for sensitive administrator operations</label>
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || !writable}>{busy ? "Saving…" : "Save security policy"}</button>
            <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Reload</button>
          </div>
        </SectionCard>
      ) : null}

      <SectionCard title="Event retention" description="Security events are bounded per environment and globally. Pruning removes the oldest events beyond the retention limits and never creates records.">
        <div className="row">
          <button type="button" className="btn" onClick={() => setConfirmPrune(true)} disabled={busy || !writable}>Prune old security events…</button>
          {pruned !== null ? <span className="field-hint">Last prune removed {pruned} event(s).</span> : null}
        </div>
      </SectionCard>

      <ConfirmDialog
        open={confirmPrune}
        title="Prune old security events?"
        description="Removes the oldest persisted security events that exceed the retention limits (500 per environment, 2000 global). Recent events and audit records are kept."
        confirmLabel="Prune events"
        busy={busy}
        onConfirm={() => void prune()}
        onCancel={() => setConfirmPrune(false)}
      />
    </div>
  );
}

export default function SecurityPoliciesPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Security Policies" description="Configurable thresholds, mandatory MFA and sensitive-operation confirmation." />
        <PolicyContent />
      </div>
    </AppShell>
  );
}
