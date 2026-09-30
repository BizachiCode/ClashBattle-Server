import { Repository } from "typeorm";
import { telemetryConfig } from "../../config.js";
import { TelemetryEvent } from "../../entities/TelemetryEvent.js";
import {
  DefaultTelemetryFunnelSteps,
  TelemetryEventCategory,
  TelemetryEventName,
} from "../Telemetry/TelemetryEventCatalog.js";

type TelemetrySeverity = "debug" | "info" | "warn" | "error" | "fatal";

export interface RecordTelemetryEventInput {
  eventName: string;
  severity?: string;
  category?: string;
  userId?: number | null;
  anonymousId?: string | null;
  sessionId?: string | null;
  platform?: string | null;
  clientVersion?: string | null;
  matchId?: string | null;
  appState?: string | null;
  payload?: unknown;
}

export interface RecordTelemetryCrashInput {
  message: string;
  stack?: string;
  component?: string;
  severity?: string;
  userId?: number | null;
  anonymousId?: string | null;
  sessionId?: string | null;
  platform?: string | null;
  clientVersion?: string | null;
  matchId?: string | null;
  appState?: string | null;
  payload?: Record<string, unknown>;
}

export interface TelemetryFunnelStep {
  step: string;
  users: number;
  conversionFromPrevious: number;
  dropOffFromPrevious: number;
}

export interface TelemetryFunnelResult {
  generatedAt: string;
  filters: {
    days: number;
    steps: string[];
  };
  totals: {
    trackedActors: number;
  };
  steps: TelemetryFunnelStep[];
}

export interface TelemetryCrashInsightItem {
  signature: string;
  count: number;
  severity: TelemetrySeverity;
  lastSeenAt: string;
  platforms: string[];
  clientVersions: string[];
}

export interface TelemetryCrashInsightsResult {
  generatedAt: string;
  filters: {
    days: number;
    limit: number;
  };
  totals: {
    events: number;
    uniqueSignatures: number;
  };
  crashes: TelemetryCrashInsightItem[];
}

export interface TelemetryOverviewResult {
  generatedAt: string;
  filters: {
    days: number;
  };
  totals: {
    events: number;
    uniqueActors: number;
    crashEvents: number;
  };
  bySeverity: Array<{
    severity: string;
    count: number;
  }>;
  topEvents: Array<{
    eventName: string;
    count: number;
  }>;
}

interface CrashAggregate {
  count: number;
  severity: TelemetrySeverity;
  lastSeenAt: Date;
  platforms: Set<string>;
  clientVersions: Set<string>;
}

const SEVERITY_ORDER: Record<TelemetrySeverity, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  fatal: 4,
};

export class TelemetryService {
  constructor(private readonly telemetryRepo: Repository<TelemetryEvent>) {}

  async recordEvent(input: RecordTelemetryEventInput): Promise<TelemetryEvent> {
    const eventName = this.normalizeEventName(input.eventName);
    if (!eventName) {
      throw new Error("TELEMETRY_EVENT_NAME_REQUIRED");
    }

    const payload = this.normalizePayload(input.payload);

    const entity = this.telemetryRepo.create({
      eventName,
      severity: this.normalizeSeverity(input.severity),
      category: this.normalizeText(input.category, 48),
      userId: this.normalizeUserId(input.userId),
      anonymousId: this.normalizeText(input.anonymousId, 128),
      sessionId: this.normalizeText(input.sessionId, 128),
      platform: this.normalizeText(input.platform, 48),
      clientVersion: this.normalizeText(input.clientVersion, 48),
      matchId: this.normalizeText(input.matchId, 64),
      appState: this.normalizeText(input.appState, 64),
      payload,
    });

    return this.telemetryRepo.save(entity);
  }

  async recordCrash(input: RecordTelemetryCrashInput): Promise<TelemetryEvent> {
    const message = this.normalizeText(input.message, 512);
    if (!message) {
      throw new Error("TELEMETRY_CRASH_MESSAGE_REQUIRED");
    }

    const crashPayload: Record<string, unknown> = {
      message,
      stack: this.normalizeText(input.stack, 12000),
      component: this.normalizeText(input.component, 128),
      ...(input.payload ?? {}),
    };

    return this.recordEvent({
      eventName: "client_crash",
      severity: input.severity ?? "error",
      category: "crash",
      userId: input.userId,
      anonymousId: input.anonymousId,
      sessionId: input.sessionId,
      platform: input.platform,
      clientVersion: input.clientVersion,
      matchId: input.matchId,
      appState: input.appState,
      payload: crashPayload,
    });
  }

