// src/modules/Replay/ReplayUnitPhases.ts

import type { UnitRuntime } from "../BattleSimulation/Session/BattleTypes.js";
import {
  chargePhaseOf,
  dashPhaseOf,
  spiritLeapPhaseOf,
} from "../BattleSimulation/Abilities/AbilitySystem.js";
import {
  hiddenPhaseOf,
  infernoStageOf,
} from "../BattleSimulation/Buildings/BuildingSystems.js";
import type { ReplayEvent } from "./ReplayCapture.js";

/**
 * @summary Replay recording of the replicated unit phases (schema fields
 * 30-34: dashPhase, spiritLeapPhase, chargePhase, infernoStage, hiddenPhase).
 *
 * Snapshots run at ~4 Hz, too coarse for a dash windup or a spirit leap, so
 * the phases are NOT part of the snapshot frame. Every simulation tick the
 * capture compares each unit's phases with the last recorded ones and, on a
 * change, appends ONE `unit_phases` event at that exact tick.
 *
 * Payload (one-letter keys, like the snapshot frame; only the fields that
 * changed since the previous event of that unit are written):
 *   i  : unit runtime id
 *   dp : dashPhase        (0 none / 1 windup / 2 leap)
 *   sl : spiritLeapPhase  (0 none / 1 leaping)
 *   cp : chargePhase      (0 none / 1 charging)
 *   is : infernoStage     (0 weakest / not beaming, then 1, 2, ...)
 *   hd : hiddenPhase      (0 surfaced / 1 hidden / 2 rising / 3 sinking)
 *
 * A unit starts from all zeros (the schema defaults), so its first event only
 * carries its non-zero phases (a Tesla spawns with `hd: 1`).
 *
 * Compatibility: replays recorded before this module have no `unit_phases`
 * events and play back with every phase at 0 (the old behavior); older
 * clients skip the unknown event type. Client mirror: ReplayUnitPhases.cs
 * (playback in ReplaySimulator, offline recording in OfflineReplayRecorder).
 *
 * Cost: five field reads per unit per tick, one Map lookup, no allocation
 * unless a phase changed.
 */
export const REPLAY_UNIT_PHASES_EVENT = "unit_phases";

/** Payload of a `unit_phases` replay event (see the module summary). */
export interface ReplayUnitPhasesPayload {
  i: number;
  dp?: number;
  sl?: number;
  cp?: number;
  is?: number;
  hd?: number;
}

// One byte per phase, packed into a single (exact, < 2^53) number so the
// per-tick comparison is one equality check.
const DP = 1;
const SL = 0x100;
const CP = 0x10000;
const IS = 0x1000000;
const HD = 0x100000000;

function byte(v: number): number {
  const n = Math.trunc(Number(v) || 0);
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function field(packed: number, unit: number): number {
  return Math.floor(packed / unit) % 256;
}

/** Packs the five replicated phases of `unit` (same getters as the state sync). */
export function packUnitPhases(unit: UnitRuntime): number {
  return (
    byte(dashPhaseOf(unit)) * DP +
    byte(spiritLeapPhaseOf(unit)) * SL +
    byte(chargePhaseOf(unit)) * CP +
    byte(infernoStageOf(unit)) * IS +
    byte(hiddenPhaseOf(unit)) * HD
  );
}

/** Builds the payload holding only the fields that differ between two packed values. */
export function diffUnitPhases(id: number, previous: number, next: number): ReplayUnitPhasesPayload {
  const p: ReplayUnitPhasesPayload = { i: id | 0 };
  if (field(previous, DP) !== field(next, DP)) p.dp = field(next, DP);
  if (field(previous, SL) !== field(next, SL)) p.sl = field(next, SL);
  if (field(previous, CP) !== field(next, CP)) p.cp = field(next, CP);
  if (field(previous, IS) !== field(next, IS)) p.is = field(next, IS);
  if (field(previous, HD) !== field(next, HD)) p.hd = field(next, HD);
  return p;
}

/**
 * @summary Per-match phase tracker owned by ReplayCapture. Remembers the last
 * packed phases per unit and emits a `unit_phases` event on change.
 */
export class ReplayUnitPhaseTracker {
  private readonly last = new Map<number, number>();

  /** Appends one `unit_phases` event to `out` for every unit whose phases changed. */
  scan(tick: number, units: Iterable<UnitRuntime>, out: ReplayEvent[]): void {
    for (const unit of units) {
      const next = packUnitPhases(unit);
      const previous = this.last.get(unit.id) ?? 0;
      if (next === previous) continue;

      this.last.set(unit.id, next);
      out.push({
        t: tick | 0,
        e: REPLAY_UNIT_PHASES_EVENT,
        p: diffUnitPhases(unit.id, previous, next),
      });
    }
  }

  /** Drops the memory of a despawned unit. */
  forget(unitId: number): void {
    this.last.delete(unitId);
  }
}
