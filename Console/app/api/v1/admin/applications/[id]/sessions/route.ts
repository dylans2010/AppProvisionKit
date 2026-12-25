import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { handleApiError, parseLimit, queryValue } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { service } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const page = await service.listSessions(id, environment, {
      search: queryValue(request, "search"),
      status: queryValue(request, "status"),
      limit: parseLimit(queryValue(request, "limit")),
      cursor: queryValue(request, "cursor"),
    });
    return NextResponse.json(page);
  } catch (error) {
    return handleApiError(error);
  }
}
