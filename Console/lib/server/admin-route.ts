import { requireConfig, type ServerConfig } from "../env";
import type { APEnvironment } from "../../types/contracts";
import { requireAdmin, type AdminContext } from "./auth";
import { ValidationError } from "./errors";
import { queryValue } from "./http";
import { createService } from "./instance";
import type { ProvisioningService } from "./service";

export function requireEnvironmentQuery(request: Request): APEnvironment {
  const value = queryValue(request, "environment");
  if (value !== "development" && value !== "beta" && value !== "production") {
    throw new ValidationError("environment must be development, beta, or production.");
  }
  return value;
}

export async function requireAdminRoute(
  request: Request,
  options: { csrf?: boolean } = {}
): Promise<{ config: ServerConfig; service: ProvisioningService; admin: AdminContext }> {
  const config = requireConfig();
  const service = createService(config);
  const csrfRequired = options.csrf ?? !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
  const admin = await requireAdmin(request, service, { csrf: csrfRequired });
  return { config, service, admin };
}
