export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly safeMessage: string;

  constructor(status: number, code: string, safeMessage: string) {
    super(safeMessage);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.safeMessage = safeMessage;
  }
}

export class StorageNotConfiguredError extends ApiError {
  constructor() {
    super(503, "storage_not_configured", "Persistent Vercel Blob storage is not configured on this server.");
    this.name = "StorageNotConfiguredError";
  }
}

export class StorageFailureError extends ApiError {
  constructor(message = "Persistent storage is unavailable.") {
    super(503, "storage_unavailable", message);
    this.name = "StorageFailureError";
  }
}

export class ConflictError extends ApiError {
  constructor(message: string, code = "conflict") {
    super(409, code, message);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends ApiError {
  constructor(message = "The requested record was not found.") {
    super(404, "not_found", message);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends ApiError {
  constructor(message: string, code = "invalid_request") {
    super(400, code, message);
    this.name = "ValidationError";
  }
}

export class PreconditionFailedError extends Error {
  constructor() {
    super("Storage precondition failed.");
    this.name = "PreconditionFailedError";
  }
}

export class AlreadyExistsError extends Error {
  constructor() {
    super("Storage object already exists.");
    this.name = "AlreadyExistsError";
  }
}
