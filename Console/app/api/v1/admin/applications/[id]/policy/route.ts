import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { handleApiError, parseJsonBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { service } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const policy = await service.getPolicyView(id, environment);
    return NextResponse.json({ policy });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { service, admin } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const body = await parseJsonBody(request);
    const result = await service.updatePolicy(id, environment, body, admin.username);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
