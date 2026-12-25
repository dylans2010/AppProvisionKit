import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { handleApiError } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string; deviceID: string }> }) {
  try {
    const { id, deviceID } = await context.params;
    const { service, admin } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const result = await service.revokeDevice(id, environment, decodeURIComponent(deviceID), admin.username);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
