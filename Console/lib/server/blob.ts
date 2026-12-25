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
