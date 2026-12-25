import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { ValidationError } from "@/lib/server/errors";
import { handleApiError } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string; codeID: string }> }) {
  try {
    const { id, codeID } = await context.params;
    const { service, admin } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    let body: Record<string, unknown> = {};
    const text = await request.text();
    if (text.trim().length > 0) {
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("not-object");
        }
        body = parsed as Record<string, unknown>;
      } catch {
        throw new ValidationError("Request body must be valid JSON.");
      }
    }
    const result = await service.revokeCode(id, environment, codeID, body, admin.username);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
