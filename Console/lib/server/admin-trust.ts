import crypto from "node:crypto";
import type { AdminRole } from "./advanced-models";
import type { AdministratorRecord } from "./advanced-models";
import type { ServerConfig } from "../env";
import { constantTimeEqual, hashPassword, randomId, sha256Hex, verifyPassword } from "./crypto";
import { ApiError, ConflictError, NotFoundError, ValidationError } from "./errors";
import type { BlobStorageManager } from "./storage";

export const ADMIN_ROLES: AdminRole[] = ["owner", "admin", "operator", "viewer"];

const ROLE_RANK: Record<AdminRole, number> = { viewer: 1, operator: 2, admin: 3, owner: 4 };

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (HMAC-SHA1, 30 second period, 6 digits) compatible with standard authenticator apps. */
export function totpCode(secretBase32: string, timestampSeconds: number, digits = 6, period = 30): string {
  const counter = Math.floor(timestampSeconds / period);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac("sha1", base32Decode(secretBase32)).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function verifyTotp(secretBase32: string, code: string, nowMs: number = Date.now(), window = 1): boolean {
  if (!/^[0-9]{6}$/.test(code)) return false;
  const nowSeconds = Math.floor(nowMs / 1000);
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = totpCode(secretBase32, nowSeconds + offset * 30);
    if (constantTimeEqual(candidate, code)) return true;
  }
  return false;
}