  async getFunnelInsights(options?: {
    days?: unknown;
    steps?: unknown;
  }): Promise<TelemetryFunnelResult> {
    const days = this.clampInt(options?.days, 1, 180, 30);
    const steps = this.resolveFunnelSteps(options?.steps);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const events = await this.telemetryRepo
      .createQueryBuilder("e")
      .where("e.createdAt >= :since", { since })
      .andWhere("e.eventName IN (:...steps)", { steps })
      .orderBy("e.createdAt", "ASC")
      .getMany();

    const actorEventNames = new Map<string, string[]>();
    for (const event of events) {
      const actorKey = this.resolveActorKey(event);
      if (!actorKey) continue;

      let list = actorEventNames.get(actorKey);
      if (!list) {
        list = [];
        actorEventNames.set(actorKey, list);
      }
      list.push(event.eventName);
    }

    const reachedByStep = new Array<number>(steps.length).fill(0);

    for (const eventNames of actorEventNames.values()) {
      let nextStep = 0;

      for (const eventName of eventNames) {
        if (nextStep >= steps.length) break;
        if (eventName === steps[nextStep]) {
          nextStep += 1;
        }
      }

      for (let i = 0; i < nextStep; i += 1) {
        reachedByStep[i] += 1;
      }
    }

    const stepRows: TelemetryFunnelStep[] = [];
    let previousCount = 0;

    for (let i = 0; i < steps.length; i += 1) {
      const users = reachedByStep[i];
      const conversionFromPrevious =
        i === 0
          ? 1
          : previousCount > 0
          ? users / previousCount
          : 0;
      const dropOffFromPrevious =
        i === 0 ? 0 : Math.max(0, previousCount - users);

      stepRows.push({
        step: steps[i],
        users,
        conversionFromPrevious,
        dropOffFromPrevious,
      });

      previousCount = users;
    }

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
        steps,
      },
      totals: {
        trackedActors: actorEventNames.size,
      },
      steps: stepRows,
    };
  }

  async getCrashInsights(options?: {
    days?: unknown;
    limit?: unknown;
  }): Promise<TelemetryCrashInsightsResult> {
    const days = this.clampInt(options?.days, 1, 90, 7);
    const limit = this.clampInt(options?.limit, 1, 100, 20);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const events = await this.telemetryRepo
      .createQueryBuilder("e")
      .where("e.createdAt >= :since", { since })
      .andWhere(
        "(e.eventName = :crashEvent OR e.category = :crashCategory OR e.severity IN (:...severities))",
        {
          crashEvent: "client_crash",
          crashCategory: "crash",
          severities: ["error", "fatal"],
        },
      )
      .orderBy("e.createdAt", "DESC")
      .take(5000)
      .getMany();

    const groups = new Map<string, CrashAggregate>();

    for (const event of events) {
      const signature = this.resolveCrashSignature(event);
      const severity = this.normalizeSeverity(event.severity);

      let agg = groups.get(signature);
      if (!agg) {
        agg = {
          count: 0,
          severity,
          lastSeenAt: event.createdAt,
          platforms: new Set<string>(),
          clientVersions: new Set<string>(),
        };
        groups.set(signature, agg);
      }

      agg.count += 1;
      if (SEVERITY_ORDER[severity] > SEVERITY_ORDER[agg.severity]) {
        agg.severity = severity;
      }
      if (event.createdAt > agg.lastSeenAt) {
        agg.lastSeenAt = event.createdAt;
      }
      if (event.platform) {
        agg.platforms.add(event.platform);
      }
      if (event.clientVersion) {
        agg.clientVersions.add(event.clientVersion);
      }
    }

    const crashes = Array.from(groups.entries())
      .map(([signature, agg]): TelemetryCrashInsightItem => ({
        signature,
        count: agg.count,
        severity: agg.severity,
        lastSeenAt: agg.lastSeenAt.toISOString(),
        platforms: Array.from(agg.platforms.values()).sort(),
        clientVersions: Array.from(agg.clientVersions.values()).sort(),
      }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return (
          new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime()
        );
      })
      .slice(0, limit);

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
        limit,
      },
      totals: {
        events: events.length,
        uniqueSignatures: groups.size,
      },
      crashes,
    };
  }

  async getOverview(options?: {
    days?: unknown;
  }): Promise<TelemetryOverviewResult> {
    const days = this.clampInt(options?.days, 1, 180, 7);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const events = await this.telemetryRepo
      .createQueryBuilder("e")
      .where("e.createdAt >= :since", { since })
      .orderBy("e.createdAt", "DESC")
      .take(20000)
      .getMany();

    const actorSet = new Set<string>();
    const bySeverity = new Map<string, number>();
    const byEventName = new Map<string, number>();
    let crashEvents = 0;

    for (const event of events) {
      const actor = this.resolveActorKey(event);
      if (actor) actorSet.add(actor);

      const severity = this.normalizeSeverity(event.severity);
      bySeverity.set(severity, (bySeverity.get(severity) ?? 0) + 1);

      byEventName.set(
        event.eventName,
        (byEventName.get(event.eventName) ?? 0) + 1,
      );

      const isCrash =
        event.eventName === TelemetryEventName.ClientCrash ||
        event.category === TelemetryEventCategory.Crash ||
        severity === "error" ||
        severity === "fatal";
      if (isCrash) {
        crashEvents += 1;
      }
    }

    const severityRows = Array.from(bySeverity.entries())
      .map(([severity, count]) => ({ severity, count }))
      .sort((a, b) => b.count - a.count);

    const topEvents = Array.from(byEventName.entries())
      .map(([eventName, count]) => ({ eventName, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
      },
      totals: {
        events: events.length,
        uniqueActors: actorSet.size,
        crashEvents,
      },
      bySeverity: severityRows,
      topEvents,
    };
  }

  private normalizePayload(payload: unknown): Record<string, unknown> | null {
    if (payload === undefined || payload === null) {
      return null;
    }

    const asObject =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : { value: payload };

    const bytes = this.safeJsonByteLength(asObject);
    if (bytes > telemetryConfig.maxPayloadBytes) {
      throw new Error("TELEMETRY_PAYLOAD_TOO_LARGE");
    }

    return asObject;
  }

  private safeJsonByteLength(value: Record<string, unknown>): number {
    try {
      return Buffer.byteLength(JSON.stringify(value), "utf-8");
    } catch {
      throw new Error("TELEMETRY_PAYLOAD_NOT_SERIALIZABLE");
    }
  }

  private resolveActorKey(event: TelemetryEvent): string | null {
    if (typeof event.userId === "number" && Number.isFinite(event.userId)) {
      return `u:${event.userId}`;
    }
    if (event.anonymousId && event.anonymousId.trim().length > 0) {
      return `a:${event.anonymousId.trim()}`;
    }
    if (event.sessionId && event.sessionId.trim().length > 0) {
      return `s:${event.sessionId.trim()}`;
    }
    return null;
  }

  private resolveCrashSignature(event: TelemetryEvent): string {
    const payload = event.payload ?? {};
    const payloadSignature = this.normalizeText(payload.signature, 180);
    if (payloadSignature) return payloadSignature;

    const payloadError = this.normalizeText(payload.error, 180);
    if (payloadError) return payloadError;

    const payloadMessage = this.normalizeText(payload.message, 180);
    if (payloadMessage) return payloadMessage;

    const eventName = this.normalizeText(event.eventName, 180);
    return eventName ?? "unknown_crash";
  }

  private resolveFunnelSteps(steps: unknown): string[] {
    if (!Array.isArray(steps) || steps.length === 0) {
      return [...DefaultTelemetryFunnelSteps];
    }

    const out: string[] = [];
    const seen = new Set<string>();

    for (const rawStep of steps) {
      const step = this.normalizeEventName(rawStep);
      if (!step) continue;
      if (seen.has(step)) continue;
      seen.add(step);
      out.push(step);
      if (out.length >= 12) break;
    }

    if (out.length < 2) {
      return [...DefaultTelemetryFunnelSteps];
    }

    return out;
  }

  private normalizeEventName(raw: unknown): string | null {
    if (typeof raw !== "string") return null;

    const normalized = raw.trim().slice(0, 64);
    if (!normalized) return null;
    return normalized;
  }

  private normalizeSeverity(raw: unknown): TelemetrySeverity {
    if (typeof raw !== "string") return "info";
    const normalized = raw.trim().toLowerCase();
    if (
      normalized === "debug" ||
      normalized === "info" ||
      normalized === "warn" ||
      normalized === "error" ||
      normalized === "fatal"
    ) {
      return normalized;
    }
    return "info";
  }

  private normalizeText(raw: unknown, maxLen: number): string | null {
    if (typeof raw !== "string") return null;
    const normalized = raw.trim();
    if (!normalized) return null;
    return normalized.slice(0, maxLen);
  }

  private normalizeUserId(raw: unknown): number | null {
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    const asInt = Math.floor(value);
    return asInt > 0 ? asInt : null;
  }

  private clampInt(
    value: unknown,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  }
}
