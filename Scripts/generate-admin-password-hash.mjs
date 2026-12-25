#!/usr/bin/env node
// Generates AP_ADMIN_PASSWORD_HASH in the scrypt$N$r$p$saltHex$hashHex format
// used by the AppProvisionKit Console.
//
// Usage:
//   node Scripts/generate-admin-password-hash.mjs            (interactive, hidden input)
//   node Scripts/generate-admin-password-hash.mjs 'secret'   (visible in shell history: avoid on shared machines)
//
// The password is never written to disk and is not echoed in interactive mode.

import crypto from "node:crypto";
import readline from "node:readline";

const PARAMS = { N: 16384, r: 8, p: 1, keyLength: 64 };

function derive(password) {
  if (typeof password !== "string" || password.length < 12) {
    console.error("Use an administrator password with at least 12 characters.");
    process.exit(1);
  }
  if (password.length > 1000) {
    console.error("Password must be at most 1000 characters.");
    process.exit(1);
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, PARAMS.keyLength, {
    N: PARAMS.N,
    r: PARAMS.r,
    p: PARAMS.p,
    maxmem: 128 * 1024 * 1024,
  });
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

async function promptHidden(question) {
  return await new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        data += chunk;
      });
      process.stdin.on("end", () => resolve(data.replace(/\r?\n$/, "")));
      process.stdin.on("error", reject);
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    const originalWrite = rl._writeToOutput ? rl._writeToOutput.bind(rl) : null;
    rl._writeToOutput = function writeMuted(text) {
      if (muted) return;
      if (originalWrite) originalWrite(text);
      else process.stdout.write(text);
    };
    process.stdout.write(question);
    muted = true;
    rl.question("", (answer) => {
      muted = false;
      process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  const argument = process.argv[2];
  let password = argument;
  let confirm = argument;

  if (!password) {
    password = await promptHidden("Administrator password: ");
    if (process.stdin.isTTY) {
      confirm = await promptHidden("Repeat password: ");
    } else {
      confirm = password;
    }
    if (password !== confirm) {
      console.error("Passwords do not match.");
      process.exit(1);
    }
  }

  const hash = derive(password);
  console.log("Add this line to Console/.env.local:");
  // Next.js expands `$name` references in .env values, so escape each `$` for the file format.
  console.log(`AP_ADMIN_PASSWORD_HASH="${hash.replace(/\$/g, "\\$")}"`);
  console.log("");
  console.log("Keep the backslash before each $ when you paste it into .env.local. In a hosting dashboard, paste the raw value instead.");
  console.log("");
  console.log(`Alongside AP_ADMIN_USERNAME=<your admin username>.`);
  console.log("Do not paste the plaintext password or this hash into chat, tickets or commits.");
}

main().catch((error) => {
  console.error("Could not generate the password hash:", error instanceof Error ? error.message : error);
  process.exit(1);
});
