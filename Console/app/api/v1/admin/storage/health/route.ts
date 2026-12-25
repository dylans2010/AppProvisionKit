import { NextResponse } from "next/server";
import { requireAdminRoute } from "@/lib/server/admin-route";
import { handleApiError } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { service } = await requireAdminRoute(request);
    const health = await service.storageHealth();
    return NextResponse.json(health, { status: health.reachable ? 200 : 503 });
  } catch (error) {
    return handleApiError(error);
  }
}
