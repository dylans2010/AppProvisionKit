import crypto from "node:crypto";
import type { ServerConfig } from "../env";
import { ApiError, ValidationError } from "./errors";
import { randomId, randomToken, sha256Hex } from "./crypto";
import type { VercelConnectionRecord } from "./advanced-models";
import type { BlobStorageManager } from "./storage";

const DEFAULT_VERCEL_API = "https://api.vercel.com";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface VercelUser {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
}

export interface VercelTeam {
  id: string;
  slug: string;
  name: string;
}

export interface VercelProject {
  id: string;
  name: string;
}

export interface VercelStore {
  id: string;
  name: string;
  type: string;
  region: string | null;
  access: string | null;
  status: string | null;
  projects: { projectId: string; name: string | null }[];
}

export interface VercelScope {
  type: "personal" | "team";
  id: string | null;
  slug: string;
  name: string;
}

export interface VercelConnectionView {
  connected: boolean;
  authMethod: "oauth" | "token" | null;
  status: VercelConnectionRecord["status"];
  account: VercelConnectionRecord["account"];
  scope: VercelScope | null;
  project: VercelProject | null;
  blobStore: VercelConnectionRecord["blobStore"];
  tokenFingerprint: string | null;
  lastValidatedAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  updatedAt: string | null;
  oauthAvailable: boolean;
  blobTokenConfigured: boolean;
}

export class VercelApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "VercelApiError";
    this.status = status;
  }
}

function deriveKey(sessionSecret: string): Buffer {
  return crypto.createHash("sha256").update(`apk:vercel-credentials:${sessionSecret}`, "utf8").digest();
}

export function encryptSecret(plaintext: string, sessionSecret: string): string {
  const key = deriveKey(sessionSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptSecret(payload: string, sessionSecret: string): string {
  const [version, ivPart, tagPart, dataPart] = payload.split(".");
  if (version !== "v1" || !ivPart || !tagPart || !dataPart) throw new Error("Unsupported credential payload.");
  const key = deriveKey(sessionSecret);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivPart, "base64url"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataPart, "base64url")), decipher.final()]).toString("utf8");
}

interface RawVercelUser {
  id?: string;
  username?: string;
  email?: string | null;
  name?: string | null;
}

/** Thin client for the documented Vercel REST API (https://vercel.com/docs/rest-api). */
export class VercelApiClient {
  constructor(private readonly accessToken: string) {}

