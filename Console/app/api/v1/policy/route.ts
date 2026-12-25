import { NextResponse } from "next/server";
import { handleApiError, queryObject } from "@/lib/server/http";
import { createServiceFromEnv } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const service = createServiceFromEnv();
    const result = await service.getPolicy(queryObject(request));
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
