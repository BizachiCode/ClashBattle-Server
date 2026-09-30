// src/modules/BattleSimulation/Combat/CombatTypes.ts

import { GridCoord, TowerRuntime, UnitRuntime } from "../Session/BattleTypes.js";

/**
 * Concrete attack target resolved for a unit at a given tick.
 * Either `unitId` or `towerId` is set; `cell` is the canonical aim cell.
 */
export interface ResolvedTarget {
  cell: GridCoord;
  unitId?: number;
  towerId?: string;
}

/**
 * Reason an in-progress attack swing was cancelled before applying damage.
 * Sent inside the `unit_attack_cancel` simulation event so the client can
 * blend the animation appropriately.
 */
export type AttackCancelReason =
  | "attacker_died"
  | "attacker_stunned"
  | "target_lost";

/**
 * Lightweight view over a tower or unit candidate, accepted by the
 * targeting/damage helpers. Used to keep the public API type-safe without
 * leaking BattleSimulation internals.
 */
export interface CombatCandidate {
  unit?: UnitRuntime;
  tower?: TowerRuntime;
}
