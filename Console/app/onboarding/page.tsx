"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { CopyBlock } from "@/components/CopyBlock";
import { PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice, LoadingState } from "@/components/ui";
import { canWrite, formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  done: boolean;
  detail?: string;
}

interface OnboardingView {
  steps: OnboardingStep[];
  completed: boolean;
  vercel: {
    connected: boolean;
    account: { username: string } | null;
    scope: { name: string } | null;
    project: { name: string } | null;
    blobStore: { name: string } | null;
    oauthAvailable: boolean;
    blobTokenConfigured: boolean;
    lastError: string | null;
  };
  storage: { configured: boolean; reachable: boolean; namespace: string; latencyMs: number; error: string | null; checkedAt: string };
  firstApplication: { id: string; name: string; bundleIdentifier: string } | null;
  apManagerSnippet: string | null;
  checklist: { credentialsGeneratedAt: string | null; storageVerifiedAt: string | null; apManagerConfigGeneratedAt: string | null; onboardingCompletedAt: string | null };
}

interface GeneratedCredentials {
  signingKeyId: string;
  env: Record<string, string>;
  notes: string[];
}

const ONBOARDING_DISMISSED_KEY = "apk.onboardingDismissed";

function OnboardingContent() {
  const { request, notify, session } = useConsole();
  const router = useRouter();
  const writable = canWrite(session);
  const [view, setView] = useState<OnboardingView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [generated, setGenerated] = useState<GeneratedCredentials | null>(null);
  const [snippetMarked, setSnippetMarked] = useState(false);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await request<OnboardingView>(sysUrl("setup/onboarding"));
      setView(data);
    } catch (err) {
      setError(messageOf(err, "Could not load the setup checklist."));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const generateCredentials = async () => {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      const data = await request<GeneratedCredentials>(sysUrl("setup/credentials"), { method: "POST", body: {} });
      setGenerated(data);
      notify("New server credentials generated. Copy them into Console/.env.local now — they are shown once.", "success");
      await load();
    } catch (err) {
      setError(messageOf(err, "Could not generate credentials."));
    } finally {
      setBusy(false);
    }
  };

  const verifyStorage = async () => {
    if (!writable) return;
    setBusy(true);
    setError(null);
    setStorageMessage(null);
    try {
      const data = await request<{ reachable: boolean; latencyMs: number; error: string | null }>(sysUrl("setup/verify-storage"), { method: "POST", body: {} });
      setStorageMessage(data.reachable ? `Persistent storage verified in ${data.latencyMs} ms.` : `Storage probe failed: ${data.error ?? "unknown error"}`);
      await load();
    } catch (err) {
      setError(messageOf(err, "Storage verification failed."));
    } finally {
      setBusy(false);
    }
  };

  const markStep = async (step: string, successMessage: string) => {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      await request(sysUrl("setup/mark"), { method: "POST", body: { step } });
      notify(successMessage, "success");
      if (step === "apmanager") setSnippetMarked(true);
      await load();
    } catch (err) {
      setError(messageOf(err, "Could not update the setup checklist."));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    await markStep("completed", "Setup marked complete.");
    try {
      window.sessionStorage.removeItem(ONBOARDING_DISMISSED_KEY);
    } catch {
      // ignore
    }
    router.push("/dashboard");
  };

  const skip = () => {
    try {
      window.sessionStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
    } catch {
      // ignore
    }
    router.push("/dashboard");
  };

  // Next.js expands `$name` references in .env values, so escape each `$` and quote the value.
  const envLine = (key: string, value: string) => (value.includes("$") ? `${key}="${value.replace(/\$/g, "\\$")}"` : `${key}=${value}`);
  const envText = generated
    ? [
        "# Copy into Console/.env.local, then restart the console. Shown once.",
        ...Object.entries(generated.env).map(([key, value]) => envLine(key, value)),
        "BLOB_READ_WRITE_TOKEN=<read/write token of your own private Vercel Blob store>",
      ].join("\n")
    : "";

  if (loading && !view) return <LoadingState label="Loading setup checklist…" />;

  return (
    <div className="stack">
      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {!writable ? <div className="banner banner-info">Your role is read-only. Setup changes require the admin role.</div> : null}

      {view ? (
        <>
          <div className={`banner ${view.completed ? "banner-success" : "banner-info"}`}>
            {view.completed
              ? "All setup steps are complete. You can always return to this checklist from System Health."
              : "Complete these steps to run AppProvisionKit entirely on your own Vercel infrastructure. Every step uses real server state; you can leave and come back at any time."}
          </div>

          <div className="stack">
            {view.steps.map((step, index) => {
              const linkTarget: Record<string, string> = { "vercel-account": "/settings/vercel", "vercel-scope": "/settings/vercel", "vercel-project": "/settings/vercel", "blob-store": "/settings/vercel", "first-application": "/applications" };
              return (
                <div className="card" key={step.id}>
                  <div className="card-body stack" style={{ gap: 10 }}>
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                      <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
                        <span className="brand-mark" aria-hidden="true" style={{ background: step.done ? "var(--success, #1f7a4d)" : undefined }}>{step.done ? "✓" : index + 1}</span>
                        <div>
                          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                            <strong>{step.title}</strong>
                            <Badge tone={step.done ? "success" : "warning"}>{step.done ? "done" : "pending"}</Badge>
                          </div>
                          <p className="page-description" style={{ margin: "4px 0 0" }}>{step.description}</p>
                          {step.detail ? <p className="field-hint" style={{ marginTop: 4 }}>{step.detail}</p> : null}
                        </div>
                      </div>
                      <div className="row">
                        {linkTarget[step.id] ? <Link href={linkTarget[step.id]} className="btn btn-sm">{step.id === "first-application" ? "Applications" : "Open Vercel Integration"}</Link> : null}
                      </div>
                    </div>

                    {step.id === "security-credentials" ? (
                      <div className="stack" style={{ gap: 8 }}>
                        <div className="row">
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => void generateCredentials()} disabled={busy || !writable}>{busy ? "Working…" : generated ? "Generate again" : "Generate security credentials"}</button>
                          <span className="field-hint">Creates a new signing key pair, session secret, code hash secret and administrator password hash. Shown once.</span>
                        </div>
                        {generated ? (
                          <CopyBlock
                            value={envText}
                            label="Copy .env.local values"
                            secret
                            warning="These secrets replace the current server credentials. Save them in Console/.env.local (or your hosting environment variables) and restart the console now. They cannot be shown again."
                          />
                        ) : null}
                      </div>
                    ) : null}

                    {step.id === "storage-verified" ? (
                      <div className="stack" style={{ gap: 8 }}>
                        <div className="row">
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => void verifyStorage()} disabled={busy || !writable}>{busy ? "Checking…" : "Verify persistent storage"}</button>
                          <span className="field-hint">Writes, reads back and deletes a probe object in your private Blob store. Requires BLOB_READ_WRITE_TOKEN in the server environment.</span>
                        </div>
                        {storageMessage ? <div className={`banner ${view.storage.reachable ? "banner-success" : "banner-error"}`} role="status">{storageMessage}</div> : null}
                        {!view.storage.configured ? (
                          <div className="banner banner-warning">BLOB_READ_WRITE_TOKEN is missing. Create or select a Blob store in Vercel Integration, copy its read/write token into Console/.env.local, and restart the console.</div>
                        ) : null}
                      </div>
                    ) : null}

                    {step.id === "apmanager-config" ? (
                      view.apManagerSnippet ? (
                        <div className="stack" style={{ gap: 8 }}>
                          <CopyBlock value={view.apManagerSnippet} label="Copy APManager.swift" warning="Public configuration only: application ID, backend URL, signing key ID and public key. Never put server credentials in your app." />
                          <div className="row">
                            <Link href="/sdk-integration" className="btn btn-sm">Open SDK Integration</Link>
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => void markStep("apmanager", "APManager configuration step marked complete.")} disabled={busy || !writable || snippetMarked || view.steps.find((item) => item.id === "apmanager-config")?.done}>{view.steps.find((item) => item.id === "apmanager-config")?.done ? "Marked complete" : "Mark configuration copied"}</button>
                          </div>
                        </div>
                      ) : (
                        <p className="field-hint">Register your first application to generate the APManager.swift configuration snippet.</p>
                      )
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <SectionCard title="Finish setup" description="Mark onboarding complete to stop showing this checklist on sign-in. You can reopen it any time.">
            <div className="row" style={{ flexWrap: "wrap" }}>
              <button type="button" className="btn btn-primary" onClick={() => void finish()} disabled={busy || !writable}>{busy ? "Saving…" : "Finish setup"}</button>
              <button type="button" className="btn" onClick={skip}>Skip for now</button>
              <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Reload checklist</button>
              {view.checklist.onboardingCompletedAt ? <span className="field-hint">Completed {formatDateTime(view.checklist.onboardingCompletedAt)}</span> : null}
            </div>
          </SectionCard>
        </>
      ) : null}
    </div>
  );
}

export default function OnboardingPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader
          title="Set up your AppProvisionKit infrastructure"
          description="Connect your own Vercel account, private Blob store, credentials and first application. No infrastructure is shared with or owned by the AppProvisionKit creator."
          actions={<Link href="/dashboard" className="btn btn-sm">Go to Dashboard</Link>}
        />
        <OnboardingContent />
      </div>
    </AppShell>
  );
}
