"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { CopyBlock } from "@/components/CopyBlock";
import { NoApplicationCard, PageHeader, SectionCard } from "@/components/PageBits";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice, LoadingState } from "@/components/ui";
import { formatDateTime, messageOf, sysUrl } from "@/lib/client/console";

interface SnippetResponse {
  snippet: string;
  applicationId: string;
  environment: string;
}

const ACCESSORS = [
  ["features", "Remote feature flags: isEnabled(_:default:), string(_:default:), integer(_:default:), number(_:default:), json(_:default:) and typed flag snapshots."],
  ["remoteConfiguration", "Typed remote configuration: integer/bool/string/url/array/dictionary accessors and decode(_:as:default:) for Codable models."],
  ["capabilities", "Custom capabilities: has(_:), activeCapabilities, typed APCapabilityID values such as .cloudSync and .developerTools."],
  ["profiles", "Evaluated provisioning profiles from the verified snapshot, with deterministic precedence and explicit deny handling."],
  ["groups", "Server-authoritative group membership metadata. Client-supplied groups are never trusted."],
  ["releases", "Resolved release channel, eligibility and channel policy."],
  ["updates", "Update policy state: currentState, requirement level, versions, release notes and update URL."],
  ["rollouts", "Deterministic rollout evaluation and assignment helpers."],
  ["maintenance", "Maintenance state, restricted access and emergency policy state."],
  ["announcements", "Active announcements and local dismissal state."],
  ["accessRequests", "Request access without a code: submit, status, cancel and claim an approved request."],
  ["devices", "Installation keys and proof of possession: challenge-response with CryptoKit P-256 keys in Keychain."],
  ["sessions", "Authorization state, session verification and refresh."],
  ["state", "ApplicationStateManager that publishes verified snapshots atomically."],
  ["events", "Unified event stream: for await event in manager.events { … } with bounded buffering."],
  ["diagnostics", "Structured, redacted diagnostics, policy simulator and test-only simulations."],
  ["security", "Client-side security policy view and diagnostics."],
];

