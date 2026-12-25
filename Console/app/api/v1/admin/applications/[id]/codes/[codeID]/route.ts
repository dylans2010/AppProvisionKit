import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { handleApiError, parseJsonBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string; codeID: string }> }) {
  try {
    const { id, codeID } = await context.params;
    const { service } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const code = await service.getCode(id, environment, codeID);
    return NextResponse.json({ code });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string; codeID: string }> }) {
  try {
    const { id, codeID } = await context.params;
    const { service, admin } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const body = await parseJsonBody(request);
    const code = await service.updateCode(id, environment, codeID, body, admin.username);
    return NextResponse.json({ code });
  } catch (error) {
    return handleApiError(error);
  }
}
