import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { handleApiError, parseJsonBody, parseLimit, queryValue } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { service } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const page = await service.listCodes(id, environment, {
      search: queryValue(request, "search"),
      status: queryValue(request, "status"),
      sort: queryValue(request, "sort"),
      limit: parseLimit(queryValue(request, "limit")),
      cursor: queryValue(request, "cursor"),
    });
    return NextResponse.json(page);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { admin, services } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const body = await parseJsonBody(request);
    const result = await services.advanced.createCodesAdvanced(id, environment, body, admin.username);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