  private async request<T>(path: string, options: { method?: string; body?: Record<string, unknown>; teamId?: string | null; form?: Record<string, string> } = {}): Promise<T> {
    const apiBase = process.env.AP_VERCEL_API_BASE_URL?.trim() || DEFAULT_VERCEL_API;
    const url = new URL(path, apiBase.endsWith("/") ? apiBase : `${apiBase}/`);
    if (options.teamId) url.searchParams.set("teamId", options.teamId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/json",
      };
      let body: string | undefined;
      if (options.form) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        body = new URLSearchParams(options.form).toString();
      } else if (options.body) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(options.body);
      }
      const response = await fetch(url, {
        method: options.method ?? "GET",
        headers,
        body,
        signal: controller.signal,
        cache: "no-store",
      });
      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      if (!response.ok) {
        const candidate = parsed as { error?: { code?: string; message?: string }; message?: string } | null;
        const message = candidate?.error?.message ?? candidate?.message ?? `Vercel API returned HTTP ${response.status}.`;
        throw new VercelApiError(response.status, String(message).slice(0, 300));
      }
      return (parsed ?? {}) as T;
    } catch (error) {
      if (error instanceof VercelApiError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new VercelApiError(504, "Vercel API request timed out.");
      }
      throw new VercelApiError(502, "Could not reach the Vercel API.");
    } finally {
      clearTimeout(timer);
    }
  }

  async getUser(): Promise<VercelUser> {
    const result = await this.request<{ user?: RawVercelUser }>("/v2/user");
    const user = result.user;
    if (!user?.id || !user.username) throw new VercelApiError(502, "Vercel API returned an unexpected user response.");
    return { id: user.id, username: user.username, email: user.email ?? null, name: user.name ?? null };
  }

  async getTeams(): Promise<VercelTeam[]> {
    const result = await this.request<{ teams?: { id?: string; slug?: string; name?: string }[] }>("/v2/teams?limit=100");
    return (result.teams ?? [])
      .filter((team) => typeof team.id === "string" && typeof team.slug === "string")
      .map((team) => ({ id: team.id as string, slug: team.slug as string, name: team.name ?? (team.slug as string) }));
  }

  async listProjects(teamId: string | null): Promise<VercelProject[]> {
    const result = await this.request<{ projects?: { id?: string; name?: string }[] }>("/v10/projects?limit=100", { teamId });
    return (result.projects ?? [])
      .filter((project) => typeof project.id === "string" && typeof project.name === "string")
      .map((project) => ({ id: project.id as string, name: project.name as string }));
  }

  async createProject(name: string, teamId: string | null): Promise<VercelProject> {
    const result = await this.request<{ id?: string; name?: string }>("/v11/projects", {
      method: "POST",
      teamId,
      body: { name, framework: null },
    });
    if (!result.id || !result.name) throw new VercelApiError(502, "Vercel did not return the created project.");
    return { id: result.id, name: result.name };
  }

  async listStores(teamId: string | null): Promise<VercelStore[]> {
    const result = await this.request<{ stores?: Record<string, unknown>[] }>("/v1/storage/stores", { teamId });
    return (result.stores ?? [])
      .map((store) => this.mapStore(store))
      .filter((store): store is VercelStore => store !== null);
  }

  async getStore(storeId: string, teamId: string | null): Promise<VercelStore> {
    const result = await this.request<{ store?: Record<string, unknown> }>(`/v1/storage/stores/${encodeURIComponent(storeId)}`, { teamId });
    const store = result.store ? this.mapStore(result.store) : null;
    if (!store) throw new VercelApiError(502, "Vercel did not return the requested store.");
    return store;
  }

  private mapStore(raw: Record<string, unknown>): VercelStore | null {
    if (typeof raw.id !== "string") return null;
    const projectsRaw = Array.isArray(raw.projectsMetadata) ? (raw.projectsMetadata as Record<string, unknown>[]) : [];
    const projects = projectsRaw
      .filter((item) => typeof item.projectId === "string")
      .map((item) => ({ projectId: item.projectId as string, name: typeof item.name === "string" ? item.name : null }));
    const region = typeof raw.region === "string" ? raw.region : typeof raw.region === "object" && raw.region !== null ? ((raw.region as { name?: string }).name ?? null) : null;
    return {
      id: raw.id,
      name: typeof raw.name === "string" ? raw.name : raw.id,
      type: typeof raw.type === "string" ? raw.type : "blob",
      region,
      access: typeof raw.access === "string" ? raw.access : null,
      status: typeof raw.status === "string" ? raw.status : null,
      projects,
    };
  }

  async createBlobStore(input: { name: string; region?: string | null; projectId?: string | null; teamId: string | null }): Promise<VercelStore> {
    const body: Record<string, unknown> = { name: input.name, access: "private" };
    if (input.region) body.region = input.region;
    if (input.projectId) body.projectId = input.projectId;
    const result = await this.request<{ store?: Record<string, unknown> }>("/storage/stores/blob", {
      method: "POST",
      teamId: input.teamId,
      body,
    });
    const store = result.store ? this.mapStore(result.store) : null;
    if (!store) throw new VercelApiError(502, "Vercel did not return the created Blob store.");
    return store;
  }

  /** Checks whether the project has a Blob read/write token variable without returning its value. */
  async projectHasBlobToken(projectId: string, teamId: string | null): Promise<boolean> {
    const result = await this.request<{ envs?: { key?: string }[] }>(`/v10/projects/${encodeURIComponent(projectId)}/env`, { teamId });
    return (result.envs ?? []).some((item) => item.key === "BLOB_READ_WRITE_TOKEN");
  }
}

export class VercelManager {
  private readonly storage: BlobStorageManager;
  private readonly config: ServerConfig;

  constructor(storage: BlobStorageManager, config: ServerConfig) {
    this.storage = storage;
    this.config = config;
  }

  private connectionPath = "system/vercel/connection.json";

  oauthAvailable(): boolean {
    return Boolean(process.env.AP_VERCEL_CLIENT_ID && process.env.AP_VERCEL_CLIENT_SECRET);
  }

  private emptyConnection(): VercelConnectionRecord {
    return {
      schemaVersion: 1,
      connected: false,
      authMethod: null,
      accessTokenEncrypted: null,
      tokenFingerprint: null,
      account: null,
      scope: null,
      project: null,
      blobStore: null,
      status: "disconnected",
      lastValidatedAt: null,
      lastError: null,
      connectedAt: null,
      updatedAt: new Date().toISOString(),
      updatedBy: "system",
    };
  }

  private async load(): Promise<VercelConnectionRecord> {
    const stored = await this.storage.readJson<VercelConnectionRecord>(this.connectionPath);
    return stored?.value ?? this.emptyConnection();
  }

