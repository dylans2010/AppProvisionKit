import { NextResponse } from "next/server";
import { requireAdminRoute } from "@/lib/server/admin-route";
import { handleApiError, parseJsonBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { service } = await requireAdminRoute(request);
    const items = await service.applications.list();
    return NextResponse.json({ applications: items });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { service, admin } = await requireAdminRoute(request);
    const body = await parseJsonBody(request);
    const application = await service.applications.create(
      body as Parameters<typeof service.applications.create>[0],
      admin.username
    );
    await service.audit.safeRecord({
      actor: `admin:${admin.username}`,
      action: "application.created",
      applicationId: application.id,
      environment: null,
      targetType: "application",
      targetId: application.id,
      details: { name: application.name, environments: application.environments.join(",") },
    });
    return NextResponse.json({ application }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
