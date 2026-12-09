// src/modules/Replay/ReplayUnitPhases.ts

import type { UnitRuntime } from "../BattleSimulation/Session/BattleTypes.js";
import {
  chargePhaseOf,
  dashPhaseOf,
  ragePhaseOf,
  spiritLeapPhaseOf,
  stealthPhaseOf,
} from "../BattleSimulation/Abilities/AbilitySystem.js";
import {
  hiddenPhaseOf,
  infernoStageOf,
} from "../BattleSimulation/Buildings/BuildingSystems.js";
import { frozenPhaseOf } from "../BattleSimulation/Spells/SpellFreezeStatus.js";
import type { ReplayEvent } from "./ReplayCapture.js";

/**
 * @summary Replay recording of the replicated unit phases (schema fields
 * 30-37: dashPhase, spiritLeapPhase, chargePhase, infernoStage, hiddenPhase,
 * stealthPhase, ragePhase, frozenPhase).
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
 *   st : stealthPhase     (0 visible / 1 hidden)
 *   rg : ragePhase        (0 none / 1 raged)
 *   fz : frozenPhase      (0 none / 1 frozen look, Spells/SpellFreezeStatus)
 *
 * A unit starts from all zeros (the schema defaults), so its first event only
 * carries its non-zero phases (a Tesla spawns with `hd: 1`).
 *
 * Compatibility: replays recorded before this module have no `unit_phases`
 * events and play back with every phase at 0 (the old behavior); older
 * clients skip the unknown event type. Client mirror: ReplayUnitPhases.cs
 * (playback in ReplaySimulator, offline recording in OfflineReplayRecorder).
 *
 * Cost: eight field reads per unit per tick, one Map lookup, no allocation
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
  st?: number;
  rg?: number;
  fz?: number;
}

// One byte per phase (a nibble for the 0/1 status phases), packed into a
// single (exact, < 2^53) number so the per-tick comparison is one equality check.
const DP = 1;
const SL = 0x100;
const CP = 0x10000;
const IS = 0x1000000;
const HD = 0x100000000;
const ST = 0x10000000000; // 4 bits
const RG = 0x100000000000; // 4 bits
const FZ = 0x1000000000000; // 4 bits (top: < 2^52, still exact)

function byte(v: number): number {
  const n = Math.trunc(Number(v) || 0);
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function nibble(v: number): number {
  const n = Math.trunc(Number(v) || 0);
  return n < 0 ? 0 : n > 15 ? 15 : n;
}

function field(packed: number, unit: number): number {
  return Math.floor(packed / unit) % 256;
}

function field4(packed: number, unit: number): number {
  return Math.floor(packed / unit) % 16;
}

/** Packs the eight replicated phases of `unit` (same getters as the state sync). */
export function packUnitPhases(unit: UnitRuntime): number {
  return (
    byte(dashPhaseOf(unit)) * DP +
    byte(spiritLeapPhaseOf(unit)) * SL +
    byte(chargePhaseOf(unit)) * CP +
    byte(infernoStageOf(unit)) * IS +
    byte(hiddenPhaseOf(unit)) * HD +
    nibble(stealthPhaseOf(unit)) * ST +
    nibble(ragePhaseOf(unit)) * RG +
    nibble(frozenPhaseOf(unit)) * FZ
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
  if (field4(previous, ST) !== field4(next, ST)) p.st = field4(next, ST);
  if (field4(previous, RG) !== field4(next, RG)) p.rg = field4(next, RG);
  if (field4(previous, FZ) !== field4(next, FZ)) p.fz = field4(next, FZ);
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