function SdkContent() {
  const { selectedApplicationId, environment, request, notify } = useConsole();
  const [snippet, setSnippet] = useState<SnippetResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marked, setMarked] = useState(false);

  const load = useCallback(async () => {
    if (!selectedApplicationId) {
      setSnippet(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await request<SnippetResponse>(sysUrl("setup/snippet", { applicationId: selectedApplicationId, environment }));
      setSnippet(data);
    } catch (err) {
      setError(messageOf(err, "Could not generate the APManager.swift configuration."));
      setSnippet(null);
    } finally {
      setLoading(false);
    }
  }, [request, selectedApplicationId, environment]);

  useEffect(() => {
    void load();
  }, [load]);

  const markCopied = async () => {
    try {
      await request(sysUrl("setup/mark"), { method: "POST", body: { step: "apmanager" } });
      setMarked(true);
      notify("APManager configuration step marked complete.", "success");
    } catch (err) {
      notify(messageOf(err, "Could not mark the onboarding step."), "error");
    }
  };

  const usage = `import AppProvisionKit

// Everything is reached through the developer-owned APManager.
await manager.initialize()
await manager.redeem("APK-XXXX-XXXX-XXXX")

let enabled = await manager.provision.features.isEnabled("new.search.engine", default: false)
let interval = await manager.provision.remoteConfiguration.integer("refresh.interval", default: 60)
let permitted = await manager.provision.capabilities.has("experimental.features")
let update = await manager.provision.updates.currentState
let announcements = await manager.provision.announcements.active

for await event in manager.provision.events {
    switch event {
    case .accessStateChanged(let state):
        // Developer handles authorization changes.
        break
    case .featureFlagsUpdated:
        // Developer refreshes affected functionality.
        break
    case .remoteConfigurationUpdated:
        // Developer applies configuration.
        break
    case .authorizationRevoked:
        // Developer restricts application access.
        break
    default:
        break
    }
}`;

  return (
    <div className="stack">
      {!selectedApplicationId ? (
        <NoApplicationCard />
      ) : (
        <>
          <div className="banner banner-info">
            AppProvisionKit is a headless Swift 6 package. It contains no SwiftUI, UIKit or AppKit views and no example app: developers remain fully responsible for their application&apos;s interface. Configure it with your own backend URL — there is no shared infrastructure owned by AppProvisionKit. For {environment}, the snippet below uses the currently selected application and environment.
          </div>
          {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
          {loading && !snippet ? (
            <LoadingState label="Generating APManager.swift configuration…" />
          ) : snippet ? (
            <SectionCard
              title="APManager.swift configuration"
              description={`Generated ${formatDateTime(new Date().toISOString())} for ${snippet.applicationId} (${snippet.environment}). Keep this file in your app target. Replace the bundle identifier with your app's actual bundle identifier.`}
              actions={<button type="button" className="btn btn-sm" onClick={() => void markCopied()} disabled={marked}>{marked ? "Marked complete" : "Mark step complete"}</button>}
            >
              <CopyBlock value={snippet.snippet} label="Copy APManager.swift" />
              <p className="field-hint">The snippet contains only public values: application ID, backend URL, environment, signing key ID and public key. Never embed administrative credentials, Blob tokens or signing private keys in the app.</p>
              <div className="row">
                <Badge tone="neutral">Swift 6</Badge>
                <Badge tone="neutral">No third-party dependencies</Badge>
                <Badge tone="neutral">Headless — no UI</Badge>
                <Link href="/signing-keys" className="btn btn-sm">Signing keys &amp; rotation</Link>
              </div>
            </SectionCard>
          ) : null}

          <SectionCard title="Subsystem accessors on manager.provision" description="Subsystems are created lazily by APProvisionManager. Developers never initialize subsystems manually, and the package does not require singleton usage.">
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Accessor</th><th>Responsibility</th></tr></thead>
                <tbody>
                  {ACCESSORS.map(([name, description]) => (
                    <tr key={name}><td className="mono">manager.provision.{name}</td><td className="cell-wrap">{description}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard>

          <SectionCard title="Typical usage" description="Example code for the developer-owned APManager and the unified event stream. Final APIs and full examples are documented in Documentation/.">
            <CopyBlock value={usage} label="Copy example" />
          </SectionCard>

          <SectionCard title="Documentation" description="Markdown documentation lives in the repository Documentation directory, and API reference documentation is in the DocC catalog (Sources/AppProvisionKit/Documentation.docc).">
            <ul style={{ margin: 0, paddingLeft: 18, columns: 2, display: "block" }}>
              {["ProvisioningProfiles.md", "AccessGroups.md", "Capabilities.md", "AdvancedAccessCodes.md", "CodeTemplates.md", "CodeCampaigns.md", "UniversalAccessCodes.md", "AccessRequests.md", "FeatureFlags.md", "RemoteConfiguration.md", "ReleaseChannels.md", "UpdatePolicies.md", "GradualRollouts.md", "Maintenance.md", "Announcements.md", "ScheduledOperations.md", "DeviceTrust.md", "ProofOfPossession.md", "NativeIntegrations.md", "SecurityCenter.md", "Webhooks.md", "ApplicationSnapshots.md", "EventObservation.md", "Diagnostics.md", "StorageArchitecture.md", "InfrastructureLimitations.md", "VercelIntegration.md", "SelfHosting.md"].map((file) => (
                <li key={file} className="mono" style={{ marginBottom: 6 }}>Documentation/{file}</li>
              ))}
            </ul>
            <div className="row">
              <Link href="/api-documentation" className="btn btn-sm">API Documentation</Link>
            </div>
          </SectionCard>
        </>
      )}
    </div>
  );
}

export default function SdkIntegrationPage() {
  return (
    <AppShell>
      <div className="stack">
        <PageHeader title="SDK Integration" description="Generate your APManager.swift configuration and connect the Swift package to your backend." />
        <SdkContent />
      </div>
    </AppShell>
  );
}
