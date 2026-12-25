import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { ValidationError } from "@/lib/server/errors";
import { handleApiError, queryValue } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { service } = await requireAdminRoute(request);
    const applicationId = queryValue(request, "applicationId");
    if (!applicationId) throw new ValidationError("applicationId query parameter is required.");
    const environment = requireEnvironmentQuery(request);
    await service.applications.require(applicationId);
    const overview = await service.overview(applicationId, environment);
    return NextResponse.json(overview);
  } catch (error) {
    return handleApiError(error);
  }
}
