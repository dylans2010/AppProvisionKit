import { NextResponse } from "next/server";
import { requireConfig } from "@/lib/env";
import { buildClearSessionCookie, logout, requireAdmin } from "@/lib/server/auth";
import { handleApiError } from "@/lib/server/http";
import { createService } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const config = requireConfig();
    const service = createService(config);
    const admin = await requireAdmin(request, service, { csrf: true });
    await logout(request, service, admin);
    const response = NextResponse.json({ authenticated: false });
    response.headers.set("Set-Cookie", buildClearSessionCookie(config));
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
