import { requireConfig, type ServerConfig } from "../env";
import type { APEnvironment } from "../../types/contracts";
import type { AdminRole } from "./advanced-models";
import { requireAdmin, type AdminContext } from "./auth";
import { roleAllows } from "./admin-trust";
import { ApiError, ValidationError } from "./errors";
import { queryValue } from "./http";
import { createAppServices, type AppServices } from "./instance";
import type { ProvisioningService } from "./service";

export function requireEnvironmentQuery(request: Request): APEnvironment {
  const value = queryValue(request, "environment");
  if (value !== "development" && value !== "beta" && value !== "production") {
    throw new ValidationError("environment must be development, beta, or production.");
  }
  return value;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Maps an admin request to the minimum role required. Every administrative
 * endpoint calls `requireAdminRoute`, so permission checks are enforced per
 * request in addition to the authenticated admin session.
 */
export function requiredRoleForRequest(request: Request): { role: AdminRole; area: string } {
  const path = new URL(request.url).pathname;
  const method = request.method.toUpperCase();
  if (!MUTATING_METHODS.has(method)) return { role: "viewer", area: "read" };
  if (path.includes("/administrators/me/")) return { role: "viewer", area: "self-service" };
  if (path.includes("/administrators")) return { role: "owner", area: "administrators" };
  if (path.includes("/vercel") || path.includes("/setup") || path.includes("/webhooks") || path.includes("/storage")) {
    return { role: "admin", area: "infrastructure" };
  }
  if (path.includes("/security") || path.includes("/scheduler/run") || path.includes("/codes/import")) {
    return { role: "admin", area: "security" };
  }
  if (path.includes("/maintenance/emergency")) return { role: "admin", area: "emergency" };
  return { role: "operator", area: "provisioning" };
}

export async function requireAdminRoute(
  request: Request,
  options: { csrf?: boolean; minRole?: AdminRole; services?: AppServices } = {}
): Promise<{ config: ServerConfig; service: ProvisioningService; admin: AdminContext; services: AppServices }> {
  const config = options.services?.config ?? requireConfig();
  const services = options.services ?? createAppServices(config);
  const csrfRequired = options.csrf ?? MUTATING_METHODS.has(request.method.toUpperCase());
  const admin = await requireAdmin(request, services.core, { csrf: csrfRequired });
  const required = options.minRole ?? requiredRoleForRequest(request).role;
  if (!roleAllows(admin.role, required)) {
    throw new ApiError(403, "permission_denied", `This action requires the ${required} role. Your role is ${admin.role}.`);
  }
  return { config, service: services.core, admin, services };
}
