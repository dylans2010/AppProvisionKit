import crypto from "node:crypto";

export interface ScryptParameters {
  N: number;
  r: number;
  p: number;
  keyLength: number;
}

const DEFAULT_SCRYPT: ScryptParameters = { N: 16384, r: 8, p: 1, keyLength: 64 };

export function base64url(input: Buffer | string): string {
  const buffer = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64url(input: string): Buffer {
  let value = input.replace(/-/g, "+").replace(/_/g, "/");
  while (value.length % 4 !== 0) value += "=";
  return Buffer.from(value, "base64");
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function hmacSha256Hex(secret: string, input: string): string {
  return crypto.createHmac("sha256", secret).update(input, "utf8").digest("hex");
}

export function hmacSha256Base64url(secret: string, input: string): string {
  return base64url(crypto.createHmac("sha256", secret).update(input, "utf8").digest());
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.randomBytes(bytes));
}

export function randomId(prefix: string, bytes = 12): string {
  return `${prefix}_${crypto.randomBytes(bytes).toString("hex")}`;
}

/** Hashes an administrator password using scrypt in the format scrypt$N$r$p$saltHex$hashHex. */
export function hashPassword(password: string, params: ScryptParameters = DEFAULT_SCRYPT): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, params.keyLength, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * 1024 * 1024,
  });
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** Verifies an administrator password against a stored scrypt hash in constant time. */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  if (N < 1024 || N > 1_048_576 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const salt = Buffer.from(parts[4], "hex");
  const expected = Buffer.from(parts[5], "hex");
  if (salt.length === 0 || expected.length === 0) return false;
  let derived: Buffer;
  try {
    derived = crypto.scryptSync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: 256 * 1024 * 1024,
    });
  } catch {
    return false;
  }
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/** Normalizes a code according to its case-sensitivity. */
export function normalizeCode(code: string, caseSensitive: boolean): string {
  const trimmed = code.trim();
  return caseSensitive ? trimmed : trimmed.toUpperCase();
}

/** Keyed lookup hash used as the storage file name for a code. */
export function codeLookupHash(secret: string, applicationId: string, environment: string, normalizedCode: string): string {
  return hmacSha256Hex(secret, `code-index:v1:${applicationId}:${environment}:${normalizedCode}`);
}

/** scrypt verifier for an access code. A per-code salt prevents cross-record correlation. */
export function hashAccessCode(normalizedCode: string, params: ScryptParameters = DEFAULT_SCRYPT): { algorithm: "scrypt"; salt: string; hash: string } {
  return hashSecret(normalizedCode, params);
}

/** Generates a salted scrypt digest for any low- or high-entropy secret. */
export function hashSecret(secret: string, params: ScryptParameters = DEFAULT_SCRYPT): { algorithm: "scrypt"; salt: string; hash: string } {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, params.keyLength, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * 1024 * 1024,
  });
  return { algorithm: "scrypt", salt: salt.toString("hex"), hash: derived.toString("hex") };
}

/** Verifies an access code against a stored salted scrypt digest. */
export function verifyAccessCode(normalizedCode: string, digest: { salt: string; hash: string }): boolean {
  const salt = Buffer.from(digest.salt, "hex");
  const expected = Buffer.from(digest.hash, "hex");
  if (salt.length === 0 || expected.length === 0) return false;
  let derived: Buffer;
  try {
    derived = crypto.scryptSync(normalizedCode, salt, expected.length, {
      N: DEFAULT_SCRYPT.N,
      r: DEFAULT_SCRYPT.r,
      p: DEFAULT_SCRYPT.p,
      maxmem: 128 * 1024 * 1024,
    });
  } catch {
    return false;
  }
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/** Imports an uncompressed P-256 public key (65 bytes, 0x04 || X || Y) from base64. */
export function importP256PublicKey(x963Base64: string): crypto.KeyObject {
  const x963 = Buffer.from(x963Base64, "base64");
  if (x963.length !== 65 || x963[0] !== 0x04) {
    throw new Error("Invalid P-256 public key: expected 65-byte uncompressed point.");
  }
  const spkiPrefix = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");
  return crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, x963]),
    format: "der",
    type: "spki",
  });
}

/** Imports a PKCS#8 DER P-256 private key from base64. */
export function importP256PrivateKey(pkcs8Base64: string): crypto.KeyObject {
  const der = Buffer.from(pkcs8Base64, "base64");
  const key = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ec") {
    throw new Error("Signing key is not an EC key.");
  }
  return key;
}

export interface JwsHeader {
  alg: string;
  kid: string;
  typ?: string;
}

/** Creates a compact JWS using ES256 (IEEE P1363 raw signature, compatible with CryptoKit). */
export function signJws(header: JwsHeader, payload: Record<string, unknown>, privateKeyBase64: string): string {
  const key = importP256PrivateKey(privateKeyBase64);
  const headerPart = base64url(JSON.stringify(header));
  const payloadPart = base64url(JSON.stringify(payload));
  const signingInput = `${headerPart}.${payloadPart}`;
  const signature = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64url(signature)}`;
}

export interface VerifiedJws<T = Record<string, unknown>> {
  header: JwsHeader;
  payload: T;
}

/** Verifies a compact JWS ES256 token with one of the supplied public keys. */
export function verifyJws<T = Record<string, unknown>>(
  token: string,
  keys: Map<string, crypto.KeyObject>
): VerifiedJws<T> {
  const segments = token.split(".");
  if (segments.length !== 3) throw new Error("Malformed token.");
  let header: JwsHeader;
  try {
    header = JSON.parse(fromBase64url(segments[0]).toString("utf8")) as JwsHeader;
  } catch {
    throw new Error("Malformed token header.");
  }
  if (header.alg !== "ES256" || typeof header.kid !== "string") {
    throw new Error("Unsupported token header.");
  }
  const key = keys.get(header.kid);
  if (!key) throw new Error("Unknown signing key.");
  const signature = fromBase64url(segments[2]);
  if (signature.length !== 64) throw new Error("Malformed signature.");
  const valid = crypto.verify(
    "sha256",
    Buffer.from(`${segments[0]}.${segments[1]}`, "utf8"),
    { key, dsaEncoding: "ieee-p1363" },
    signature
  );
  if (!valid) throw new Error("Invalid token signature.");
  let payload: T;
  try {
    payload = JSON.parse(fromBase64url(segments[1]).toString("utf8")) as T;
  } catch {
    throw new Error("Malformed token payload.");
  }
  return { header, payload };
}

/** Derives the uncompressed P-256 public key (x963 base64) from a PKCS#8 private key. */
export function publicKeyFromPrivate(pkcs8Base64: string): string {
  const privateKey = importP256PrivateKey(pkcs8Base64);
  const jwk = crypto.createPublicKey(privateKey).export({ format: "jwk" }) as { x?: string; y?: string };
  if (!jwk.x || !jwk.y) throw new Error("Could not derive public key.");
  const x = fromBase64url(jwk.x);
  const y = fromBase64url(jwk.y);
  return Buffer.concat([Buffer.from([0x04]), x, y]).toString("base64");
}
