// src/modules/BattleSimulation/Session/BattleTuning.ts

import { GameplaySettingsConfig } from "../../DTOs/GameplaySettingsDTO.js";

/**
 * @summary Battle tuning read from Unity's GameplaySettings ScriptableObject
 * (exported in gameplay_settings.json). The offline simulator reads the SAME
 * ScriptableObject, so both backends play with identical numbers.
 *
 * Defaults are the C# field initializers of `GameplaySettings.cs`: a key that
 * is missing (older export) or not a finite number falls back to its default,
 * never to NaN. Values are clamped to the same ranges the Inspector enforces.
 */
export interface BattleTuning {
  // ---- Combat flow ----
  /** Seconds after a swing starts during which a walking unit takes in-range targets only (no new chase). */
  postAttackRetargetLockSeconds: number;
  /** Fraction of the attack cooldown a unit waits before the first swing of its life. */
  firstAttackCooldownFraction: number;

  // ---- Multi-unit cards ----
  /** Radius (cells) of the spawn circle of a multi-unit card. */
  multiSpawnRadius: number;
  /** Extra deploy delay per unit index (seconds). */
  multiSpawnDelayBase: number;
  /** Random +- variance on that delay (seconds). */
  multiSpawnDelayVariance: number;
  /** Fallback rings searched when the circle has too few legal cells. */
  multiSpawnFallbackRings: number;

  // ---- Card play + bots ----
  /** Nobody (players and bots) plays a card before this match time (seconds). */
  initialCardPlayDelaySeconds: number;
  /** Bot think delay range between plays (seconds). */
  botThinkMinSeconds: number;
  botThinkMaxSeconds: number;
  /** Random cells a bot samples per card before giving up. */
  botMaxPlacementAttempts: number;
  /** Aggressive bots: think delay multiplier (faster tempo). */
  botAggressiveThinkMultiplier: number;
  /** Defensive bots: hold elixir until this much, unless an enemy troop is on their half. */
  botDefensiveMinElixir: number;

  // ---- Targeting (Targeting/*, Navigation/MeleeApproach) ----
  /** Extra cells a unit keeps attacking past its range (retention only, never acquisition). */
  attackRangeHysteresisCells: number;
  /** Extra drift allowed while the first swing on a fresh target is owed. */
  swingCommitGraceCells: number;
  /** Melee units lock onto their tower at attackRange + this. */
  meleeTowerLockExtraCells: number;
  /** Floor of the troop aggro radius of walking units (Clash Royale "reactive aggro"). */
  reactiveTroopAggroRangeCells: number;
  /** A chase lasts at most this long before the unit re-picks its lane objective. */
  chaseLeashSeconds: number;
  /** Extra distance a melee attacker accepts to reach a free slot instead of queueing. */
  meleeApproachDetourToleranceCells: number;

  // ---- Movement (UnitMovementSimulator; the offline simulator uses the per-tick caps) ----
  /** Path cost per cell of distance from a painted lane corridor (0 = no lane bias). */
  laneBiasWeight: number;
  /** Distance (cells) at which the lane penalty stops growing. */
  lanePenaltyCapCells: number;
  /** Movement budget (cells) a unit may carry over between ticks. */
  moveCarryCapCells: number;
  /** Max distance (cells) a unit advances in one tick. */
  maxMoveCellsPerTick: number;
  /** Max cell-to-cell transitions a unit commits in one tick. */
  maxCellTransitionsPerTick: number;
  /** Radius (cells) searched for the nearest walkable cell when a path start/goal is blocked. */
  walkableSearchRadiusCells: number;
}

export const BATTLE_TUNING_DEFAULTS: Readonly<BattleTuning> = Object.freeze({
  postAttackRetargetLockSeconds: 0.5,
  firstAttackCooldownFraction: 0.3,

  multiSpawnRadius: 1.2,
  multiSpawnDelayBase: 0.1,
  multiSpawnDelayVariance: 0.05,
  multiSpawnFallbackRings: 3,

  initialCardPlayDelaySeconds: 2.5,
  botThinkMinSeconds: 1.0,
  botThinkMaxSeconds: 2.4,
  botMaxPlacementAttempts: 24,
  botAggressiveThinkMultiplier: 0.7,
  botDefensiveMinElixir: 7,

  attackRangeHysteresisCells: 0.5,
  swingCommitGraceCells: 1.0,
  meleeTowerLockExtraCells: 1.0,
  reactiveTroopAggroRangeCells: 5.5,
  chaseLeashSeconds: 3.0,
  meleeApproachDetourToleranceCells: 1.0,

  laneBiasWeight: 0.2,
  lanePenaltyCapCells: 6,
  moveCarryCapCells: 1.5,
  maxMoveCellsPerTick: 1.0,
  maxCellTransitionsPerTick: 1,
  walkableSearchRadiusCells: 10,
});

