import { Repository } from "typeorm";
import { telemetryPipelineConfig } from "../../config.js";
import { TelemetryEvent } from "../../entities/TelemetryEvent.js";
import {
  RecordTelemetryCrashInput,
  RecordTelemetryEventInput,
  TelemetryService,
} from "./TelemetryService.js";
import { TelemetryEventCategory, TelemetryEventName } from "../Telemetry/TelemetryEventCatalog.js";

export interface TelemetryPipelineStats {
  isRunning: boolean;
  queueSize: number;
  queueCapacity: number;
  droppedEvents: number;
  totalQueued: number;
  totalPersisted: number;
  totalFailed: number;
  lastFlushAt: string | null;
  lastCleanupAt: string | null;
}

export class TelemetryIngestionService {
  private readonly queue: RecordTelemetryEventInput[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private isCleanupRunning = false;
  private droppedEvents = 0;
  private totalQueued = 0;
  private totalPersisted = 0;
  private totalFailed = 0;
  private lastFlushAt: Date | null = null;
  private lastCleanupAt: Date | null = null;

  constructor(
    private readonly telemetryService: TelemetryService,
    private readonly telemetryRepo: Repository<TelemetryEvent>,
  ) {}

  start(): void {
    if (this.flushTimer || this.cleanupTimer) {
      return;
    }

    this.flushTimer = setInterval(() => {
      void this.flush();
    }, telemetryPipelineConfig.flushIntervalMs);

    this.cleanupTimer = setInterval(() => {
      void this.cleanupRetention();
    }, telemetryPipelineConfig.cleanupIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    await this.flush();
  }

  enqueueEvent(input: RecordTelemetryEventInput): void {
    if (!input || typeof input !== "object") return;
    this.enqueueInternal(input);
  }

  enqueueCrash(input: RecordTelemetryCrashInput): void {
    if (!input || typeof input !== "object") return;

    this.enqueueInternal({
      eventName: TelemetryEventName.ClientCrash,
      severity: input.severity ?? "error",
      category: TelemetryEventCategory.Crash,
      userId: input.userId,
      anonymousId: input.anonymousId,
      sessionId: input.sessionId,
      platform: input.platform,
      clientVersion: input.clientVersion,
      matchId: input.matchId,
      appState: input.appState,
      payload: {
        message: input.message,
        stack: input.stack,
        component: input.component,
        ...(input.payload ?? {}),
      },
    });
  }

  getStats(): TelemetryPipelineStats {
    return {
      isRunning: this.flushTimer !== null || this.cleanupTimer !== null,
      queueSize: this.queue.length,
      queueCapacity: telemetryPipelineConfig.queueMaxSize,
      droppedEvents: this.droppedEvents,
      totalQueued: this.totalQueued,
      totalPersisted: this.totalPersisted,
      totalFailed: this.totalFailed,
      lastFlushAt: this.lastFlushAt ? this.lastFlushAt.toISOString() : null,
      lastCleanupAt: this.lastCleanupAt ? this.lastCleanupAt.toISOString() : null,
    };
  }

  private enqueueInternal(input: RecordTelemetryEventInput): void {
    if (this.queue.length >= telemetryPipelineConfig.queueMaxSize) {
      this.queue.shift();
      this.droppedEvents += 1;
    }

    this.queue.push({ ...input });
    this.totalQueued += 1;

    if (this.queue.length >= telemetryPipelineConfig.batchSize) {
      void this.flush();
    }
  }

  private async flush(): Promise<void> {
    if (this.isFlushing) {
      return;
    }

    if (this.queue.length <= 0) {
      return;
    }

    this.isFlushing = true;

    try {
      while (this.queue.length > 0) {
        const batch = this.queue.splice(0, telemetryPipelineConfig.batchSize);
        if (batch.length === 0) break;

        for (const item of batch) {
          try {
            await this.telemetryService.recordEvent(item);
            this.totalPersisted += 1;
          } catch (error) {
            this.totalFailed += 1;
            console.warn("[TelemetryIngestion] Failed to persist event:", error);
          }
        }
      }

      this.lastFlushAt = new Date();
    } finally {
      this.isFlushing = false;
    }
  }

  private async cleanupRetention(): Promise<void> {
    if (this.isCleanupRunning) {
      return;
    }

    this.isCleanupRunning = true;

    try {
      const retentionMs =
        telemetryPipelineConfig.retentionDays * 24 * 60 * 60 * 1000;
      const cutoff = new Date(Date.now() - retentionMs);

      await this.telemetryRepo
        .createQueryBuilder()
        .delete()
        .from(TelemetryEvent)
        .where("createdAt < :cutoff", { cutoff })
        .execute();

      this.lastCleanupAt = new Date();
    } catch (error) {
      console.warn("[TelemetryIngestion] Retention cleanup failed:", error);
    } finally {
      this.isCleanupRunning = false;
    }
  }
}
