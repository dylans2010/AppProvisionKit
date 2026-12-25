import { NextResponse } from "next/server";
import { requireAdminRoute } from "@/lib/server/admin-route";
import { ValidationError } from "@/lib/server/errors";
import { handleApiError, parseLimit, queryValue } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { service } = await requireAdminRoute(request);
    const environment = queryValue(request, "environment");
    if (environment && !["development", "beta", "production"].includes(environment)) {
      throw new ValidationError("environment must be development, beta, or production.");
    }
    const page = await service.listActivity({
      applicationId: queryValue(request, "applicationId"),
      environment,
      limit: parseLimit(queryValue(request, "limit"), 100),
      cursor: queryValue(request, "cursor"),
    });
    return NextResponse.json(page);
  } catch (error) {
    return handleApiError(error);
  }
}
