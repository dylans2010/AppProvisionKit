"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { ResourceManager, type ColumnDef, type FieldDef } from "@/components/ResourceManager";
import { Badge, EmptyState, ErrorNotice, LoadingState } from "@/components/ui";
import { appUrl, canWrite, formatDateTime, messageOf, splitTags } from "@/lib/client/console";

const FIELDS: FieldDef[] = [
  { name: "key", label: "Channel key", type: "text", required: true, placeholder: "qa", hint: "Lowercase letters, digits, underscores or hyphens (2-40 characters). Cannot be changed after creation." },
  { name: "name", label: "Channel name", type: "text", required: true, placeholder: "Quality Assurance" },
  { name: "description", label: "Description", type: "textarea", nullable: true },
  { name: "enabled", label: "Enabled", type: "checkbox", defaultValue: true },
  { name: "minimumSupportedVersion", label: "Minimum supported version", type: "text" },
  { name: "minimumBuildNumber", label: "Minimum build number", type: "text" },
  { name: "recommendedVersion", label: "Recommended version", type: "text" },
  { name: "requiredCapabilityIds", label: "Required capabilities (access requirements)", type: "tags", hint: "Installations must hold these capabilities to use the channel." },
  { name: "requiredProfileIds", label: "Required profile IDs (access requirements)", type: "tags" },
  { name: "groupIds", label: "Allowed group IDs", type: "tags", hint: "When set, only members of these groups are eligible." },
  { name: "featureFlagOverrides", label: "Channel feature flag overrides (JSON object)", type: "json", placeholder: '{ "new.search.engine": true }', rows: 3, hint: "Keys must match flag keys and values must match flag types. Credentials and secret-like keys are rejected." },
  { name: "configurationOverrides", label: "Channel configuration overrides (JSON object)", type: "json", placeholder: '{ "search.mode": "semantic" }', rows: 3, hint: "Never contains credentials, tokens or private keys." },
  { name: "platformSettings", label: "Platform-specific settings (JSON object)", type: "json", placeholder: '{ "ios": { "minimumOSVersion": "17.0" } }', rows: 3 },
  { name: "archived", label: "Archived", type: "checkbox" },
];

const COLUMNS: ColumnDef[] = [
  { key: "key", label: "Key", render: (item) => <div><span className="mono">{String(item.key)}</span>{item.builtIn ? <div className="cell-muted">built-in</div> : null}</div> },
  { key: "name", label: "Name" },
  { key: "enabled", label: "State", render: (item) => <Badge tone={item.archived ? "danger" : item.enabled ? "success" : "neutral"}>{item.archived ? "archived" : item.enabled ? "enabled" : "disabled"}</Badge> },
  { key: "versions", label: "Versions", render: (item) => <div className="cell-muted">min {String(item.minimumSupportedVersion ?? "—")} · build {String(item.minimumBuildNumber ?? "—")} · rec {String(item.recommendedVersion ?? "—")}</div> },
  { key: "requirements", label: "Access requirements", render: (item) => {
    const caps = Array.isArray(item.requiredCapabilityIds) ? item.requiredCapabilityIds.length : 0;
    const profiles = Array.isArray(item.requiredProfileIds) ? item.requiredProfileIds.length : 0;
    const groups = Array.isArray(item.groupIds) ? item.groupIds.length : 0;
    return `capabilities ${caps} · profiles ${profiles} · groups ${groups}`;
  } },
  { key: "overrides", label: "Overrides", render: (item) => {
    const flags = Object.keys((item.featureFlagOverrides as Record<string, unknown>) ?? {}).length;
    const config = Object.keys((item.configurationOverrides as Record<string, unknown>) ?? {}).length;
    return `flags ${flags} · config ${config}`;
  } },
  { key: "updatedAt", label: "Updated", render: (item) => formatDateTime(item.updatedAt) },
];

interface ReleaseRow {
  id: string;
  version: string;
  buildNumber: string;
  channelKeys: string[];
  releaseNotes: string;
  updateURL: string | null;
  publishedAt: string;
  publishedBy: string;
}

interface PromotionResult {
  from: string;
  to: string;
  promotedFeatureFlags: string[];
  promotedConfiguration: string[];
  skipped: string[];
}

