import crypto from "node:crypto";
import type { BlobDriver, BlobGetResult, BlobListResult, BlobPutOptions, BlobPutResult } from "../../lib/server/blob";
import type { BlobListEntry } from "../../lib/server/blob";
import { AlreadyExistsError, PreconditionFailedError } from "../../lib/server/errors";
import { hashPassword, publicKeyFromPrivate } from "../../lib/server/crypto";
import type { ServerConfig } from "../../lib/env";
import { createService } from "../../lib/server/instance";
import type { ProvisioningService } from "../../lib/server/service";
import type { ApplicationRecord } from "../../lib/server/models";

export const TEST_ADMIN_USERNAME = "admin";
export const TEST_ADMIN_PASSWORD = "correct horse battery staple";

interface StoredObject {
  data: Buffer;
  etag: string;
}

/** Test-only in-memory Blob driver with Vercel Blob conditional-write semantics. */
export class MemoryBlobDriver implements BlobDriver {
  readonly objects = new Map<string, StoredObject>();
  private counter = 0;
  listPageSize = 1000;

  private nextEtag(): string {
    this.counter += 1;
    return `etag-${this.counter}`;
  }

  async put(pathname: string, data: Buffer, options: BlobPutOptions = {}): Promise<BlobPutResult> {
    const existing = this.objects.get(pathname);
    if (options.ifMatch) {
      if (!existing || existing.etag !== options.ifMatch) throw new PreconditionFailedError();
    } else if (!options.allowOverwrite && existing) {
      throw new AlreadyExistsError();
    }
    const copy = { data: Buffer.from(data), etag: this.nextEtag() };
    this.objects.set(pathname, copy);
    return { pathname, etag: copy.etag };
  }

  async get(pathname: string): Promise<BlobGetResult | null> {
    const existing = this.objects.get(pathname);
    if (!existing) return null;
    return { data: Buffer.from(existing.data), etag: existing.etag };
  }

  async list(prefix: string, cursor?: string): Promise<BlobListResult> {
    const names = Array.from(this.objects.keys())
      .filter((name) => name.startsWith(prefix))
      .sort();
    const offset = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
    const page = names.slice(offset, offset + this.listPageSize);
    const nextOffset = offset + this.listPageSize;
    const hasMore = nextOffset < names.length;
    const blobs: BlobListEntry[] = page.map((pathname) => ({
      pathname,
      etag: this.objects.get(pathname)?.etag ?? "",
    }));
    return { blobs, hasMore, cursor: hasMore ? String(nextOffset) : undefined };
  }

  async delete(pathname: string): Promise<void> {
    this.objects.delete(pathname);
  }

  async removeAll(): Promise<void> {
    this.objects.clear();
  }
}

let cachedKeys: { privateKey: string; publicKey: string } | null = null;

export function testSigningKeys(): { privateKey: string; publicKey: string } {
  if (cachedKeys) return cachedKeys;
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
  cachedKeys = { privateKey: pkcs8, publicKey: publicKeyFromPrivate(pkcs8) };
  return cachedKeys;
}

let cachedPasswordHash: string | null = null;

export function testPasswordHash(): string {
  if (!cachedPasswordHash) {
    cachedPasswordHash = hashPassword(TEST_ADMIN_PASSWORD, { N: 1024, r: 8, p: 1, keyLength: 64 });
  }
  return cachedPasswordHash;
}

export function createTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const keys = testSigningKeys();
  return {
    blobToken: "vercel_blob_rw_test_token_not_real",
    adminUsername: TEST_ADMIN_USERNAME,
    adminPasswordHash: testPasswordHash(),
    sessionSecret: "test-session-secret-0123456789abcdef0123456789abcdef",
    codeHashSecret: "test-code-hash-secret-0123456789abcdef0123456789abcdef",
    signingPrivateKey: keys.privateKey,
    signingPublicKey: keys.publicKey,
    signingKeyId: "test-key-1",
    serverURL: "http://localhost:3000",
    additionalPublicKeys: [],
    ...overrides,
  };
}

export interface TestHarness {
  driver: MemoryBlobDriver;
  config: ServerConfig;
  service: ProvisioningService;
  newService: () => ProvisioningService;
}

export function createTestHarness(now?: () => Date): TestHarness {
  const driver = new MemoryBlobDriver();
  const config = createTestConfig();
  const service = createService(config, driver, now);
  return {
    driver,
    config,
    service,
    newService: () => createService(config, driver, now),
  };
}

export async function createTestApplication(service: ProvisioningService, environments: string[] = ["production"]): Promise<ApplicationRecord> {
  return service.applications.create(
    { name: "Test App", bundleIdentifier: "com.example.testapp", environments },
    "tester"
  );
}

export function publicContext(applicationId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    applicationId,
    environment: "production",
    bundleIdentifier: "com.example.testapp",
    appVersion: "1.0.0",
    buildNumber: "1",
    sdkVersion: "1.0.0",
    installationId: "install-12345678",
    ...overrides,
  };
}

export function fixedNow(iso: string): () => Date {
  const instant = new Date(iso).getTime();
  let current = instant;
  const fn = (() => new Date(current)) as (() => Date) & { advance: (ms: number) => void; set: (next: string) => void };
  fn.advance = (ms: number) => {
    current += ms;
  };
  fn.set = (next: string) => {
    current = new Date(next).getTime();
  };
  return fn;
}

export async function generateCodes(
  service: ProvisioningService,
  applicationId: string,
  options: Record<string, unknown> = {}
): Promise<{ plaintext: string; codeId: string; codes: Awaited<ReturnType<ProvisioningService["createCodes"]>> }> {
  const result = await service.createCodes(
    applicationId,
    "production",
    {
      mode: "generate",
      count: 1,
      generator: {
        prefix: "APP",
        suffix: "",
        randomLength: 12,
        uppercase: true,
        lowercase: false,
        numbers: true,
        symbols: false,
        customAlphabet: "",
        separator: "-",
        groupSize: 4,
        caseSensitive: false,
        excludeAmbiguous: true,
      },
      ...options,
    },
    "tester"
  );
  return { plaintext: result.plaintexts[0], codeId: result.codes[0].id, codes: result };
}

export async function createCustomCode(
  service: ProvisioningService,
  applicationId: string,
  code: string,
  options: Record<string, unknown> = {}
): Promise<string> {
  const result = await service.createCodes(applicationId, "production", { mode: "custom", code, ...options }, "tester");
  return result.plaintexts[0];
}
