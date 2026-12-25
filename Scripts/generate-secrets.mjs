#!/usr/bin/env node
// Generates random values for AP_SESSION_SECRET and AP_CODE_HASH_SECRET.
// Both values must be at least 32 characters; this script produces 48 random
// bytes encoded as base64url (64 characters).
//
// Usage: node Scripts/generate-secrets.mjs

import crypto from "node:crypto";

function secret() {
  return crypto.randomBytes(48).toString("base64url");
}

const sessionSecret = secret();
const codeHashSecret = secret();

console.log("Add these lines to Console/.env.local:");
console.log(`AP_SESSION_SECRET=${sessionSecret}`);
console.log(`AP_CODE_HASH_SECRET=${codeHashSecret}`);
console.log("");
console.log("Keep both values stable after first use:");
console.log("- Changing AP_SESSION_SECRET invalidates every administrator session.");
console.log("- Changing AP_CODE_HASH_SECRET changes the lookup index for access codes.");
console.log("  Existing stored codes are looked up by their old keyed hash and become unredeemable.");
console.log("Treat both values as secrets: never commit them or paste them into chat.");