  private async save(record: VercelConnectionRecord): Promise<VercelConnectionRecord> {
    const stored = await this.storage.updateJson<VercelConnectionRecord>(this.connectionPath, () => record);
    if (!stored) throw new ApiError(503, "vercel_state_failed", "The Vercel connection state could not be saved.");
    return stored.value;
  }

  async view(): Promise<VercelConnectionView> {
    const record = await this.load();
    return {
      connected: record.connected,
      authMethod: record.authMethod,
      status: record.status,
      account: record.account,
      scope: record.scope,
      project: record.project,
      blobStore: record.blobStore,
      tokenFingerprint: record.tokenFingerprint,
      lastValidatedAt: record.lastValidatedAt,
      lastError: record.lastError,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
      oauthAvailable: this.oauthAvailable(),
      blobTokenConfigured: Boolean(this.config.blobToken),
    };
  }

  private async tokenFor(record: VercelConnectionRecord): Promise<string> {
    if (!record.connected || !record.accessTokenEncrypted) {
      throw new ApiError(409, "vercel_not_connected", "Connect a Vercel account first.");
    }
    try {
      return decryptSecret(record.accessTokenEncrypted, this.config.sessionSecret);
    } catch {
      throw new ApiError(409, "vercel_credentials_unreadable", "Stored Vercel credentials could not be decrypted. Disconnect and reconnect.");
    }
  }

  private teamId(record: VercelConnectionRecord): string | null {
    return record.scope?.type === "team" ? record.scope.id : null;
  }

  private async withRecord<T>(operation: (record: VercelConnectionRecord, client: VercelApiClient) => Promise<T>, actor: string): Promise<T> {
    const record = await this.load();
    const token = await this.tokenFor(record);
    const client = new VercelApiClient(token);
    try {
      return await operation(record, client);
    } catch (error) {
      if (error instanceof VercelApiError && (error.status === 401 || error.status === 403)) {
        await this.save({
          ...record,
          status: "invalid",
          lastError: `Vercel rejected the stored credentials (${error.status}). Reconnect the account or update the token.`,
          updatedAt: new Date().toISOString(),
          updatedBy: actor,
        });
        throw new ApiError(409, "vercel_credentials_invalid", "Vercel rejected the stored credentials. Reconnect your Vercel account.");
      }
      if (error instanceof VercelApiError) {
        throw new ApiError(502, "vercel_api_error", error.message);
      }
      throw error;
    }
  }

  async connectWithToken(tokenInput: string, actor: string): Promise<VercelConnectionView> {
    const token = tokenInput.trim();
    if (token.length < 20 || token.length > 500 || /\s/.test(token)) {
      throw new ValidationError("Enter a valid Vercel access token.");
    }
    const client = new VercelApiClient(token);
    let user: VercelUser;
    try {
      user = await client.getUser();
    } catch (error) {
      if (error instanceof VercelApiError && (error.status === 401 || error.status === 403)) {
        throw new ApiError(400, "vercel_token_invalid", "Vercel rejected this access token.");
      }
      throw new ApiError(502, "vercel_api_error", error instanceof Error ? error.message : "Could not validate the token with Vercel.");
    }
    const now = new Date().toISOString();
    await this.save({
      schemaVersion: 1,
      connected: true,
      authMethod: "token",
      accessTokenEncrypted: encryptSecret(token, this.config.sessionSecret),
      tokenFingerprint: sha256Hex(token).slice(0, 12),
      account: user,
      scope: null,
      project: null,
      blobStore: null,
      status: "connected",
      lastValidatedAt: now,
      lastError: null,
      connectedAt: now,
      updatedAt: now,
      updatedBy: actor,
    });
    return this.view();
  }

  async beginOAuth(actor: string): Promise<{ authorizeUrl: string; stateExpiresAt: string }> {
    const clientId = process.env.AP_VERCEL_CLIENT_ID;
    const clientSecret = process.env.AP_VERCEL_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new ApiError(409, "vercel_oauth_not_configured", "Vercel OAuth is not configured on this server. Use a manual access token instead, or set AP_VERCEL_CLIENT_ID and AP_VERCEL_CLIENT_SECRET.");
    }
    const redirectUri = process.env.AP_VERCEL_REDIRECT_URI?.trim() || `${this.config.serverURL}/api/v1/admin/vercel/callback`;
    const state = randomToken(24);
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();
    await this.storage.createJson(`system/vercel/oauth-state/${sha256Hex(state)}.json`, {
      schemaVersion: 1,
      stateHash: sha256Hex(state),
      actor,
      createdAt: new Date().toISOString(),
      expiresAt,
    });
    const url = new URL("https://vercel.com/oauth/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("state", state);
    return { authorizeUrl: url.toString(), stateExpiresAt: expiresAt };
  }

