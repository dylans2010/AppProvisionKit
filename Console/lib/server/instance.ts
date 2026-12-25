import { requireConfig, type ServerConfig } from "../env";
import { VercelBlobDriver, type BlobDriver } from "./blob";
import { ProvisioningService } from "./service";
import { BlobStorageManager } from "./storage";

export function createStorage(config: ServerConfig, driver?: BlobDriver): BlobStorageManager {
  const resolved = driver ?? new VercelBlobDriver(config.blobToken);
  return new BlobStorageManager(resolved);
}

export function createService(config: ServerConfig, driver?: BlobDriver, now?: () => Date): ProvisioningService {
  return new ProvisioningService(createStorage(config, driver), config, now);
}

export function createServiceFromEnv(): ProvisioningService {
  const config = requireConfig();
  return createService(config);
}
