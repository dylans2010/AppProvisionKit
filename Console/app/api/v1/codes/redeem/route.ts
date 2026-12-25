import { NextResponse } from "next/server";
import { handleApiError, parseJsonBody } from "@/lib/server/http";
import { createServiceFromEnv } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const service = createServiceFromEnv();
    const body = await parseJsonBody(request);
    const result = await service.redeemCode(body, request);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
