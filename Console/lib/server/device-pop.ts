import crypto from "node:crypto";
import type { ServerConfig } from "../env";
import type { APEnvironment } from "../../types/contracts";
import type { DeviceChallengeRecord } from "./advanced-models";
import type { DeviceRecord } from "./models";
import { randomId, randomToken, sha256Hex, signJws, verifyJws } from "./crypto";
import { ApiError, ConflictError, NotFoundError, ValidationError } from "./errors";
import { parsePublicContext } from "./service";
import { buildVerificationKeys } from "./signing";
import { assertSafeSegment, type BlobStorageManager } from "./storage";
import type { SecurityCenter } from "./security-center";
import type { DeviceRepository } from "./repositories";

export const CHALLENGE_TTL_SECONDS = 120;
export const PROOF_TOKEN_TTL_SECONDS = 300;
export const CHALLENGE_PURPOSES = ["proof_of_possession", "sensitive_operation", "session_binding"] as const;
const MAX_CHALLENGES_PER_INSTALLATION = 12;
const SPKI_P256_PREFIX = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");

/** Imports a base64 P-256 public key given as x9.63 (65 bytes) or SPKI DER. */
export function importDevicePublicKey(publicKeyBase64: string): crypto.KeyObject {
  let decoded: Buffer;
  try {
    decoded = Buffer.from(publicKeyBase64, "base64");
  } catch {
    throw new ValidationError("publicKey is not valid base64.");
  }
  if (decoded.length === 65 && decoded[0] === 0x04) {
    decoded = Buffer.concat([SPKI_P256_PREFIX, decoded]);
  }
  try {
    const key = crypto.createPublicKey({ key: decoded, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error("curve");
    }
    return key;
  } catch {
    throw new ValidationError("publicKey must be a P-256 public key in SPKI DER or uncompressed x9.63 form, base64 encoded.");
  }
}

/** Signed challenge payload. Both client and server build this exact string. */
export function challengeSigningInput(challenge: Pick<DeviceChallengeRecord, "id" | "nonce" | "applicationId" | "environment" | "installationId" | "purpose">): string {
  return `apk-pop-v1|${challenge.id}|${challenge.nonce}|${challenge.applicationId}|${challenge.environment}|${challenge.installationId}|${challenge.purpose}`;
}

export function verifyDeviceSignature(publicKeyBase64: string, message: string, signatureBase64: string): boolean {
  try {
    const key = importDevicePublicKey(publicKeyBase64);
    const signature = Buffer.from(signatureBase64, "base64");
    if (signature.length === 0 || signature.length > 256) return false;
    const data = Buffer.from(message, "utf8");
    const der = crypto.verify("sha256", data, { key, dsaEncoding: "der" }, signature);
    if (der) return true;
    if (signature.length === 64) {
      return crypto.verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
    }
    return false;
  } catch {
    return false;
  }
}

export interface ProofTokenClaims {
  typ: "ap-pop";
  applicationID: string;
  environment: string;
  installationID: string;
  deviceID: string;
  challengeID: string;
  issuedAt: number;
  expiresAt: number;
}

export class DeviceProofOfPossession {
  constructor(
    private readonly storage: BlobStorageManager,
    private readonly devices: DeviceRepository,
    private readonly config: ServerConfig,
    private readonly security: SecurityCenter,
    private readonly now: () => Date = () => new Date()
  ) {}

  private base(applicationId: string, environment: APEnvironment): string {
    return `applications/${assertSafeSegment(applicationId, "application identifier")}/environments/${assertSafeSegment(environment, "environment")}/device-challenges`;
  }

  private parseContext(body: Record<string, unknown>) {
    const context = parsePublicContext((body.context && typeof body.context === "object" ? body.context : body) as Record<string, unknown>);
    return context;
  }

  /** Creates a single-use nonce bound to application, environment, installation, device record and purpose. */
  async createChallenge(body: Record<string, unknown>): Promise<{ challengeId: string; nonce: string; purpose: string; expiresAt: string; algorithm: string; signingInputTemplate: string }> {
    const context = this.parseContext(body);
    const purpose = body.purpose === undefined ? "proof_of_possession" : body.purpose;
    if (typeof purpose !== "string" || !(CHALLENGE_PURPOSES as readonly string[]).includes(purpose)) {
      throw new ValidationError(`purpose must be one of: ${CHALLENGE_PURPOSES.join(", ")}.`);
    }
    const device = await this.devices.get(context.applicationId, context.environment, context.installationId);
    if (!device) throw new NotFoundError("Register the installation before requesting a challenge.");
    if (device.revoked) throw new ApiError(403, "device_revoked", "This installation has been revoked.");
    if (!device.publicKey) throw new ConflictError("No proof-of-possession public key is registered for this installation.", "device_key_missing");
    const now = this.now();
    const existing = await this.storage.listJson<DeviceChallengeRecord>(`${this.base(context.applicationId, context.environment)}/`).catch(() => []);
    const own = existing.filter((record) => record.value.installationId === context.installationId && !record.value.usedAt);
    if (own.length >= MAX_CHALLENGES_PER_INSTALLATION) {
      throw new ApiError(429, "too_many_challenges", "Too many open device challenges. Complete or wait for existing challenges to expire.");
    }
    const challenge: DeviceChallengeRecord = {
      schemaVersion: 1,
      id: randomId("ap_chl", 10),
      applicationId: context.applicationId,
      environment: context.environment,
      installationId: context.installationId,
      purpose,
      nonce: randomToken(24),
      expiresAt: new Date(now.getTime() + CHALLENGE_TTL_SECONDS * 1000).toISOString(),
      usedAt: null,
      createdAt: now.toISOString(),
    };
    await this.storage.createJson(`${this.base(context.applicationId, context.environment)}/${challenge.id}.json`, challenge);
    return {
      challengeId: challenge.id,
      nonce: challenge.nonce,
      purpose: challenge.purpose,
      expiresAt: challenge.expiresAt,
      algorithm: "ES256",
      signingInputTemplate: challengeSigningInput(challenge),
    };
  }

  /** Verifies an ECDSA P-256 signature over the challenge and consumes it atomically (replay protection). */
  async verifyChallenge(body: Record<string, unknown>): Promise<{ verified: boolean; challengeId: string; deviceId: string; trustState: string; verifiedAt: string; proofToken: string; expiresAt: string }> {
    const context = this.parseContext(body);
    const challengeId = typeof body.challengeId === "string" ? body.challengeId : "";
    const signature = typeof body.signature === "string" ? body.signature : "";
    if (!/^ap_chl_[A-Za-z0-9_-]+$/.test(challengeId) || !signature) throw new ValidationError("challengeId and signature are required.");
    const path = `${this.base(context.applicationId, context.environment)}/${challengeId}.json`;
    const stored = await this.storage.readJson<DeviceChallengeRecord>(path);
    if (!stored) throw new NotFoundError("The device challenge was not found.");
    const challenge = stored.value;
    if (challenge.applicationId !== context.applicationId || challenge.environment !== context.environment || challenge.installationId !== context.installationId) {
      await this.security.record({ type: "invalid_application_scope", severity: "high", applicationId: context.applicationId, environment: context.environment, installationId: context.installationId, message: "A device challenge was presented for a different installation, application or environment." });
      throw new ApiError(403, "challenge_scope_mismatch", "The challenge is not valid for this installation.");
    }
    const now = this.now();
    if (challenge.usedAt) {
      await this.security.record({ type: "replay_detected", severity: "high", applicationId: context.applicationId, environment: context.environment, installationId: context.installationId, message: "A used device challenge was submitted again." });
      throw new ApiError(409, "challenge_replayed", "The challenge was already used.");
    }
    if (new Date(challenge.expiresAt).getTime() <= now.getTime()) {
      throw new ApiError(410, "challenge_expired", "The challenge has expired. Request a new challenge.");
    }
    const device: DeviceRecord | null = await this.devices.get(context.applicationId, context.environment, context.installationId);
    if (!device) throw new NotFoundError("The installation is not registered.");
    if (device.revoked) throw new ApiError(403, "device_revoked", "This installation has been revoked.");
    if (!device.publicKey) throw new ConflictError("No proof-of-possession public key is registered for this installation.", "device_key_missing");

    const valid = verifyDeviceSignature(device.publicKey, challengeSigningInput(challenge), signature);
    if (!valid) {
      await this.storage.updateJson<DeviceChallengeRecord>(path, (current) => (current && !current.usedAt ? { ...current, usedAt: now.toISOString() } : null)).catch(() => undefined);
      await this.devices.setTrustState(context.applicationId, context.environment, context.installationId, "invalid").catch(() => undefined);
      await this.security.record({ type: "device_verification_failed", severity: "medium", applicationId: context.applicationId, environment: context.environment, installationId: context.installationId, message: "A device proof-of-possession signature did not verify." });
      throw new ApiError(401, "invalid_device_signature", "The device signature is not valid.");
    }

    // Atomic single-use consume: a concurrent second verification observes usedAt and fails closed.
    const consumedAt = now.toISOString();
    const consumed = await this.storage.updateJson<DeviceChallengeRecord>(path, (current) => {
      if (!current) throw new NotFoundError("The device challenge was not found.");
      if (current.usedAt) throw new ConflictError("The challenge was already used.", "challenge_replayed");
      return { ...current, usedAt: consumedAt };
    });
    if (!consumed) throw new ConflictError("The challenge was already used.", "challenge_replayed");
    await this.devices.setTrustState(context.applicationId, context.environment, context.installationId, "pos_verified");
    const expiresAtSeconds = Math.floor(now.getTime() / 1000) + PROOF_TOKEN_TTL_SECONDS;
    const claims: ProofTokenClaims = {
      typ: "ap-pop",
      applicationID: context.applicationId,
      environment: context.environment,
      installationID: context.installationId,
      deviceID: device.id,
      challengeID: challenge.id,
      issuedAt: Math.floor(now.getTime() / 1000),
      expiresAt: expiresAtSeconds,
    };
    const proofToken = signJws({ alg: "ES256", kid: this.config.signingKeyId, typ: "JWT" }, claims as unknown as Record<string, unknown>, this.config.signingPrivateKey);
    return {
      verified: true,
      challengeId: challenge.id,
      deviceId: device.id,
      trustState: "pos_verified",
      verifiedAt: consumedAt,
      proofToken,
      expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
    };
  }

  /** Validates a short-lived proof token issued by verifyChallenge for sensitive operations. */
  verifyProofToken(token: string, expected: { applicationId: string; environment: string; installationId: string }): ProofTokenClaims {
    let claims: ProofTokenClaims;
    try {
      claims = verifyJws<ProofTokenClaims>(token, buildVerificationKeys(this.config)).payload;
    } catch {
      throw new ApiError(401, "invalid_proof_token", "The proof token is not valid.");
    }
    if (claims.typ !== "ap-pop") throw new ApiError(401, "invalid_proof_token", "The proof token type is not valid.");
    if (claims.applicationID !== expected.applicationId || claims.environment !== expected.environment || claims.installationID !== expected.installationId) {
      throw new ApiError(403, "proof_token_scope_mismatch", "The proof token is not valid for this installation, application or environment.");
    }
    if (!Number.isFinite(claims.expiresAt) || claims.expiresAt * 1000 <= this.now().getTime()) {
      throw new ApiError(401, "proof_token_expired", "The proof token has expired.");
    }
    return claims;
  }

  /** Public key fingerprint helper used by admin views. */
  static keyFingerprint(publicKeyBase64: string): string {
    return sha256Hex(publicKeyBase64).slice(0, 16);
  }
}
