"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf } from "@/lib/client/console";

interface UpdatePolicy {
  minimumSupportedVersion: string | null;
  minimumBuildNumber: string | null;
  recommendedVersion: string | null;
  latestVersion: string | null;
  latestBuildNumber: string | null;
  releaseNotes: string;
  updateURL: string | null;
  channelPolicies: Record<string, unknown>;
  platformPolicies: Record<string, unknown>;
  forceUpdateBelowVersion: string | null;
  updatedAt: string;
  updatedBy: string;
}

interface UpdateRequirement {
  level: string;
  message: string;
  minimumVersion: string | null;
  minimumBuildNumber: string | null;
  latestVersion: string | null;
  latestBuildNumber: string | null;
  releaseNotes: string | null;
  updateURL: string | null;
  reason: string | null;
}

function levelTone(level: string): "success" | "danger" | "warning" | "neutral" | "accent" {
  if (level === "up_to_date") return "success";
  if (level === "unsupported_version" || level === "unsupported_build" || level === "required") return "danger";
  if (level === "recommended") return "warning";
  if (level === "available") return "accent";
  return "neutral";
}

function UpdateContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [policy, setPolicy] = useState<UpdatePolicy | null>(null);
  const [form, setForm] = useState({ minimumSupportedVersion: "", minimumBuildNumber: "", recommendedVersion: "", latestVersion: "", latestBuildNumber: "", forceUpdateBelowVersion: "", updateURL: "", releaseNotes: "", channelPolicies: "{}", platformPolicies: "{}" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [evalForm, setEvalForm] = useState({ appVersion: "1.0.0", buildNumber: "1", platform: "", channel: "" });
  const [requirement, setRequirement] = useState<UpdateRequirement | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await request<{ policy: UpdatePolicy }>(appUrl(selectedApplicationId, "updates/policy", environment));
      const loaded = data.policy;
      setPolicy(loaded);
      setForm({
        minimumSupportedVersion: loaded.minimumSupportedVersion ?? "",
        minimumBuildNumber: loaded.minimumBuildNumber ?? "",
        recommendedVersion: loaded.recommendedVersion ?? "",
        latestVersion: loaded.latestVersion ?? "",
        latestBuildNumber: loaded.latestBuildNumber ?? "",
        forceUpdateBelowVersion: loaded.forceUpdateBelowVersion ?? "",
        updateURL: loaded.updateURL ?? "",
        releaseNotes: loaded.releaseNotes ?? "",
        channelPolicies: JSON.stringify(loaded.channelPolicies ?? {}, null, 2),
        platformPolicies: JSON.stringify(loaded.platformPolicies ?? {}, null, 2),
      });
      setRequirement(null);
    } catch (err) {
      setError(messageOf(err, "Could not load the update policy."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, environment]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!writable) return;
    setFormError(null);
    let channelPolicies: unknown;
    let platformPolicies: unknown;
    try {
      channelPolicies = JSON.parse(form.channelPolicies || "{}");
      platformPolicies = JSON.parse(form.platformPolicies || "{}");
    } catch {
      setFormError("Channel policies and platform policies must be valid JSON objects.");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        minimumSupportedVersion: form.minimumSupportedVersion.trim() || null,
        minimumBuildNumber: form.minimumBuildNumber.trim() || null,
        recommendedVersion: form.recommendedVersion.trim() || null,
        latestVersion: form.latestVersion.trim() || null,
        latestBuildNumber: form.latestBuildNumber.trim() || null,
        forceUpdateBelowVersion: form.forceUpdateBelowVersion.trim() || null,
        updateURL: form.updateURL.trim() || null,
        releaseNotes: form.releaseNotes,
        channelPolicies,
        platformPolicies,
      };
      const data = await request<{ policy: UpdatePolicy }>(appUrl(selectedApplicationId, "updates/policy", environment), { method: "PUT", body });
      setPolicy(data.policy);
      notify("Update policy saved.", "success");
    } catch (err) {
      setFormError(messageOf(err, "Could not save the update policy."));
    } finally {
      setBusy(false);
    }
  };

  const evaluate = async () => {
    if (!selectedApplicationId) return;
    setEvalError(null);
    setBusy(true);
    try {
      const data = await request<{ requirement: UpdateRequirement }>(appUrl(selectedApplicationId, "updates/evaluate", environment, {
        appVersion: evalForm.appVersion || null,
        buildNumber: evalForm.buildNumber || null,
        platform: evalForm.platform || null,
        channel: evalForm.channel || null,
      }));
      setRequirement(data.requirement);
    } catch (err) {
      setEvalError(messageOf(err, "Could not evaluate the update policy."));
      setRequirement(null);
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof typeof form, label: string, placeholder?: string, hint?: string) => (
    <div className="field">
      <label htmlFor={`up-${key}`}>{label}</label>
      <input id={`up-${key}`} type="text" value={form[key]} placeholder={placeholder} disabled={busy || !writable} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />
      {hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );

  if (loading && !policy) return <LoadingState label="Loading update policy…" />;

  return (
    <div className="stack">
      <div className="banner banner-info">
        Headless update policies only describe requirements and metadata. The SDK never downloads, installs or executes application binaries, and AppProvisionKit does not distribute applications. Developers present their own update interface and set the update URL to their own release page. Version comparison supports numeric components and documented prerelease conventions (for example 2.0.0-beta.2 &lt; 2.0.0).
      </div>
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only.</div> : null}

      <SectionCard title={`Update policy (${environment})`} description={policy ? `Last updated ${formatDateTime(policy.updatedAt)} by ${policy.updatedBy}` : undefined}>
        {formError ? <div className="banner banner-error" role="alert">{formError}</div> : null}
        <div className="form-grid">
          {field("minimumSupportedVersion", "Minimum supported version", "1.0.0", "Older versions report unsupported_version.")}
          {field("minimumBuildNumber", "Minimum supported build number", "100")}
          {field("recommendedVersion", "Recommended version", "2.1.0")}
          {field("latestVersion", "Latest known version", "2.1.0")}
          {field("latestBuildNumber", "Latest build number", "210")}
          {field("forceUpdateBelowVersion", "Force update below version", "1.4.0", "Versions below this value report status required.")}
          {field("updateURL", "Developer-configured update URL", "https://developer.example.com/updates")}
          <div className="field" style={{ gridColumn: "1 / -1" }}>
            <label htmlFor="up-releaseNotes">Release notes</label>
            <textarea id="up-releaseNotes" rows={3} value={form.releaseNotes} disabled={busy || !writable} onChange={(event) => setForm({ ...form, releaseNotes: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="up-channelPolicies">Channel policies (JSON object)</label>
            <textarea id="up-channelPolicies" className="mono" rows={4} value={form.channelPolicies} disabled={busy || !writable} onChange={(event) => setForm({ ...form, channelPolicies: event.target.value })} placeholder='{ "beta": { "minimumSupportedVersion": "2.0.0", "latestVersion": "2.2.0-beta.1" } }' />
            <span className="field-hint">Per-channel overrides: minimumSupportedVersion, recommendedVersion, latestVersion.</span>
          </div>
          <div className="field">
            <label htmlFor="up-platformPolicies">Platform policies (JSON object)</label>
            <textarea id="up-platformPolicies" className="mono" rows={4} value={form.platformPolicies} disabled={busy || !writable} onChange={(event) => setForm({ ...form, platformPolicies: event.target.value })} placeholder='{ "ios": { "minimumSupportedVersion": "1.5.0", "minimumBuildNumber": "150", "latestVersion": "2.1.0", "updateURL": "https://apps.apple.com/…" } }' />
            <span className="field-hint">Per-platform overrides: minimumSupportedVersion, minimumBuildNumber, latestVersion, updateURL.</span>
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || !writable}>{busy ? "Saving…" : "Save update policy"}</button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Reload</button>
        </div>
      </SectionCard>

      <SectionCard title="Evaluate update requirement" description="Simulate what an installation at a given version, build, platform and channel would be told. No records are changed.">
        <div className="form-grid">
          <div className="field"><label htmlFor="ev-version">Current app version</label><input id="ev-version" type="text" value={evalForm.appVersion} onChange={(event) => setEvalForm({ ...evalForm, appVersion: event.target.value })} /></div>
          <div className="field"><label htmlFor="ev-build">Current build number</label><input id="ev-build" type="text" value={evalForm.buildNumber} onChange={(event) => setEvalForm({ ...evalForm, buildNumber: event.target.value })} /></div>
          <div className="field"><label htmlFor="ev-platform">Platform (optional)</label><input id="ev-platform" type="text" value={evalForm.platform} onChange={(event) => setEvalForm({ ...evalForm, platform: event.target.value })} placeholder="ios" /></div>
          <div className="field"><label htmlFor="ev-channel">Release channel (optional)</label><input id="ev-channel" type="text" value={evalForm.channel} onChange={(event) => setEvalForm({ ...evalForm, channel: event.target.value })} placeholder="beta" /></div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void evaluate()} disabled={busy || !selectedApplicationId}>{busy ? "Evaluating…" : "Evaluate requirement"}</button>
        </div>
        {evalError ? <ErrorNotice message={evalError} /> : null}
        {requirement ? (
          <div className="stack">
            <div className="row"><Badge tone={levelTone(requirement.level)}>{requirement.level}</Badge><span>{requirement.message}</span></div>
            <dl className="kv">
              <dt>Reason</dt><dd>{requirement.reason ?? "—"}</dd>
              <dt>Minimum version</dt><dd>{requirement.minimumVersion ?? "—"} {requirement.minimumBuildNumber ? `(build ${requirement.minimumBuildNumber})` : ""}</dd>
              <dt>Latest version</dt><dd>{requirement.latestVersion ?? "—"} {requirement.latestBuildNumber ? `(build ${requirement.latestBuildNumber})` : ""}</dd>
              <dt>Update URL</dt><dd className="cell-wrap">{requirement.updateURL ?? "—"}</dd>
              <dt>Release notes</dt><dd className="cell-wrap">{requirement.releaseNotes ?? "—"}</dd>
            </dl>
          </div>
        ) : null}
      </SectionCard>
    </div>
  );
}

export default function UpdatePoliciesPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Update Policies" description="Headless update requirements, metadata and simulated evaluation." />
        <UpdateContent />
      </div>
    </AppShell>
  );
}
