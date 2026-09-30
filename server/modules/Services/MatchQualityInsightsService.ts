import { MoreThanOrEqual, Repository } from "typeorm";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { TelemetryEvent } from "../../entities/TelemetryEvent.js";
import { TelemetryEventName } from "../Telemetry/TelemetryEventCatalog.js";

export interface MatchQualityInsightsResult {
  generatedAt: string;
  filters: {
    days: number;
  };
  totals: {
    matchesCreated: number;
    matchesFinished: number;
    matchesCancelled: number;
    completionRate: number;
    drawRate: number;
    avgDurationSec: number;
    p95DurationSec: number;
  };
  resultReasons: Array<{
    reason: string;
    count: number;
  }>;
  incidents: {
    disconnectEvents: number;
    reconnectEvents: number;
    reconnectTimeoutEvents: number;
    playCardRejectedEvents: number;
  };
}

export class MatchQualityInsightsService {
  constructor(
    private readonly matchRepo: Repository<BattleMatch>,
    private readonly telemetryRepo: Repository<TelemetryEvent>,
  ) {}

  async getOverview(options?: {
    days?: unknown;
  }): Promise<MatchQualityInsightsResult> {
    const days = this.clampInt(options?.days, 1, 180, 14);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const matches = await this.matchRepo.find({
      where: { createdAt: MoreThanOrEqual(since) },
      order: { createdAt: "DESC" },
      take: 100000,
    });

    const durations: number[] = [];
    let finished = 0;
    let cancelled = 0;
    let draws = 0;

    for (const match of matches) {
      if (match.status === "finished") {
        finished += 1;
        if (!match.winnerUserId) {
          draws += 1;
        }
      } else if (match.status === "cancelled") {
        cancelled += 1;
      }

      if (match.startedAt && match.endedAt) {
        const duration =
          (match.endedAt.getTime() - match.startedAt.getTime()) / 1000;
        if (Number.isFinite(duration) && duration >= 0) {
          durations.push(duration);
        }
      }
    }

    durations.sort((a, b) => a - b);
    const avgDurationSec =
      durations.length > 0
        ? durations.reduce((sum, value) => sum + value, 0) / durations.length
        : 0;
    const p95DurationSec =
      durations.length > 0
        ? durations[Math.max(0, Math.floor(durations.length * 0.95) - 1)]
        : 0;

    const completionRate = matches.length > 0 ? finished / matches.length : 0;
    const drawRate = finished > 0 ? draws / finished : 0;

    const telemetryEvents = await this.telemetryRepo
      .createQueryBuilder("e")
      .where("e.createdAt >= :since", { since })
      .andWhere(
        "e.eventName IN (:...eventNames)",
        {
          eventNames: [
            TelemetryEventName.BattleFinished,
            TelemetryEventName.BattleDisconnected,
            TelemetryEventName.BattleReconnected,
            "battle_reconnect_timeout",
            TelemetryEventName.BattlePlayCardRejected,
          ],
        },
      )
      .orderBy("e.createdAt", "DESC")
      .take(50000)
      .getMany();

    const reasonCount = new Map<string, number>();
    const uniqueMatchReason = new Set<string>();

    let disconnectEvents = 0;
    let reconnectEvents = 0;
    let reconnectTimeoutEvents = 0;
    let playCardRejectedEvents = 0;

    for (const event of telemetryEvents) {
      if (event.eventName === TelemetryEventName.BattleFinished) {
        const reason = this.readPayloadString(event.payload, "reason") ?? "unknown";
        const dedupeKey = `${event.matchId ?? "no_match"}::${reason}`;
        if (!uniqueMatchReason.has(dedupeKey)) {
          uniqueMatchReason.add(dedupeKey);
          reasonCount.set(reason, (reasonCount.get(reason) ?? 0) + 1);
        }
        continue;
      }

      if (event.eventName === TelemetryEventName.BattleDisconnected) {
        disconnectEvents += 1;
      } else if (event.eventName === TelemetryEventName.BattleReconnected) {
        reconnectEvents += 1;
      } else if (event.eventName === "battle_reconnect_timeout") {
        reconnectTimeoutEvents += 1;
      } else if (event.eventName === TelemetryEventName.BattlePlayCardRejected) {
        playCardRejectedEvents += 1;
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
      },
      totals: {
        matchesCreated: matches.length,
        matchesFinished: finished,
        matchesCancelled: cancelled,
        completionRate,
        drawRate,
        avgDurationSec,
        p95DurationSec,
      },
      resultReasons: Array.from(reasonCount.entries())
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      incidents: {
        disconnectEvents,
        reconnectEvents,
        reconnectTimeoutEvents,
        playCardRejectedEvents,
      },
    };
  }

  private readPayloadString(
    payload: Record<string, unknown> | null,
    key: string,
  ): string | null {
    if (!payload || typeof payload !== "object") return null;
    const value = payload[key];
    if (typeof value !== "string") return null;
    const normalized = value.trim();
    return normalized.length > 0 ? normalized : null;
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
