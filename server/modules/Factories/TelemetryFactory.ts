import { AppDataSource } from "../../database.js";
import { TelemetryEvent } from "../../entities/TelemetryEvent.js";
import { TelemetryIngestionService } from "../Services/TelemetryIngestionService.js";
import { TelemetryService } from "../Services/TelemetryService.js";

let telemetryServiceInstance: TelemetryService | null = null;
let telemetryIngestionInstance: TelemetryIngestionService | null = null;

export function getTelemetryService(): TelemetryService {
  if (!telemetryServiceInstance) {
    const telemetryRepo = AppDataSource.getRepository(TelemetryEvent);
    telemetryServiceInstance = new TelemetryService(telemetryRepo);
  }

  return telemetryServiceInstance;
}

export function getTelemetryIngestionService(): TelemetryIngestionService {
  if (!telemetryIngestionInstance) {
    const telemetryRepo = AppDataSource.getRepository(TelemetryEvent);
    telemetryIngestionInstance = new TelemetryIngestionService(
      getTelemetryService(),
      telemetryRepo,
    );
  }

  return telemetryIngestionInstance;
}

export function startTelemetryPipeline(): void {
  getTelemetryIngestionService().start();
}

export async function stopTelemetryPipeline(): Promise<void> {
  if (!telemetryIngestionInstance) {
    return;
  }

  await telemetryIngestionInstance.stop();
}
