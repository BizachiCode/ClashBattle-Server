// src/modules/BattleSimulation/Combat/CombatTelemetry.ts

import { BattleSimulationEventType } from "../Events/BattleSimulationEvents.js";
import {
  attackCancelsCounter,
  attackHitsCounter,
  attackStartsCounter,
  projectileImpactsCounter,
  projectilesSpawnedCounter,
} from "../../Metrics/index.js";

/** Minimal shape of any battle event consumed by CombatTelemetry. */
interface TelemetrySource {
  type: string;
  payload?: unknown;
}

/**
 * @summary Per-match counters derived from the combat event stream.
 *
 * Used to diagnose combat balance issues (e.g. lots of cancelled swings
 * suggest aggro/range bugs) without flipping verbose logs on. Counters are
 * cheap to update - O(1) per drained event - and can be dumped at match
 * end or polled by an admin endpoint.
 *
 * Intentionally NOT wired into the {@link BattleSimulation} core: callers
 * pass drained events through {@link consume}. Keeps the simulation pure.
 */
export interface CombatTelemetryCounters {
  attackStarts: number;
  attackHits: number;
  attackCancels: number;
  attackCancelsByReason: Record<string, number>;
  towerAttackStarts: number;
  projectilesSpawned: number;
  projectileImpacts: number;
}

export class CombatTelemetry {
  private counters: CombatTelemetryCounters = createEmptyCounters();

  /** Returns a defensive copy of the current counters. */
  snapshot(): CombatTelemetryCounters {
    return {
      attackStarts: this.counters.attackStarts,
      attackHits: this.counters.attackHits,
      attackCancels: this.counters.attackCancels,
      attackCancelsByReason: { ...this.counters.attackCancelsByReason },
      towerAttackStarts: this.counters.towerAttackStarts,
      projectilesSpawned: this.counters.projectilesSpawned,
      projectileImpacts: this.counters.projectileImpacts,
    };
  }

  /** Resets all counters. Useful between matches when re-using the instance. */
  reset(): void {
    this.counters = createEmptyCounters();
  }

  /**
   * Consumes a batch of drained battle/simulation events and updates the
   * counters. Unknown event types are ignored so the consumer never has to
   * filter - pass the full output of `drainEvents()` directly.
   *
   * Performance: we accumulate per-event-kind deltas locally and emit ONE
   * `inc(n)` per kind to the Prometheus counters at the end. This is much
   * cheaper than `inc()` per event when a tick produces many events.
   */
  consume(events: ReadonlyArray<TelemetrySource>): void {
    let starts = 0;
    let hits = 0;
    let projSpawn = 0;
    let projImpact = 0;
    // Map of cancel reason -> count, only created when we actually see a cancel.
    let cancels: Record<string, number> | null = null;

    for (const event of events) {
      const type = event.type as BattleSimulationEventType;
      switch (type) {
        case "unit_attack_start":
          this.counters.attackStarts += 1;
          starts += 1;
          break;
        case "unit_attack_hit":
          this.counters.attackHits += 1;
          hits += 1;
          break;
        case "unit_attack_cancel": {
          this.counters.attackCancels += 1;
          const reason = extractReason(event.payload);
          this.counters.attackCancelsByReason[reason] =
            (this.counters.attackCancelsByReason[reason] ?? 0) + 1;
          if (!cancels) cancels = Object.create(null) as Record<string, number>;
          cancels[reason] = (cancels[reason] ?? 0) + 1;
          break;
        }
        case "tower_attack_start":
          this.counters.towerAttackStarts += 1;
          break;
        case "projectile_spawned":
          this.counters.projectilesSpawned += 1;
          projSpawn += 1;
          break;
        case "projectile_impact":
          this.counters.projectileImpacts += 1;
          projImpact += 1;
          break;
        default:
          break;
      }
    }

    // Batch publish to Prometheus (skip when zero - counter.inc(0) is a
    // no-op anyway but the branch is even cheaper).
    if (starts > 0) attackStartsCounter.inc(starts);
    if (hits > 0) attackHitsCounter.inc(hits);
    if (projSpawn > 0) projectilesSpawnedCounter.inc(projSpawn);
    if (projImpact > 0) projectileImpactsCounter.inc(projImpact);
    if (cancels) {
      for (const reason of Object.keys(cancels)) {
        attackCancelsCounter.inc({ reason }, cancels[reason]);
      }
    }
  }

}

function createEmptyCounters(): CombatTelemetryCounters {
  return {
    attackStarts: 0,
    attackHits: 0,
    attackCancels: 0,
    attackCancelsByReason: Object.create(null),
    towerAttackStarts: 0,
    projectilesSpawned: 0,
    projectileImpacts: 0,
  };
}

function extractReason(payload: unknown): string {
  if (payload && typeof payload === "object" && "reason" in payload) {
    const reason = (payload as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) return reason;
  }
  return "unknown";
}