function ReleaseContent() {
  const { selectedApplicationId, environment, request, notify, session } = useConsole();
  const writable = canWrite(session);
  const [refreshKey, setRefreshKey] = useState(0);
  const [channels, setChannels] = useState<{ id: string; key: string; name: string }[]>([]);
  const [releases, setReleases] = useState<ReleaseRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registerForm, setRegisterForm] = useState({ version: "", buildNumber: "1", channelKeys: "", releaseNotes: "", updateURL: "" });
  const [promoteForm, setPromoteForm] = useState({ from: "", to: "", confirm: false });
  const [promotion, setPromotion] = useState<PromotionResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!selectedApplicationId) return;
    setLoading(true);
    setError(null);
    try {
      const [channelData, releaseData] = await Promise.all([
        request<{ channels: { id: string; key: string; name: string }[] }>(appUrl(selectedApplicationId, "releases/channels")),
        request<{ releases: ReleaseRow[] }>(appUrl(selectedApplicationId, "releases", environment)),
      ]);
      setChannels(channelData.channels ?? []);
      setReleases(releaseData.releases ?? []);
      setPromoteForm((current) => ({
        ...current,
        from: current.from || channelData.channels?.find((item) => item.key === "beta")?.key || channelData.channels?.[0]?.key || "",
        to: current.to || channelData.channels?.find((item) => item.key === "production")?.key || channelData.channels?.[1]?.key || "",
      }));
    } catch (err) {
      setError(messageOf(err, "Could not load release channels and release metadata."));
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, environment]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const submitRelease = async () => {
    if (!writable) return;
    setError(null);
    if (!registerForm.version.trim()) {
      setError("Version is required (for example 2.1.0).");
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        version: registerForm.version.trim(),
        buildNumber: registerForm.buildNumber.trim() || "1",
        channelKeys: splitTags(registerForm.channelKeys),
        releaseNotes: registerForm.releaseNotes,
      };
      if (registerForm.updateURL.trim()) body.updateURL = registerForm.updateURL.trim();
      await request(appUrl(selectedApplicationId, "releases/register", environment), { method: "POST", body });
      notify("Release metadata registered.", "success");
      setRegisterForm({ version: "", buildNumber: "1", channelKeys: "", releaseNotes: "", updateURL: "" });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Could not register the release."));
    } finally {
      setBusy(false);
    }
  };

  const promote = async () => {
    if (!writable || !promoteForm.from || !promoteForm.to) return;
    setError(null);
    if (!promoteForm.confirm) {
      setError("Confirm the promotion before continuing.");
      return;
    }
    setBusy(true);
    try {
      const result = await request<PromotionResult>(appUrl(selectedApplicationId, "releases/promote"), {
        method: "POST",
        body: { from: promoteForm.from, to: promoteForm.to, environment, confirm: true },
      });
      setPromotion(result);
      setPromoteForm({ ...promoteForm, confirm: false });
      notify(`Promoted ${result.from} → ${result.to}.`, "success");
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(messageOf(err, "Promotion failed."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      <div className="banner banner-info">
        Built-in channels (production, beta, nightly, internal, development) are created on first use; custom channels can be added here. Clients never report a trusted channel: the server resolves channel eligibility from verified entitlements, groups, capabilities, profiles and target groups. Promotion copies compatible feature flag and configuration overrides between channels only — it never copies credentials, authorization tokens or environment-specific secrets; incompatible or secret-like entries are skipped and reported.
      </div>

      <ResourceManager
        key={selectedApplicationId}
        title="Release channels"
        description="Channels with minimum/recommended versions, access requirements, group/profile assignments, platform settings and channel-specific flag and configuration overrides."
        listPath={selectedApplicationId ? appUrl(selectedApplicationId, "releases/channels") : ""}
        listKey="channels"
        createPath={selectedApplicationId ? appUrl(selectedApplicationId, "releases/channels") : ""}
        itemPath={(item) => appUrl(selectedApplicationId, `releases/channels/${String(item.id)}`)}
        fields={FIELDS}
        createFields={["key", "name", "description", "enabled", "minimumSupportedVersion", "minimumBuildNumber", "recommendedVersion", "requiredCapabilityIds", "requiredProfileIds", "groupIds", "featureFlagOverrides", "configurationOverrides", "platformSettings"]}
        editFields={FIELDS.filter((field) => field.name !== "key").map((field) => field.name)}
        columns={COLUMNS}
        canDelete={false}
        createLabel="New channel"
        emptyTitle="No release channels"
        emptyDescription="The built-in channels appear after the application exists."
        updateMethod="PATCH"
        onChanged={() => setRefreshKey((key) => key + 1)}
      />

      <div className="form-grid">
        <SectionCard title={`Register release metadata (${environment})`} description="Known versions for this environment: version, build number, channel keys, release notes and a developer-configured update URL. This never hosts or downloads application binaries.">
          <div className="form-grid">
            <div className="field"><label htmlFor="rel-version">Version</label><input id="rel-version" type="text" value={registerForm.version} onChange={(event) => setRegisterForm({ ...registerForm, version: event.target.value })} placeholder="2.1.0" disabled={busy || !writable} /></div>
            <div className="field"><label htmlFor="rel-build">Build number</label><input id="rel-build" type="text" value={registerForm.buildNumber} onChange={(event) => setRegisterForm({ ...registerForm, buildNumber: event.target.value })} placeholder="1" disabled={busy || !writable} /></div>
            <div className="field"><label htmlFor="rel-channels">Channel keys</label><input id="rel-channels" type="text" value={registerForm.channelKeys} onChange={(event) => setRegisterForm({ ...registerForm, channelKeys: event.target.value })} placeholder="production, beta" disabled={busy || !writable} /></div>
            <div className="field"><label htmlFor="rel-url">Update URL (optional, http/https)</label><input id="rel-url" type="text" value={registerForm.updateURL} onChange={(event) => setRegisterForm({ ...registerForm, updateURL: event.target.value })} placeholder="https://developer.example.com/releases/2.1.0" disabled={busy || !writable} /></div>
            <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="rel-notes">Release notes</label><textarea id="rel-notes" rows={3} value={registerForm.releaseNotes} onChange={(event) => setRegisterForm({ ...registerForm, releaseNotes: event.target.value })} disabled={busy || !writable} /></div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void submitRelease()} disabled={busy || !writable || !selectedApplicationId}>{busy ? "Saving…" : "Register release"}</button>
          </div>
          {loading && releases.length === 0 ? (
            <LoadingState label="Loading releases…" />
          ) : releases.length === 0 ? (
            <EmptyState title="No releases registered" description="Register known versions so update policies and release channels can reference them." />
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Version</th><th>Build</th><th>Channels</th><th>Update URL</th><th>Published</th><th>Notes</th></tr></thead>
                <tbody>
                  {releases.map((release) => (
                    <tr key={release.id}>
                      <td className="mono">{release.version}</td>
                      <td className="mono">{release.buildNumber}</td>
                      <td>{release.channelKeys.length ? release.channelKeys.join(", ") : "—"}</td>
                      <td className="cell-wrap">{release.updateURL ? <span className="mono">{release.updateURL}</span> : "—"}</td>
                      <td>{release.publishedBy} · {formatDateTime(release.publishedAt)}</td>
                      <td className="cell-wrap">{release.releaseNotes || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Promote channel overrides" description="Copy compatible feature flag and configuration overrides from one channel to another. Incompatible flag values and secret-like configuration entries are skipped.">
          <div className="form-grid">
            <div className="field">
              <label htmlFor="promo-from">From channel</label>
              <select id="promo-from" value={promoteForm.from} onChange={(event) => setPromoteForm({ ...promoteForm, from: event.target.value })} disabled={busy || !writable}>
                <option value="">Select…</option>
                {channels.map((channel) => <option key={channel.id} value={channel.key}>{channel.name} ({channel.key})</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="promo-to">To channel</label>
              <select id="promo-to" value={promoteForm.to} onChange={(event) => setPromoteForm({ ...promoteForm, to: event.target.value })} disabled={busy || !writable}>
                <option value="">Select…</option>
                {channels.map((channel) => <option key={channel.id} value={channel.key}>{channel.name} ({channel.key})</option>)}
              </select>
            </div>
            <div className="field checkbox-row" style={{ gridColumn: "1 / -1" }}>
              <input id="promo-confirm" type="checkbox" checked={promoteForm.confirm} onChange={(event) => setPromoteForm({ ...promoteForm, confirm: event.target.checked })} disabled={busy || !writable} />
              <label htmlFor="promo-confirm">I confirm that source overrides will be merged into the target channel&apos;s overrides.</label>
            </div>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void promote()} disabled={busy || !writable || !promoteForm.from || !promoteForm.to || !promoteForm.confirm}>{busy ? "Promoting…" : "Promote overrides"}</button>
          </div>
          {promotion ? (
            <div className="banner banner-success">
              Promoted {promotion.from} → {promotion.to}. Feature flags: {promotion.promotedFeatureFlags.join(", ") || "none"}. Configuration: {promotion.promotedConfiguration.join(", ") || "none"}. Skipped: {promotion.skipped.join(", ") || "none"}.
            </div>
          ) : null}
        </SectionCard>
      </div>
    </div>
  );
}

export default function ReleaseChannelsPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="Release Channels" description="Channel policies, restrictions and compatible override promotion." />
        <ReleaseContent />
      </div>
    </AppShell>
  );
}
