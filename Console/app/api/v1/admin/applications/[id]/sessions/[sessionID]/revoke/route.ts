import { NextResponse } from "next/server";
import { requireAdminRoute, requireEnvironmentQuery } from "@/lib/server/admin-route";
import { handleApiError } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string; sessionID: string }> }) {
  try {
    const { id, sessionID } = await context.params;
    const { service, admin } = await requireAdminRoute(request);
    const environment = requireEnvironmentQuery(request);
    const session = await service.revokeSessionByAdmin(id, environment, decodeURIComponent(sessionID), admin.username);
    return NextResponse.json({ session });
  } catch (error) {
    return handleApiError(error);
  }
}