function num(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  const n = typeof value === "number" ? value : Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function int(value: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  return Math.round(num(value, fallback, min, max));
}

/** Resolves every tuning value from the exported settings (defaults for missing keys). */
export function resolveBattleTuning(
  gameplay?: Partial<GameplaySettingsConfig> | null,
): BattleTuning {
  const g = (gameplay ?? {}) as Record<string, unknown>;
  const d = BATTLE_TUNING_DEFAULTS;
  const botThinkMinSeconds = num(g.botThinkMinSeconds, d.botThinkMinSeconds, 0.05);
  return {
    postAttackRetargetLockSeconds: num(g.postAttackRetargetLockSeconds, d.postAttackRetargetLockSeconds, 0),
    firstAttackCooldownFraction: num(g.firstAttackCooldownFraction, d.firstAttackCooldownFraction, 0, 1),

    multiSpawnRadius: num(g.multiSpawnRadius, d.multiSpawnRadius, 0.1),
    multiSpawnDelayBase: num(g.multiSpawnDelayBase, d.multiSpawnDelayBase, 0),
    multiSpawnDelayVariance: num(g.multiSpawnDelayVariance, d.multiSpawnDelayVariance, 0),
    multiSpawnFallbackRings: int(g.multiSpawnFallbackRings, d.multiSpawnFallbackRings, 1),

    initialCardPlayDelaySeconds: num(g.initialCardPlayDelaySeconds, d.initialCardPlayDelaySeconds, 0),
    botThinkMinSeconds,
    botThinkMaxSeconds: Math.max(botThinkMinSeconds, num(g.botThinkMaxSeconds, d.botThinkMaxSeconds, 0.05)),
    botMaxPlacementAttempts: int(g.botMaxPlacementAttempts, d.botMaxPlacementAttempts, 1),
    botAggressiveThinkMultiplier: num(g.botAggressiveThinkMultiplier, d.botAggressiveThinkMultiplier, 0.1, 1),
    botDefensiveMinElixir: num(g.botDefensiveMinElixir, d.botDefensiveMinElixir, 0, 20),

    attackRangeHysteresisCells: num(g.attackRangeHysteresisCells, d.attackRangeHysteresisCells, 0),
    swingCommitGraceCells: num(g.swingCommitGraceCells, d.swingCommitGraceCells, 0),
    meleeTowerLockExtraCells: num(g.meleeTowerLockExtraCells, d.meleeTowerLockExtraCells, 0),
    reactiveTroopAggroRangeCells: num(g.reactiveTroopAggroRangeCells, d.reactiveTroopAggroRangeCells, 0),
    chaseLeashSeconds: num(g.chaseLeashSeconds, d.chaseLeashSeconds, 0.1),
    meleeApproachDetourToleranceCells: num(
      g.meleeApproachDetourToleranceCells,
      d.meleeApproachDetourToleranceCells,
      0,
    ),

    laneBiasWeight: num(g.laneBiasWeight, d.laneBiasWeight, 0),
    lanePenaltyCapCells: num(g.lanePenaltyCapCells, d.lanePenaltyCapCells, 0),
    moveCarryCapCells: num(g.moveCarryCapCells, d.moveCarryCapCells, 0.1),
    maxMoveCellsPerTick: num(g.maxMoveCellsPerTick, d.maxMoveCellsPerTick, 0.05),
    maxCellTransitionsPerTick: int(g.maxCellTransitionsPerTick, d.maxCellTransitionsPerTick, 1),
    walkableSearchRadiusCells: int(g.walkableSearchRadiusCells, d.walkableSearchRadiusCells, 1),
  };
}

/** Tuning of a simulation context (test doubles without one get the defaults). */
export function tuningOf(ctx: { readonly tuning?: BattleTuning } | null | undefined): BattleTuning {
  return ctx?.tuning ?? BATTLE_TUNING_DEFAULTS;
}
