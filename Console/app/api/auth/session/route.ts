import { NextResponse } from "next/server";
import { ConfigurationError, readConfig } from "@/lib/env";
import { authenticatedSessionView, emptySessionView } from "@/lib/server/auth";
import { handleApiError } from "@/lib/server/http";
import { createService } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const result = readConfig();
    if (!result.ok) {
      return NextResponse.json(emptySessionView(null));
    }
    const service = createService(result.config);
    let view;
    try {
      view = await authenticatedSessionView(request, service, result.config);
    } catch (error) {
      if (error instanceof ConfigurationError) throw error;
      // Storage errors while checking the session mean the admin is not authenticated.
      view = emptySessionView(result.config);
    }
    return NextResponse.json(view);
  } catch (error) {
    return handleApiError(error);
  }
}
