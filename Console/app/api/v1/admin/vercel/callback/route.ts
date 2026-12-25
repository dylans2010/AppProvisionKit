import { NextResponse } from "next/server";
import { readConfig } from "@/lib/env";
import { optionalAdmin } from "@/lib/server/auth";
import { handleApiError } from "@/lib/server/http";
import { createAppServices } from "@/lib/server/instance";

export const dynamic = "force-dynamic";

/** OAuth redirect target for the Vercel Integration Manager. The state value is single-use and bound to the administrator. */
export async function GET(request: Request) {
  try {
    const result = readConfig();
    if (!result.ok) return NextResponse.json({ error: { code: "configuration_error", message: "The console is not configured." } }, { status: 503 });
    const services = createAppServices(result.config);
    const url = new URL(request.url);
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const admin = await optionalAdmin(request, services.core);
    const target = new URL("/settings/vercel", result.config.serverURL);
    if (!admin) {
      target.pathname = "/login";
      target.search = "next=/settings/vercel";
      return NextResponse.redirect(target, { status: 302 });
    }
    if (error) {
      target.searchParams.set("vercel", "error");
      target.searchParams.set("message", error.slice(0, 200));
      return NextResponse.redirect(target, { status: 302 });
    }
    if (!code || !state) {
      target.searchParams.set("vercel", "error");
      target.searchParams.set("message", "The Vercel callback did not include a code and state.");
      return NextResponse.redirect(target, { status: 302 });
    }
    try {
      await services.vercel.completeOAuth(code, state, admin.username);
      target.searchParams.set("vercel", "connected");
      return NextResponse.redirect(target, { status: 302 });
    } catch (oauthError) {
      target.searchParams.set("vercel", "error");
      target.searchParams.set("message", oauthError instanceof Error ? oauthError.message.slice(0, 200) : "Vercel connection failed.");
      return NextResponse.redirect(target, { status: 302 });
    }
  } catch (error) {
    return handleApiError(error);
  }
}
