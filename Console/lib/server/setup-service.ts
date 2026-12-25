import crypto from "node:crypto";
import type { ServerConfig } from "../env";
import { hashPassword, publicKeyFromPrivate, randomToken } from "./crypto";
import { ApiError, StorageFailureError, ValidationError } from "./errors";
import type { SetupChecklistRecord } from "./advanced-models";
import type { BlobStorageManager } from "./storage";
import type { ProvisioningService } from "./service";
import type { AdvancedService } from "./advanced-service";
import type { AppControlService } from "./app-control-service";
import type { VercelManager } from "./vercel";
import type { ApplicationRecord } from "./models";

export const SCHEMA_VERSION = 1;

export interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  done: boolean;
  detail?: string;
}

export interface OnboardingView {
  steps: OnboardingStep[];
  completed: boolean;
  vercel: Awaited<ReturnType<VercelManager["view"]>>;
  storage: { configured: boolean; reachable: boolean; namespace: string; latencyMs: number; error: string | null; checkedAt: string };
  firstApplication: ApplicationRecord | null;
  apManagerSnippet: string | null;
  checklist: SetupChecklistRecord;
}

/** First-launch setup, credential generation, migrations and onboarding state. */
export class SetupService {
  constructor(
    private readonly storage: BlobStorageManager,
    private readonly config: ServerConfig,
    private readonly core: ProvisioningService,
    private readonly advanced: AdvancedService,
    private readonly control: AppControlService,
    private readonly vercel: VercelManager,
    private readonly now: () => Date = () => new Date()
  ) {}

  private checklistPath = "system/setup/checklist.json";

  async checklist(): Promise<SetupChecklistRecord> {
    const stored = await this.storage.readJson<SetupChecklistRecord>(this.checklistPath);
    if (stored) return stored.value;
    return {
      schemaVersion: 1,
      credentialsGeneratedAt: null,
      storageVerifiedAt: null,
      firstApplicationAt: null,
      apManagerConfigGeneratedAt: null,
      onboardingCompletedAt: null,
      updatedAt: this.now().toISOString(),
    };
  }

  private async saveChecklist(patch: Partial<SetupChecklistRecord>): Promise<SetupChecklistRecord> {
    const base = await this.checklist();
    const result = await this.storage.updateJson<SetupChecklistRecord>(this.checklistPath, (current, now) => ({
      ...(current ?? base),
      ...patch,
      schemaVersion: 1,
      updatedAt: now,
    }));
    if (!result) throw new StorageFailureError("Setup checklist update did not complete.");
    return result.value;
  }

  async markStep(step: string, actor: string): Promise<SetupChecklistRecord> {
    const now = this.now().toISOString();
    const allowed: Record<string, Partial<SetupChecklistRecord>> = {
      credentials: { credentialsGeneratedAt: now },
      storage: { storageVerifiedAt: now },
      first_application: { firstApplicationAt: now },
      apmanager: { apManagerConfigGeneratedAt: now },
      completed: { onboardingCompletedAt: now },
    };
    const patch = allowed[step];
    if (!patch) throw new ValidationError("Unknown onboarding step.");
    const updated = await this.saveChecklist(patch);
    await this.advanced.audit("setup.step_marked", null, null, "setup", step, actor, {});
    return updated;
  }

