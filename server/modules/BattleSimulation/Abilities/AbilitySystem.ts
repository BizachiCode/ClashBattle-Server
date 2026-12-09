// src/modules/BattleSimulation/Abilities/AbilitySystem.ts

import type { SpawnUnitParams } from "../BattleSimulation.js";
import type { AttackPhaseController } from "../Combat/AttackPhaseController.js";
import type { DamageResolver } from "../Combat/DamageResolver.js";
import {
  DashPhase,
  GridCoord,
  UnitAbilityState,
  UnitRuntime,
  UnitRuntimeStats,
} from "../Session/BattleTypes.js";

/**
 * @summary Construction/registration convention for per-tick skill drivers.
 *
 * One mechanic = one module under `Abilities/`. Each module is constructed by
 * {@link AbilityRegistry} with `(ctx, deps)` and driven in a fixed,
 * determinism-critical PHASE slot of `BattleSimulation.step` (the registry
 * exposes one method per slot, so BattleSimulation only holds small hooks).
 *
 * Kept intentionally MINIMAL - a single `update` hook. Skills whose seams do
 * not fit a per-tick driver (CHARGE, called mid-movement; SPAWN DAMAGE, DEATH
 * SPAWN, DEATH BOMB arming) expose their own small methods instead of faking
 * hooks here. The shared value is the convention, not a forced base class.
 *
 * DETERMINISM (replays re-simulate): integer ticks for every timeline,
 * `ctx.units` Map insertion-order iteration, no Math.random / Date.now.
 */
export interface AbilitySystem {
  /** Advance this ability one fixed tick. Called in its dedicated phase. */
  update(currentTick: number): void;
}

/**
 * @summary Extra simulation capabilities the ability modules need beyond the
 * shared {@link BattleSimulationContext}. BattleSimulation builds this object
 * once (closures over its private helpers), so the modules never reach into
 * the simulation class directly.
 */
export interface AbilityDeps {
  damage: DamageResolver;
  attacks: AttackPhaseController;
  mapWidth: number;
  mapHeight: number;
  /** Sim stun (cancels swings, clears targets). Freeze effects reuse it. */
  applyStun(unit: UnitRuntime, durationSeconds: number): void;
  /** Sim knockback (walkable-clamped, forces a repath). */
  applyKnockback(unit: UnitRuntime, dirX: number, dirY: number, distanceCells: number): void;
  /** Sim spawn (finds a free cell, resolves lane/path, emits unit_spawned). */
  spawnUnit(params: SpawnUnitParams): UnitRuntime | null;
  isWalkableCell(cell: GridCoord): boolean;
  /** Call whenever an ability moves a unit to another cell outside the movement sim. */
  invalidateUnitSpatialIndex(): void;
}

/**
 * Resolves the runtime stats of a unit definition at a level (provided by
 * BattleSession, which owns the unit catalog). Returns null when unknown.
 */
export type UnitStatsResolver = (unitId: string, level: number) => UnitRuntimeStats | null;

/** Lazily creates the per-unit ability state bag. */
export function abilityStateOf(unit: UnitRuntime): UnitAbilityState {
  if (!unit.abilityState) unit.abilityState = {};
  return unit.abilityState;
}

/** Replicated dash phase (0 none / 1 windup / 2 leap). */
export function dashPhaseOf(unit: UnitRuntime): number {
  return unit.abilityState?.dash?.phase ?? DashPhase.None;
}

/** Replicated spirit leap phase (0 none / 1 leaping). */
export function spiritLeapPhaseOf(unit: UnitRuntime): number {
  return unit.abilityState?.spiritLeap ? 1 : 0;
}

/** Replicated charge phase (0 none / 1 charging: speed boost on, bonus hit armed). */
export function chargePhaseOf(unit: UnitRuntime): number {
  return unit.abilityState?.isCharging === true ? 1 : 0;
}

/** Replicated stealth phase (0 visible or no stealth / 1 hidden: enemies cannot target it). */
export function stealthPhaseOf(unit: UnitRuntime): number {
  return unit.abilityState?.stealthHidden === true ? 1 : 0;
}

/** Replicated rage phase (0 none / 1 raged: faster move + attack). */
export function ragePhaseOf(unit: UnitRuntime): number {
  return (unit.abilityState?.rageRemaining ?? 0) > 0 ? 1 : 0;
}

/** Converts seconds to a whole number of ticks (>= min). Deterministic. */
export function secondsToTicks(seconds: number, tickRate: number, min = 1): number {
  return Math.max(min, Math.ceil(Math.max(0, seconds) * tickRate - 1e-9));
}
