import { NextResponse } from "next/server";
import { handleApiError, parseJsonBody } from "./http";
import { createAppServicesFromEnv, type AppServices } from "./instance";
import { DeviceProofOfPossession } from "./device-pop";
import { ValidationError } from "./errors";

export const dynamic = "force-dynamic";

function queryRecord(request: Request): Record<string, unknown> {
  return Object.fromEntries(new URL(request.url).searchParams.entries());
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header?.startsWith("Bearer ")) return header.slice(7).trim() || null;
  return null;
}

/** Reads a public client context from query parameters or a JSON `context` object. */
function contextFromRequest(request: Request, body?: Record<string, unknown>): Record<string, unknown> {
  if (body?.context && typeof body.context === "object" && !Array.isArray(body.context)) return body.context as Record<string, unknown>;
  const url = new URL(request.url);
  const keys = ["applicationId", "environment", "bundleIdentifier", "appVersion", "buildNumber", "sdkVersion", "installationId", "accountId", "requestId"];
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const value = url.searchParams.get(key);
    if (value !== null) result[key] = value;
  }
  return result;
}

async function snapshotFor(request: Request, services: AppServices, queryOverride?: Record<string, unknown>) {
  const query = queryOverride ?? queryRecord(request);
  return services.control.buildSignedSnapshot(query, bearer(request));
}

/** GET /api/v1/snapshot — consolidated signed snapshot. The authorized section requires a valid authorization token. */
export async function publicSnapshot(request: Request): Promise<NextResponse> {
  try {
    const services = createAppServicesFromEnv();
    const { token, payload } = await snapshotFor(request, services);
    return NextResponse.json({
      snapshotToken: token,
      snapshotRevision: payload.snapshotRevision,
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt,
      snapshot: payload,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/** GET /api/v1/features, /configuration, /releases/current, /updates, /announcements */
export function publicSection(section: "features" | "configuration" | "release" | "update" | "announcements"): (request: Request) => Promise<NextResponse> {
  return async (request: Request) => {
    try {
      const services = createAppServicesFromEnv();
      const { token, payload } = await snapshotFor(request, services);
      const value = payload.public[section] ?? null;
      const authorizedValue = payload.authorized ? payload.authorized[section] ?? null : null;
      return NextResponse.json({
        [section]: value,
        authorized: authorizedValue,
        snapshotToken: token,
        snapshotRevision: payload.snapshotRevision,
        issuedAt: payload.issuedAt,
        expiresAt: payload.expiresAt,
        authorizedSectionAvailable: payload.authorized !== null,
      });
    } catch (error) {
      return handleApiError(error);
    }
  };
}

function requestToken(request: Request): string {
  const header = request.headers.get("x-ap-request-token");
  if (!header) throw new ValidationError("The x-ap-request-token header is required.");
  return header.trim();
}

/** POST /api/v1/access-requests */
export async function submitAccessRequest(request: Request): Promise<NextResponse> {
  try {
    const services = createAppServicesFromEnv();
    const body = await parseJsonBody(request);
    const context = contextFromRequest(request, body);
    const result = await services.advanced.submitAccessRequest(context, body, request);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

/** GET or DELETE /api/v1/access-requests/{id} */
export async function accessRequestStatus(request: Request, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const services = createAppServicesFromEnv();
    const token = requestToken(request);
    const clientContext = contextFromRequest(request);
    if (request.method.toUpperCase() === "DELETE") {
      const result = await services.advanced.cancelAccessRequestByInstallation(clientContext, id, token);
      return NextResponse.json(result);
    }
    return NextResponse.json(await services.advanced.getAccessRequestForInstallation(clientContext, id, token));
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST /api/v1/access-requests/{id}/claim — consumes an approved request and returns a session token. */
export async function claimAccessRequest(request: Request, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const services = createAppServicesFromEnv();
    const token = requestToken(request);
    const body = await parseJsonBody(request);
    const clientContext = contextFromRequest(request, body);
    const result = await services.advanced.claimApprovedAccessRequest(clientContext, id, token);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}

function pop(services: AppServices): DeviceProofOfPossession {
  return new DeviceProofOfPossession(services.storage, services.core.devices, services.config, services.core.security);
}

/** POST /api/v1/devices/challenge */
export async function deviceChallenge(request: Request): Promise<NextResponse> {
  try {
    const services = createAppServicesFromEnv();
    const body = await parseJsonBody(request);
    const result = await pop(services).createChallenge({ ...body, context: contextFromRequest(request, body) });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST /api/v1/devices/verify */
export async function deviceVerify(request: Request): Promise<NextResponse> {
  try {
    const services = createAppServicesFromEnv();
    const body = await parseJsonBody(request);
    const result = await pop(services).verifyChallenge({ ...body, context: contextFromRequest(request, body) });
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
