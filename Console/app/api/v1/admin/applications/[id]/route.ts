import { NextResponse } from "next/server";
import { requireAdminRoute } from "@/lib/server/admin-route";
import { handleApiError, parseJsonBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { service } = await requireAdminRoute(request);
    const application = await service.applications.require(id);
    const policies = [];
    for (const environment of application.environments) {
      const policy = await service.policies.get(id, environment);
      if (policy) policies.push(service.policies.toView(policy));
    }
    return NextResponse.json({ application, policies });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { service, admin } = await requireAdminRoute(request);
    const body = await parseJsonBody(request);
    const application = await service.applications.update(id, body);
    await service.audit.safeRecord({
      actor: `admin:${admin.username}`,
      action: "application.updated",
      applicationId: id,
      environment: null,
      targetType: "application",
      targetId: id,
      details: {
        provisioningEnabled: application.provisioningEnabled,
        archived: application.archived,
        environments: application.environments.join(","),
      },
    });
    return NextResponse.json({ application });
  } catch (error) {
    return handleApiError(error);
  }
}
