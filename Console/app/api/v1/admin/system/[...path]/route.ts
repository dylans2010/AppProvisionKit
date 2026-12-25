import { handleSystemAdmin } from "@/lib/server/admin-router";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path?: string[] }> };

export async function GET(request: Request, context: Context) {
  return handleSystemAdmin(request, context);
}
export async function POST(request: Request, context: Context) {
  return handleSystemAdmin(request, context);
}
export async function PUT(request: Request, context: Context) {
  return handleSystemAdmin(request, context);
}
export async function PATCH(request: Request, context: Context) {
  return handleSystemAdmin(request, context);
}
export async function DELETE(request: Request, context: Context) {
  return handleSystemAdmin(request, context);
}