  /** Generates fresh credentials for .env.local. Values are returned once and never persisted. */
  async generateCredentials(): Promise<{ signingKeyId: string; env: Record<string, string>; notes: string[] }> {
    const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const privateBase64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
    const publicBase64 = publicKeyFromPrivate(privateBase64);
    const adminPassword = `apk_${randomToken(18)}`;
    const date = this.now();
    const signingKeyId = `key-${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const env: Record<string, string> = {
      AP_ADMIN_USERNAME: this.config.adminUsername || "admin",
      AP_ADMIN_PASSWORD_HASH: hashPassword(adminPassword),
      AP_SESSION_SECRET: randomToken(36),
      AP_CODE_HASH_SECRET: randomToken(36),
      AP_SIGNING_PRIVATE_KEY: privateBase64,
      AP_SIGNING_PUBLIC_KEY: publicBase64,
      AP_SIGNING_KEY_ID: signingKeyId,
      AP_SERVER_URL: this.config.serverURL,
      AP_ADMIN_ROLE: "owner",
    };
    await this.saveChecklist({ credentialsGeneratedAt: date.toISOString() });
    await this.advanced.audit("setup.credentials_generated", null, null, "setup", "credentials", "admin", {});
    return {
      signingKeyId,
      env,
      notes: [
        `Generated administrator password (shown once, store it now): ${adminPassword}`,
        "Copy the values into Console/.env.local, keep BLOB_READ_WRITE_TOKEN from your own Vercel Blob store, and restart the console.",
        "These values replace the existing credentials. Existing signing keys remain trusted only if you keep them in AP_ADDITIONAL_PUBLIC_KEYS.",
        "Secrets are never stored by the console and cannot be shown again.",
      ],
    };
  }

  apManagerSnippet(application: ApplicationRecord, environment: "development" | "beta" | "production"): string {
    const insecure = this.config.serverURL.startsWith("http://");
    return `import Foundation
import Observation
import AppProvisionKit

@MainActor
@Observable
final class APManager {
    static let shared = APManager()
    let provision: APProvisionManager
    private(set) var accessState: APAccessState = .uninitialized

    init() {
        let configuration = APConfiguration(
            applicationID: "${application.id}",
            bundleIdentifier: "${application.bundleIdentifier}",
            environment: .${environment},
            serverURL: URL(string: "${this.config.serverURL}")!,
            trustedSigningKeys: [
                APTrustedSigningKey(
                    keyID: "${this.config.signingKeyId}",
                    publicKeyBase64: "${this.config.signingPublicKey}"
                )
            ]${insecure ? ",\n            allowsInsecureHTTP: true // development server only" : ""}
        )
        provision = APProvisionManager(configuration: configuration)
    }

    func initialize() async {
        accessState = await provision.initialize()
    }

    func redeem(_ code: String) async throws {
        accessState = try await provision.redeemCode(code)
    }

    func refresh() async {
        accessState = await provision.refreshAccess()
    }
}`;
  }

  async onboarding(): Promise<OnboardingView> {
    const [vercel, storageHealth, apps, checklist] = await Promise.all([
      this.vercel.view(),
      this.core.storageHealth(),
      this.core.applications.list(),
      this.checklist(),
    ]);
    const firstApplication = apps[0] ?? null;
    const steps: OnboardingStep[] = [
      { id: "vercel-account", title: "Connect your Vercel account", description: "Connect with OAuth (if configured) or a manual access token. Credentials stay server-side and encrypted.", done: vercel.connected && Boolean(vercel.account), detail: vercel.connected ? `Connected as ${vercel.account?.username ?? "unknown"}` : vercel.blobTokenConfigured ? "Using the manually configured BLOB_READ_WRITE_TOKEN in .env.local." : undefined },
      { id: "vercel-scope", title: "Select an account or team", description: "Choose the personal account or team that owns the project and Blob store.", done: Boolean(vercel.scope), detail: vercel.scope ? `${vercel.scope.type === "team" ? "Team" : "Personal"}: ${vercel.scope.name}` : undefined },
      { id: "vercel-project", title: "Connect a Vercel project", description: "Select an existing project or create one (with explicit approval).", done: Boolean(vercel.project), detail: vercel.project ? `${vercel.project.name} (${vercel.project.id})` : undefined },
      { id: "blob-store", title: "Configure your private Blob store", description: "Create or select a private Blob store, then set BLOB_READ_WRITE_TOKEN in Console/.env.local.", done: Boolean(vercel.blobStore) || vercel.blobTokenConfigured, detail: vercel.blobStore ? `${vercel.blobStore.name} (${vercel.blobStore.access ?? "private"})` : vercel.blobTokenConfigured ? "BLOB_READ_WRITE_TOKEN is configured." : undefined },
      { id: "security-credentials", title: "Generate security credentials", description: "Generate signing keys, secrets and an admin password hash for your environment.", done: Boolean(checklist.credentialsGeneratedAt) || (apps.length > 0 && storageHealth.reachable), detail: checklist.credentialsGeneratedAt ? "Credentials were generated on this server." : undefined },
      { id: "storage-verified", title: "Verify persistent storage", description: "Write, read back and delete a probe object in your private Blob store.", done: storageHealth.configured && storageHealth.reachable, detail: storageHealth.configured ? (storageHealth.reachable ? `Reachable in ${storageHealth.latencyMs} ms` : storageHealth.error ?? "Unreachable") : "BLOB_READ_WRITE_TOKEN is missing." },
      { id: "first-application", title: "Register your first application", description: "Create an application with its environments and default access policy.", done: apps.length > 0, detail: firstApplication ? `${firstApplication.name} (${firstApplication.id})` : undefined },
      { id: "apmanager-config", title: "Generate your APManager.swift configuration", description: "Copy the developer-owned APManager configuration for your application.", done: Boolean(firstApplication) && Boolean(checklist.apManagerConfigGeneratedAt), detail: firstApplication ? "Snippet available below." : "Register an application first." },
    ];
    const completed = steps.every((step) => step.done);
    if (completed && !checklist.onboardingCompletedAt) {
      await this.saveChecklist({ firstApplicationAt: checklist.firstApplicationAt ?? this.now().toISOString(), onboardingCompletedAt: this.now().toISOString() }).catch(() => undefined);
    }
    return {
      steps,
      completed,
      vercel,
      storage: { configured: storageHealth.configured, reachable: storageHealth.reachable, namespace: storageHealth.namespace, latencyMs: storageHealth.latencyMs, error: storageHealth.error, checkedAt: storageHealth.checkedAt },
      firstApplication,
      apManagerSnippet: firstApplication ? this.apManagerSnippet(firstApplication, "production") : null,
      checklist,
    };
  }

  /** Applies backward-compatible schema migrations and validates existing records. */
  async runMigrations(): Promise<{ schemaVersion: number; alreadyApplied: boolean; checked: number; invalid: string[]; appliedAt: string; notes: string[] }> {
    const markerPath = `system/migrations/v${SCHEMA_VERSION}.json`;
    const existing = await this.storage.readJson<{ version: number; appliedAt: string }>(markerPath);
    const apps = await this.core.applications.list();
    const invalid: string[] = [];
    let checked = 0;
    for (const app of apps) {
      if (app.schemaVersion !== 1 || !app.id || !app.bundleIdentifier) invalid.push(`applications/${app.id}/metadata.json`);
      checked += 1;
      for (const environment of app.environments) {
        const policy = await this.core.policies.get(app.id, environment).catch(() => null);
        if (!policy || policy.schemaVersion !== 1) invalid.push(`applications/${app.id}/environments/${environment}/policy.json`);
        checked += 1;
      }
    }
    const appliedAt = existing?.value.appliedAt ?? this.now().toISOString();
    if (!existing) {
      await this.storage.put(markerPath, {
        schemaVersion: 1,
        version: SCHEMA_VERSION,
        appliedAt,
        notes: [
          "Baseline migration v1: existing records already use schemaVersion 1 in the app-provision-kit/v1 namespace.",
          "Extended records use optional fields so older records remain readable without rewriting.",
          "New subsystems store individual JSON objects per record under their documented prefixes.",
        ],
      });
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      alreadyApplied: Boolean(existing),
      checked,
      invalid,
      appliedAt,
      notes: [
        "No destructive transforms were required.",
        "Per-record schemaVersion fields are validated on read; invalid records fail the request instead of being guessed.",
      ],
    };
  }

  /** Summarizes storage usage per namespace without loading record bodies twice. */
  async storageSummary(): Promise<{ namespace: string; health: Awaited<ReturnType<ProvisioningService["storageHealth"]>>; counts: Record<string, number>; objects: number }> {
    const health = await this.core.storageHealth();
    const prefixes = ["applications/", "audit/", "events/", "webhooks/", "security/", "system/"];
    const counts: Record<string, number> = {};
    let objects = 0;
    for (const prefix of prefixes) {
      let cursor: string | undefined;
      let count = 0;
      for (let page = 0; page < 200; page += 1) {
        const result = await this.storage.driver.list(this.storage.path(prefix), cursor);
        count += result.blobs.length;
        if (!result.hasMore || !result.cursor) break;
        cursor = result.cursor;
      }
      counts[prefix.replace(/\/$/, "")] = count;
      objects += count;
    }
    return { namespace: health.namespace, health, counts, objects };
  }

  async verifyStorage(actor: string): Promise<{ reachable: boolean; latencyMs: number; error: string | null; checklist: SetupChecklistRecord }> {
    const health = await this.core.storageHealth();
    if (!health.configured) throw new ApiError(503, "storage_not_configured", "Persistent Vercel Blob storage is not configured. Set BLOB_READ_WRITE_TOKEN in Console/.env.local.");
    const checklist = health.reachable ? await this.saveChecklist({ storageVerifiedAt: this.now().toISOString() }) : await this.checklist();
    await this.advanced.audit("setup.storage_verified", null, null, "storage", null, actor, { reachable: health.reachable, latencyMs: health.latencyMs });
    return { reachable: health.reachable, latencyMs: health.latencyMs, error: health.error, checklist };
  }
}
