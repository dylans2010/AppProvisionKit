#!/usr/bin/env node
// Generates a P-256 (ES256) signing key pair for AppProvisionKit.
//
// Output format matches the Console environment variables:
//   AP_SIGNING_PRIVATE_KEY  PKCS#8 DER, base64  (keep secret; server only)
//   AP_SIGNING_PUBLIC_KEY   uncompressed P-256 point x963 (65 bytes), base64 (safe to embed in apps)
//   AP_SIGNING_KEY_ID       key identifier used in JWS headers
//
// Usage:
//   node Scripts/generate-signing-keys.mjs [key-id]
//
// The private key is printed once and is not written to disk. Store it in your
// secret manager (or Vercel environment variables). Never commit it or put it
// inside an app bundle.

import crypto from "node:crypto";

function keyId() {
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(now.getUTCDate()).padStart(2, "0")}`;
  return `key-${stamp}`;
}

const id = process.argv[2] || keyId();
if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) {
  console.error("Key ID must contain only letters, digits, '.', '_' or '-' and be at most 64 characters.");
  process.exit(1);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pkcs8Base64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
const jwk = publicKey.export({ format: "jwk" });
if (!jwk.x || !jwk.y) {
  console.error("Could not derive the public key coordinates.");
  process.exit(1);
}
const x = Buffer.from(jwk.x, "base64url");
const y = Buffer.from(jwk.y, "base64url");
if (x.length !== 32 || y.length !== 32) {
  console.error("Unexpected P-256 coordinate size.");
  process.exit(1);
}
const x963Base64 = Buffer.concat([Buffer.from([0x04]), x, y]).toString("base64");
if (Buffer.from(x963Base64, "base64").length !== 65) {
  console.error("Unexpected public key encoding size.");
  process.exit(1);
}

console.log("Add these lines to Console/.env.local (and to your Vercel project environment):");
console.log(`AP_SIGNING_KEY_ID=${id}`);
console.log(`AP_SIGNING_PRIVATE_KEY=${pkcs8Base64}`);
console.log(`AP_SIGNING_PUBLIC_KEY=${x963Base64}`);
console.log("");
console.log("The public key below is the only signing value that belongs in apps:");
console.log(`APTrustedSigningKey(keyID: "${id}", publicKeyBase64: "${x963Base64}")`);
console.log("");
console.log("Key rotation:");
console.log("1. Keep the previous public key in AP_ADDITIONAL_PUBLIC_KEYS (JSON array of {keyId, publicKeyBase64}).");
console.log("2. Ship the new public key in trustedSigningKeys in your app before switching the server key.");
console.log("3. After old app versions are retired, remove the old key from AP_ADDITIONAL_PUBLIC_KEYS.");
console.log("Secrets: keep AP_SIGNING_PRIVATE_KEY off the client, out of commits and out of logs.");
