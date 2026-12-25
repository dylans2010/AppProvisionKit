import { NextResponse } from "next/server";
import { ConfigurationError } from "../env";
import { ApiError, ValidationError } from "./errors";
import { requireRecord } from "./repositories";

export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ValidationError("Request body must be valid JSON.");
  }
  return requireRecord(parsed, "Request body");
}

export function handleApiError(error: unknown): NextResponse {
  if (error instanceof ConfigurationError) {
    return NextResponse.json(
      {
        error: {
          code: "configuration_error",
          message: error.message,
          requestId: crypto.randomUUID(),
        },
      },
      { status: 503 }
    );
  }
  if (error instanceof ApiError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.safeMessage,
          requestId: crypto.randomUUID(),
        },
      },
      { status: error.status }
    );
  }
  // Never log request bodies, tokens, codes, or configuration values.
  console.error("unhandled_api_error", error instanceof Error ? error.name : "unknown");
  return NextResponse.json(
    {
      error: {
        code: "internal_error",
        message: "An unexpected server error occurred.",
        requestId: crypto.randomUUID(),
      },
    },
    { status: 500 }
  );
}

export function queryObject(request: Request): Record<string, string> {
  const url = new URL(request.url);
  const result: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) result[key] = value;
  return result;
}

export function queryValue(request: Request, name: string): string | null {
  return new URL(request.url).searchParams.get(name);
}

export function parseLimit(value: string | null, fallback = 50): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, 200);
}
