import { NextResponse } from "next/server";
import { ConfigurationError } from "@/lib/env";
import { handleApiError } from "@/lib/server/http";
import { createServiceFromEnv } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const service = createServiceFromEnv();
    return NextResponse.json(await service.health());
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return NextResponse.json(
        { status: "degraded", storage: "unavailable", version: "1.0.0", time: new Date().toISOString() },
        { status: 503 }
      );
    }
    return handleApiError(error);
  }
}
