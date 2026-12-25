import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { put, get, list, del, BlobPreconditionFailedError } from "@vercel/blob";
import { AlreadyExistsError, PreconditionFailedError, StorageFailureError } from "./errors";

export interface BlobPutOptions {
  contentType?: string;
  allowOverwrite?: boolean;
  ifMatch?: string;
}

export interface BlobPutResult {
  pathname: string;
  etag: string;
}

export interface BlobGetResult {
  data: Buffer;
  etag: string;
}

export interface BlobListEntry {
  pathname: string;
  etag: string;
}

export interface BlobListResult {
  blobs: BlobListEntry[];
  cursor?: string;
  hasMore: boolean;
}

/**
 * Low-level object storage interface. The production implementation uses the
 * official Vercel Blob SDK with private access. Tests use an isolated in-memory
 * driver with the same conditional-write semantics.
 */
export interface BlobDriver {
  put(pathname: string, data: Buffer, options?: BlobPutOptions): Promise<BlobPutResult>;
  get(pathname: string): Promise<BlobGetResult | null>;
  list(prefix: string, cursor?: string): Promise<BlobListResult>;
  delete(pathname: string): Promise<void>;
}

function mapBlobError(error: unknown): never {
  if (error instanceof PreconditionFailedError || error instanceof AlreadyExistsError) {
    throw error;
  }
  if (error instanceof BlobPreconditionFailedError) {
    throw new PreconditionFailedError();
  }
  const candidate = error as { name?: string; message?: string; statusCode?: number };
  const message = candidate?.message ?? "";
  const name = candidate?.name ?? "";
  if (
    candidate?.statusCode === 409 ||
    candidate?.statusCode === 412 ||
    /already exists|must be unique|overwrite/i.test(message) ||
    /AlreadyExists/i.test(name)
  ) {
    if (candidate?.statusCode === 412 || /precondition/i.test(message) || /Precondition/i.test(name)) {
      throw new PreconditionFailedError();
    }
    throw new AlreadyExistsError();
  }
  throw new StorageFailureError();
}

/** Production Vercel Blob driver. Objects use private access and are read only server-side. */
export class VercelBlobDriver implements BlobDriver {
  private readonly token: string;

  constructor(token: string) {
    this.token = token;
  }

  async put(pathname: string, data: Buffer, options: BlobPutOptions = {}): Promise<BlobPutResult> {
    try {
      const result = await put(pathname, data, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: options.ifMatch ? true : Boolean(options.allowOverwrite),
        ifMatch: options.ifMatch,
        contentType: options.contentType ?? "application/json",
        cacheControlMaxAge: 60,
        token: this.token,
      });
      const etag = (result as { etag?: string }).etag;
      if (!etag) {
        throw new StorageFailureError("Storage did not return an ETag for the written object.");
      }
      return { pathname: result.pathname, etag };
    } catch (error) {
      mapBlobError(error);
    }
  }

  async get(pathname: string): Promise<BlobGetResult | null> {
    try {
      const result = await get(pathname, { access: "private", useCache: false, token: this.token });
      if (!result) return null;
      if (result.statusCode !== 200 || !result.stream) {
        throw new StorageFailureError();
      }
      const text = await new Response(result.stream).text();
      return { data: Buffer.from(text, "utf8"), etag: result.blob.etag };
    } catch (error) {
      if (error instanceof StorageFailureError) throw error;
      mapBlobError(error);
    }
  }

  async list(prefix: string, cursor?: string): Promise<BlobListResult> {
    try {
      const result = await list({
        prefix,
        cursor,
        limit: 1000,
        token: this.token,
      });
      return {
        blobs: result.blobs.map((blob) => ({ pathname: blob.pathname, etag: blob.etag })),
        cursor: result.cursor,
        hasMore: result.hasMore,
      };
    } catch (error) {
      mapBlobError(error);
    }
  }

  async delete(pathname: string): Promise<void> {
    try {
      await del(pathname, { token: this.token });
    } catch (error) {
      const candidate = error as { name?: string };
      if (candidate?.name === "BlobNotFoundError") return;
      mapBlobError(error);
    }
  }
}

/**
 * File-backed Blob driver for local browser testing only. It is enabled only when
 * `AP_TEST_BLOB_DIR` is set and mirrors the conditional-write semantics of Vercel Blob.
 * Do not use it for production data.
 */
export class LocalFileBlobDriver implements BlobDriver {
  private readonly root: string;
  private readonly etags = new Map<string, string>();
  private counter = 0;

  constructor(root: string) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
  }

  private fileFor(pathname: string): string {
    const normalized = path.posix.normalize(`/${pathname}`).replace(/^\/+/, "");
    const target = path.resolve(this.root, normalized);
    if (target === this.root || !target.startsWith(this.root + path.sep)) {
      throw new StorageFailureError("Invalid local blob path.");
    }
    return target;
  }

  private etagFor(pathname: string, file: string, data: Buffer): string {
    const existing = this.etags.get(pathname);
    if (existing) return existing;
    const stat = fs.statSync(file);
    const derived = `local-${crypto.createHash("sha256").update(data).digest("hex").slice(0, 16)}-${stat.mtimeMs}`;
    this.etags.set(pathname, derived);
    return derived;
  }

  async put(pathname: string, data: Buffer, options: BlobPutOptions = {}): Promise<BlobPutResult> {
    const file = this.fileFor(pathname);
    const exists = fs.existsSync(file);
    if (options.ifMatch) {
      if (!exists || this.etags.get(pathname) !== options.ifMatch) throw new PreconditionFailedError();
    } else if (!options.allowOverwrite && exists) {
      throw new AlreadyExistsError();
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
    this.counter += 1;
    const etag = `local-${crypto.randomBytes(8).toString("hex")}-${this.counter}`;
    this.etags.set(pathname, etag);
    return { pathname, etag };
  }

  async get(pathname: string): Promise<BlobGetResult | null> {
    const file = this.fileFor(pathname);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    const data = fs.readFileSync(file);
    return { data, etag: this.etagFor(pathname, file, data) };
  }

  async list(prefix: string, cursor?: string): Promise<BlobListResult> {
    const names: string[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && !entry.name.endsWith(".tmp")) {
          const relative = path.relative(this.root, full).split(path.sep).join("/");
          if (relative.startsWith(prefix)) names.push(relative);
        }
      }
    };
    walk(this.root);
    names.sort();
    const limit = 1000;
    const offset = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
    const page = names.slice(offset, offset + limit);
    const hasMore = offset + limit < names.length;
    const blobs: BlobListEntry[] = [];
    for (const pathname of page) {
      const file = this.fileFor(pathname);
      const data = fs.readFileSync(file);
      blobs.push({ pathname, etag: this.etagFor(pathname, file, data) });
    }
    return { blobs, hasMore, cursor: hasMore ? String(offset + limit) : undefined };
  }

  async delete(pathname: string): Promise<void> {
    fs.rmSync(this.fileFor(pathname), { force: true });
    this.etags.delete(pathname);
  }
}
