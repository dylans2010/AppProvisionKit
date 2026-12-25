import { requireConfig, type ServerConfig } from "../env";
import { LocalFileBlobDriver, VercelBlobDriver, type BlobDriver } from "./blob";
import { ProvisioningService } from "./service";
import { BlobStorageManager } from "./storage";
import { AdvancedService } from "./advanced-service";
import { AppControlService } from "./app-control-service";
import { VercelManager } from "./vercel";
import { SetupService } from "./setup-service";

export function createStorage(config: ServerConfig, driver?: BlobDriver): BlobStorageManager {
  // AP_TEST_BLOB_DIR is a local browser-testing option; production uses Vercel Blob only.
  const testDir = process.env.AP_TEST_BLOB_DIR?.trim();
  const resolved = driver ?? (testDir ? new LocalFileBlobDriver(testDir) : new VercelBlobDriver(config.blobToken));
  return new BlobStorageManager(resolved);
}

export function createService(config: ServerConfig, driver?: BlobDriver, now?: () => Date): ProvisioningService {
  return new ProvisioningService(createStorage(config, driver), config, now);
}

export function createServiceFromEnv(): ProvisioningService {
  const config = requireConfig();
  return createService(config);
}

export interface AppServices {
  config: ServerConfig;
  storage: BlobStorageManager;
  core: ProvisioningService;
  advanced: AdvancedService;
  control: AppControlService;
  vercel: VercelManager;
  setup: SetupService;
}

/** Builds the full service graph over one shared storage manager. */
export function createAppServices(config: ServerConfig, driver?: BlobDriver, now?: () => Date): AppServices {
  const storage = createStorage(config, driver);
  const core = new ProvisioningService(storage, config, now);
  const advanced = new AdvancedService(storage, config, core, now);
  const control = new AppControlService(storage, config, core, advanced, now);
  const vercel = new VercelManager(storage, config);
  const setup = new SetupService(storage, config, core, advanced, control, vercel, now);
  core.security.onRecord = (event) => {
    if (event.severity === "high" || event.severity === "critical") {
      void core.events.emit(
        "security.alert",
        { securityEventId: event.id, securityType: event.type, severity: event.severity, message: event.message, installationId: event.installationId },
        { applicationId: event.applicationId, environment: event.environment }
      );
    }
  };
  return { config, storage, core, advanced, control, vercel, setup };
}

export function createAppServicesFromEnv(): AppServices {
  const config = requireConfig();
  return createAppServices(config);
}