  async completeOAuth(code: string, state: string, actor: string): Promise<VercelConnectionView> {
    const clientId = process.env.AP_VERCEL_CLIENT_ID;
    const clientSecret = process.env.AP_VERCEL_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new ApiError(409, "vercel_oauth_not_configured", "Vercel OAuth is not configured on this server.");
    }
    if (!code || !state) throw new ValidationError("OAuth callback is missing required parameters.");
    const statePath = `system/vercel/oauth-state/${sha256Hex(state)}.json`;
    const storedState = await this.storage.readJson<{ expiresAt: string; actor: string }>(statePath);
    await this.storage.delete(statePath).catch(() => undefined);
    if (!storedState || new Date(storedState.value.expiresAt).getTime() <= Date.now()) {
      throw new ValidationError("The OAuth state is invalid or expired. Start the connection again.");
    }
    if (storedState.value.actor !== actor) {
      throw new ApiError(403, "oauth_state_mismatch", "The OAuth state does not belong to this administrator session.");
    }
    const redirectUri = process.env.AP_VERCEL_REDIRECT_URI?.trim() || `${this.config.serverURL}/api/v1/admin/vercel/callback`;
    const apiBase = process.env.AP_VERCEL_API_BASE_URL?.trim() || DEFAULT_VERCEL_API;
    const tokenUrl = new URL("/v2/oauth/access_token", apiBase.endsWith("/") ? apiBase : `${apiBase}/`);
    const exchange = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }).toString(),
      cache: "no-store",
    }).catch(() => null);
    if (!exchange) throw new ApiError(502, "vercel_api_error", "Could not reach the Vercel API.");
    const payload = (await exchange.json().catch(() => null)) as { access_token?: string; error?: string; error_description?: string } | null;
    if (!exchange.ok || !payload?.access_token) {
      throw new ApiError(400, "vercel_oauth_failed", payload?.error_description ?? payload?.error ?? "Vercel rejected the OAuth code.");
    }
    const client = new VercelApiClient(payload.access_token);
    let user: VercelUser;
    try {
      user = await client.getUser();
    } catch {
      throw new ApiError(502, "vercel_api_error", "Could not load the Vercel account for the new OAuth token.");
    }
    const now = new Date().toISOString();
    await this.save({
      schemaVersion: 1,
      connected: true,
      authMethod: "oauth",
      accessTokenEncrypted: encryptSecret(payload.access_token, this.config.sessionSecret),
      tokenFingerprint: sha256Hex(payload.access_token).slice(0, 12),
      account: user,
      scope: null,
      project: null,
      blobStore: null,
      status: "connected",
      lastValidatedAt: now,
      lastError: null,
      connectedAt: now,
      updatedAt: now,
      updatedBy: actor,
    });
    return this.view();
  }

  async disconnect(actor: string): Promise<VercelConnectionView> {
    const record = await this.load();
    await this.save({
      ...this.emptyConnection(),
      updatedAt: new Date().toISOString(),
      updatedBy: actor,
      lastValidatedAt: record.lastValidatedAt,
    });
    return this.view();
  }

  async listScopes(actor: string): Promise<{ personal: VercelScope; teams: VercelTeam[] }> {
    return this.withRecord(async (record, client) => {
      const user = await client.getUser();
      const teams = await client.getTeams();
      if (!record.account || record.account.id !== user.id) {
        await this.save({ ...record, account: user, updatedAt: new Date().toISOString(), updatedBy: actor });
      }
      return {
        personal: { type: "personal", id: null, slug: user.username, name: user.name ?? user.username },
        teams,
      };
    }, actor);
  }

  async selectScope(input: { type: "personal" | "team"; id: string | null; slug: string; name: string }, actor: string): Promise<VercelConnectionView> {
    return this.withRecord(async (record, client) => {
      const user = await client.getUser();
      const personal: VercelScope = { type: "personal", id: null, slug: user.username, name: user.name ?? user.username };
      let scope: VercelScope;
      if (input.type === "personal") {
        scope = personal;
      } else {
        const teams = await client.getTeams();
        const match = teams.find((team) => team.id === input.id);
        if (!match) throw new ValidationError("The selected team is not available to this Vercel account.");
        scope = { type: "team", id: match.id, slug: match.slug, name: match.name };
      }
      const next: VercelConnectionRecord = {
        ...record,
        account: user,
        scope,
        project: null,
        blobStore: null,
        status: "connected",
        lastError: null,
        lastValidatedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
      await this.save(next);
      return this.view();
    }, actor);
  }

  async listProjects(actor: string): Promise<VercelProject[]> {
    const record = await this.load();
    if (!record.scope) throw new ApiError(409, "vercel_scope_required", "Select a personal account or team first.");
    return this.withRecord((current, client) => client.listProjects(this.teamId(current)), actor);
  }

  async createProject(nameInput: string, confirm: boolean, actor: string): Promise<VercelConnectionView> {
    const name = nameInput.trim();
    if (!/^[a-z0-9][a-z0-9._-]{1,99}$/.test(name)) throw new ValidationError("Project name must use lowercase letters, digits, dots, hyphens or underscores.");
    if (!confirm) throw new ValidationError("Project creation requires explicit confirmation (confirm: true).");
    return this.withRecord(async (record, client) => {
      if (!record.scope) throw new ApiError(409, "vercel_scope_required", "Select a personal account or team first.");
      const project = await client.createProject(name, this.teamId(record));
      await this.save({ ...record, project, status: "connected", lastError: null, updatedAt: new Date().toISOString(), updatedBy: actor });
      return this.view();
    }, actor);
  }

  async selectProject(projectId: string, name: string, actor: string): Promise<VercelConnectionView> {
    return this.withRecord(async (record, client) => {
      if (!record.scope) throw new ApiError(409, "vercel_scope_required", "Select a personal account or team first.");
      const projects = await client.listProjects(this.teamId(record));
      const match = projects.find((item) => item.id === projectId);
      if (!match) throw new ValidationError("The selected project is not available in this scope.");
      await this.save({
        ...record,
        project: { id: match.id, name: match.name || name },
        status: "connected",
        lastError: null,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      return this.view();
    }, actor);
  }

  async listStores(actor: string): Promise<VercelStore[]> {
    return this.withRecord(async (record, client) => {
      const stores = await client.listStores(this.teamId(record));
      return stores.filter((store) => store.type === "blob");
    }, actor);
  }

  async createBlobStore(input: { name: string; region?: string | null; projectId?: string | null; connectProject?: boolean }, confirm: boolean, actor: string): Promise<VercelConnectionView> {
    if (!confirm) throw new ValidationError("Blob store creation requires explicit confirmation (confirm: true).");
    const name = input.name.trim();
    if (name.length < 5 || name.length > 70) throw new ValidationError("Blob store name must be 5 to 70 characters long.");
    return this.withRecord(async (record, client) => {
      if (!record.scope) throw new ApiError(409, "vercel_scope_required", "Select a personal account or team first.");
      const projectId = input.projectId ?? (input.connectProject === false ? null : record.project?.id ?? null);
      if (!projectId) throw new ValidationError("Select a project before creating a Blob store, or pass projectId.");
      const store = await client.createBlobStore({ name, region: input.region ?? null, projectId, teamId: this.teamId(record) });
      await this.save({
        ...record,
        blobStore: { id: store.id, name: store.name, region: store.region, access: store.access ?? "private" },
        status: "connected",
        lastError: null,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      return this.view();
    }, actor);
  }

  async selectStore(storeId: string, actor: string): Promise<VercelConnectionView> {
    return this.withRecord(async (record, client) => {
      const store = await client.getStore(storeId, this.teamId(record));
      if (store.type !== "blob") throw new ValidationError("The selected store is not a Blob store.");
      await this.save({
        ...record,
        blobStore: { id: store.id, name: store.name, region: store.region, access: store.access ?? "private" },
        status: "connected",
        lastError: null,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      return this.view();
    }, actor);
  }

  async validate(actor: string): Promise<VercelConnectionView> {
    return this.withRecord(async (record, client) => {
      const user = await client.getUser();
      let scope = record.scope;
      if (scope?.type === "team") {
        const teams = await client.getTeams();
        if (!teams.some((team) => team.id === scope?.id)) scope = null;
      }
      const now = new Date().toISOString();
      await this.save({
        ...record,
        account: user,
        scope,
        status: "connected",
        lastError: null,
        lastValidatedAt: now,
        updatedAt: now,
        updatedBy: actor,
      });
      return this.view();
    }, actor);
  }

  async projectBlobTokenStatus(actor: string): Promise<{ hasBlobToken: boolean; projectId: string | null }> {
    const record = await this.load();
    if (!record.project) return { hasBlobToken: false, projectId: null };
    const has = await this.withRecord(async (current, client) => {
      const projectId = current.project?.id;
      if (!projectId) return false;
      return client.projectHasBlobToken(projectId, this.teamId(current));
    }, actor);
    return { hasBlobToken: has, projectId: record.project.id };
  }
}

export function vercelId(prefix: string): string {
  return randomId(prefix, 8);
}
