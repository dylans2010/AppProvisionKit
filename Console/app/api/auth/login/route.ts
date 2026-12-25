import { NextResponse } from "next/server";
import { requireConfig } from "@/lib/env";
import { login } from "@/lib/server/auth";
import { handleApiError, parseJsonBody } from "@/lib/server/http";
import { createService } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const config = requireConfig();
    const service = createService(config);
    const body = await parseJsonBody(request);
    const result = await login(request, service, config, body);
    const response = NextResponse.json({
      authenticated: true,
      username: result.admin.username,
      role: result.admin.role,
      mfaRequired: false,
      csrfToken: result.admin.csrfToken,
      expiresAt: result.admin.expiresAt,
    });
    response.headers.set("Set-Cookie", result.setCookie);
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
