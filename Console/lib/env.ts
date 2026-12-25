export interface ServerConfig {
  blobToken: string;
  adminUsername: string;
  adminPasswordHash: string;
  sessionSecret: string;
  codeHashSecret: string;
  signingPrivateKey: string;
  signingPublicKey: string;
  signingKeyId: string;
  serverURL: string;
  additionalPublicKeys: { keyId: string; publicKeyBase64: string }[];
}

export const REQUIRED_ENV_VARS = [
  "BLOB_READ_WRITE_TOKEN",
  "AP_ADMIN_USERNAME",
  "AP_ADMIN_PASSWORD_HASH",
  "AP_SESSION_SECRET",
  "AP_CODE_HASH_SECRET",
  "AP_SIGNING_PRIVATE_KEY",
  "AP_SIGNING_PUBLIC_KEY",
  "AP_SIGNING_KEY_ID",
  "AP_SERVER_URL",
] as const;

export type ConfigReadResult =
  | { ok: true; config: ServerConfig }
  | { ok: false; missing: string[]; invalid: string[] };

function parseAdditionalKeys(raw: string | undefined): { keyId: string; publicKeyBase64: string }[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is { keyId: string; publicKeyBase64: string } =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as Record<string, unknown>).keyId === "string" &&
          typeof (item as Record<string, unknown>).publicKeyBase64 === "string"
      )
      .map((item) => ({ keyId: item.keyId, publicKeyBase64: item.publicKeyBase64 }));
  } catch {
    return [];
  }
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ConfigReadResult {
  const missing: string[] = [];
  const invalid: string[] = [];
  const get = (name: string): string => (env[name] ?? "").trim();
  for (const name of REQUIRED_ENV_VARS) {
    if (!get(name)) missing.push(name);
  }
  const sessionSecret = get("AP_SESSION_SECRET");
  if (sessionSecret && sessionSecret.length < 32) {
    invalid.push("AP_SESSION_SECRET must be at least 32 characters.");
  }
  const codeSecret = get("AP_CODE_HASH_SECRET");
  if (codeSecret && codeSecret.length < 32) {
    invalid.push("AP_CODE_HASH_SECRET must be at least 32 characters.");
  }
  const passwordHash = get("AP_ADMIN_PASSWORD_HASH");
  if (passwordHash && !passwordHash.startsWith("scrypt$")) {
    invalid.push("AP_ADMIN_PASSWORD_HASH must use the scrypt$N$r$p$salt$hash format.");
  }
  const serverURL = get("AP_SERVER_URL");
  if (serverURL) {
    try {
      const parsed = new URL(serverURL);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        invalid.push("AP_SERVER_URL must use http or https.");
      }
    } catch {
      invalid.push("AP_SERVER_URL is not a valid URL.");
    }
  }
  if (missing.length > 0 || invalid.length > 0) {
    return { ok: false, missing, invalid };
  }
  return {
    ok: true,
    config: {
      blobToken: get("BLOB_READ_WRITE_TOKEN"),
      adminUsername: get("AP_ADMIN_USERNAME"),
      adminPasswordHash: passwordHash,
      sessionSecret,
      codeHashSecret: codeSecret,
      signingPrivateKey: get("AP_SIGNING_PRIVATE_KEY"),
      signingPublicKey: get("AP_SIGNING_PUBLIC_KEY"),
      signingKeyId: get("AP_SIGNING_KEY_ID"),
      serverURL: serverURL.replace(/\/+$/, ""),
      additionalPublicKeys: parseAdditionalKeys(env.AP_ADDITIONAL_PUBLIC_KEYS),
    },
  };
}

export class ConfigurationError extends Error {
  readonly missing: string[];
  readonly invalid: string[];
  constructor(missing: string[], invalid: string[]) {
    const parts: string[] = [];
    if (missing.length) parts.push(`missing: ${missing.join(", ")}`);
    if (invalid.length) parts.push(`invalid: ${invalid.join(" ")}`);
    super(`AppProvisionKit server configuration is incomplete (${parts.join("; ")}).`);
    this.name = "ConfigurationError";
    this.missing = missing;
    this.invalid = invalid;
  }
}

export function requireConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const result = readConfig(env);
  if (!result.ok) {
    throw new ConfigurationError(result.missing, result.invalid);
  }
  return result.config;
}

export const STORAGE_NAMESPACE = "app-provision-kit/v1";