export function buildOtpAuthUri(username: string, secret: string, issuer = "AppProvisionKit"): string {
  const label = encodeURIComponent(`${issuer}:${username}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: "6", period: "30" });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function roleAllows(role: AdminRole, required: AdminRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

/** Encrypts the TOTP secret at rest with a server-secret-derived key. */
function encrypt(value: string, secret: string): string {
  const key = crypto.createHash("sha256").update(`apk:admin-mfa:${secret}`, "utf8").digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
}

function decrypt(payload: string, secret: string): string {
  const [version, iv, tag, body] = payload.split(".");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("Unsupported MFA payload.");
  const key = crypto.createHash("sha256").update(`apk:admin-mfa:${secret}`, "utf8").digest();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

export interface AdministratorView {
  username: string;
  role: AdminRole;
  source: "environment" | "stored";
  mfaEnabled: boolean;
  passwordUpdatedAt: string | null;
  updatedAt: string | null;
}

export class AdministratorRepository {
  constructor(private readonly storage: BlobStorageManager, private readonly config: ServerConfig, private readonly now: () => Date = () => new Date()) {}

  private path(username: string): string {
    return `system/administrators/${sha256Hex(username.toLowerCase()).slice(0, 32)}.json`;
  }

  private envRole(): AdminRole {
    const raw = (process.env.AP_ADMIN_ROLE ?? "owner").trim().toLowerCase();
    return (ADMIN_ROLES as string[]).includes(raw) ? (raw as AdminRole) : "owner";
  }

  async listStored(): Promise<AdministratorRecord[]> {
    const records = await this.storage.listJson<AdministratorRecord>("system/administrators/");
    return records.map((record) => record.value);
  }

  async getStored(username: string): Promise<AdministratorRecord | null> {
    const record = await this.storage.readJson<AdministratorRecord>(this.path(username));
    if (record && record.value.username.toLowerCase() === username.toLowerCase()) return record.value;
    return null;
  }

  async effective(username: string): Promise<{ role: AdminRole; passwordHash: string; totpEnabled: boolean; totpSecret: string | null; source: "environment" | "stored"; record: AdministratorRecord | null }> {
    const stored = await this.getStored(username);
    if (stored) {
      if (!stored.role) return { role: "viewer", passwordHash: "", totpEnabled: false, totpSecret: null, source: "stored", record: stored };
      // A stored record for the environment administrator can exist only to hold MFA state.
      // A null password hash means the password still comes from AP_ADMIN_PASSWORD_HASH.
      const usesEnvironmentPassword = stored.passwordHash === null || stored.passwordHash === undefined || stored.passwordHash === "";
      return {
        role: stored.role,
        passwordHash: usesEnvironmentPassword && stored.username === this.config.adminUsername ? this.config.adminPasswordHash : stored.passwordHash ?? "",
        totpEnabled: stored.totpEnabled,
        totpSecret: stored.totpSecret,
        source: "stored",
        record: stored,
      };
    }
    if (username === this.config.adminUsername) {
      return { role: this.envRole(), passwordHash: this.config.adminPasswordHash, totpEnabled: false, totpSecret: null, source: "environment", record: null };
    }
    return { role: "viewer", passwordHash: "", totpEnabled: false, totpSecret: null, source: "stored", record: null };
  }

  async roleFor(username: string): Promise<AdminRole> {
    const info = await this.effective(username);
    if (info.source === "environment" && info.record === null && username !== this.config.adminUsername) return "viewer";
    if (info.passwordHash === "" && info.record === null && username !== this.config.adminUsername) return "viewer";
    return info.role;
  }

  private async save(record: AdministratorRecord): Promise<AdministratorRecord> {
    await this.storage.put(this.path(record.username), record);
    return record;
  }

  async seekLogin(username: string): Promise<{ exists: boolean; passwordHash: string; totpEnabled: boolean; totpSecret: string | null }> {
    const info = await this.effective(username);
    const exists = info.record !== null || (username === this.config.adminUsername && info.passwordHash !== "");
    return { exists, passwordHash: info.passwordHash, totpEnabled: info.totpEnabled, totpSecret: info.totpSecret };
  }

  async verifyPasswordFor(username: string, password: string): Promise<boolean> {
    const login = await this.seekLogin(username);
    if (!login.exists || !login.passwordHash) return false;
    return verifyPassword(password, login.passwordHash);
  }

  async list(): Promise<AdministratorView[]> {
    const views: AdministratorView[] = [];
    const stored = await this.listStored();
    const seen = new Set<string>();
    for (const record of stored) {
      seen.add(record.username.toLowerCase());
      views.push({
        username: record.username,
        role: record.role,
        source: "stored",
        mfaEnabled: record.totpEnabled,
        passwordUpdatedAt: record.passwordUpdatedAt,
        updatedAt: record.updatedAt,
      });
    }
    if (!seen.has(this.config.adminUsername.toLowerCase())) {
      views.unshift({ username: this.config.adminUsername, role: this.envRole(), source: "environment", mfaEnabled: false, passwordUpdatedAt: null, updatedAt: null });
    }
    return views.sort((a, b) => a.username.localeCompare(b.username));
  }

  async createAdministrator(input: { username: unknown; password: unknown; role: unknown }, actor: string): Promise<AdministratorView> {
    const username = typeof input.username === "string" ? input.username.trim().toLowerCase() : "";
    if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username)) throw new ValidationError("Administrator usernames use lowercase letters, digits, dots, underscores or hyphens (3-64 characters).");
    const password = typeof input.password === "string" ? input.password : "";
    if (password.length < 12 || password.length > 200) throw new ValidationError("Administrator passwords must be at least 12 characters long.");
    if (!ADMIN_ROLES.includes(input.role as AdminRole)) throw new ValidationError("role must be owner, admin, operator, or viewer.");
    const existing = await this.getStored(username);
    if (existing || username === this.config.adminUsername.toLowerCase()) throw new ConflictError("An administrator with this username already exists.", "duplicate_administrator");
    const stored = await this.listStored();
    if (stored.length >= 20) throw new ConflictError("The maximum number of administrators has been reached.", "administrator_limit");
    const now = this.now().toISOString();
    const record: AdministratorRecord = {
      schemaVersion: 1,
      username,
      role: input.role as AdminRole,
      passwordHash: hashPassword(password),
      totpEnabled: false,
      totpSecret: null,
      totpPendingSecret: null,
      passwordUpdatedAt: now,
      updatedAt: now,
      updatedBy: actor,
    };
    await this.save(record);
    return { username, role: record.role, source: "stored", mfaEnabled: false, passwordUpdatedAt: now, updatedAt: now };
  }

  async updateRole(username: string, roleInput: unknown, actor: string): Promise<AdministratorView> {
    if (!ADMIN_ROLES.includes(roleInput as AdminRole)) throw new ValidationError("role must be owner, admin, operator, or viewer.");
    const record = await this.getStored(username);
    if (!record) throw new ValidationError("Only stored administrator accounts can change roles. The environment administrator role is set with AP_ADMIN_ROLE.");
    if (record.username === actor && roleInput !== "owner") {
      const owners = (await this.listStored()).filter((item) => item.role === "owner");
      if (owners.length <= 1) throw new ConflictError("The last owner account cannot be demoted.", "last_owner");
    }
    const now = this.now().toISOString();
    const next: AdministratorRecord = { ...record, role: roleInput as AdminRole, updatedAt: now, updatedBy: actor };
    await this.save(next);
    return { username: record.username, role: next.role, source: "stored", mfaEnabled: next.totpEnabled, passwordUpdatedAt: next.passwordUpdatedAt, updatedAt: now };
  }

  async deleteAdministrator(username: string, actor: string): Promise<void> {
    const record = await this.getStored(username);
    if (!record) throw new NotFoundError("The stored administrator account was not found.");
    if (record.username === actor) throw new ConflictError("You cannot delete your own account.", "self_delete");
    if (record.role === "owner") {
      const owners = (await this.listStored()).filter((item) => item.role === "owner");
      if (owners.length <= 1) throw new ConflictError("The last owner account cannot be deleted.", "last_owner");
    }
    await this.storage.delete(this.path(username));
  }

  /** Rotates the current administrator's password after verifying the current one. */
  async rotatePassword(username: string, currentPassword: unknown, newPassword: unknown): Promise<AdministratorRecord> {
    if (typeof currentPassword !== "string" || typeof newPassword !== "string") throw new ValidationError("currentPassword and newPassword are required.");
    if (!(await this.verifyPasswordFor(username, currentPassword))) throw new ApiError(403, "invalid_current_password", "The current password is not correct.");
    if (newPassword.length < 12 || newPassword.length > 200) throw new ValidationError("New passwords must be at least 12 characters long.");
    if (newPassword === currentPassword) throw new ValidationError("The new password must differ from the current password.");
    const existing = await this.getStored(username);
    const now = this.now().toISOString();
    const record: AdministratorRecord = existing
      ? { ...existing, passwordHash: hashPassword(newPassword), passwordUpdatedAt: now, updatedAt: now, updatedBy: username }
      : {
          schemaVersion: 1,
          username,
          role: (await this.effective(username)).role,
          passwordHash: hashPassword(newPassword),
          totpEnabled: false,
          totpSecret: null,
          totpPendingSecret: null,
          passwordUpdatedAt: now,
          updatedAt: now,
          updatedBy: username,
        };
    return this.save(record);
  }

  async beginMfaSetup(username: string, password: unknown): Promise<{ secret: string; otpauthUri: string }> {
    if (typeof password !== "string" || !(await this.verifyPasswordFor(username, password))) {
      throw new ApiError(403, "invalid_current_password", "The current password is required to set up multifactor authentication.");
    }
    const secret = base32Encode(crypto.randomBytes(20));
    const existing = await this.getStored(username);
    const now = this.now().toISOString();
    const record: AdministratorRecord = existing
      ? { ...existing, totpPendingSecret: secret, updatedAt: now, updatedBy: username }
      : {
          schemaVersion: 1,
          username,
          role: (await this.effective(username)).role,
          passwordHash: null,
          totpEnabled: false,
          totpSecret: null,
          totpPendingSecret: secret,
          passwordUpdatedAt: null,
          updatedAt: now,
          updatedBy: username,
        };
    await this.save(record);
    return { secret, otpauthUri: buildOtpAuthUri(username, secret) };
  }

  async confirmMfa(username: string, code: unknown): Promise<AdministratorView> {
    if (typeof code !== "string") throw new ValidationError("A 6-digit authenticator code is required.");
    const record = await this.getStored(username);
    if (!record?.totpPendingSecret) throw new ConflictError("Start multifactor authentication setup first.", "mfa_setup_not_started");
    if (!verifyTotp(record.totpPendingSecret, code.replace(/\s/g, ""), this.now().getTime())) {
      throw new ValidationError("The authenticator code is not valid.");
    }
    const now = this.now().toISOString();
    const next: AdministratorRecord = {
      ...record,
      totpEnabled: true,
      totpSecret: encrypt(record.totpPendingSecret, this.config.sessionSecret),
      totpPendingSecret: null,
      updatedAt: now,
      updatedBy: username,
    };
    await this.save(next);
    return { username: next.username, role: next.role, source: "stored", mfaEnabled: true, passwordUpdatedAt: next.passwordUpdatedAt, updatedAt: now };
  }

  async disableMfa(username: string, code: unknown, password: unknown): Promise<AdministratorView> {
    if (typeof password !== "string" || !(await this.verifyPasswordFor(username, password))) {
      throw new ApiError(403, "invalid_current_password", "The current password is required to disable multifactor authentication.");
    }
    const record = await this.getStored(username);
    if (!record?.totpEnabled || !record.totpSecret) throw new ConflictError("Multifactor authentication is not enabled.", "mfa_not_enabled");
    const secret = decrypt(record.totpSecret, this.config.sessionSecret);
    if (typeof code !== "string" || !verifyTotp(secret, code.replace(/\s/g, ""), this.now().getTime())) {
      throw new ValidationError("The authenticator code is not valid.");
    }
    const now = this.now().toISOString();
    const next: AdministratorRecord = { ...record, totpEnabled: false, totpSecret: null, totpPendingSecret: null, updatedAt: now, updatedBy: username };
    await this.save(next);
    return { username: next.username, role: next.role, source: "stored", mfaEnabled: false, passwordUpdatedAt: next.passwordUpdatedAt, updatedAt: now };
  }

  async verifySecondFactor(username: string, code: string): Promise<boolean> {
    const info = await this.effective(username);
    if (!info.totpEnabled || !info.totpSecret) return true;
    try {
      const secret = decrypt(info.totpSecret, this.config.sessionSecret);
      return verifyTotp(secret, code.replace(/\s/g, ""), this.now().getTime());
    } catch {
      return false;
    }
  }
}

export function newAdministratorId(): string {
  return randomId("ap_adm", 8);
}
