// src/modules/BattleSimulation/Combat/BattleSimulationContext.ts

import {
  BattleTeam,
  GridCoord,
  ProjectileRuntime,
  TowerRuntime,
  UnitRuntime,
} from "../Session/BattleTypes.js";
import { BattleSimulationEventType } from "../Events/BattleSimulationEvents.js";
import { CombatCandidate } from "./CombatTypes.js";
import { BattleTuning } from "../Session/BattleTuning.js";

/**
 * @summary Slice of {@link BattleSimulation} that combat & targeting
 * subsystems are allowed to depend on.
 *
 * Keeps each subsystem focused (it can't reach into spell handling,
 * navmesh, etc.) and gives a single seam to mock when unit-testing
 * the combat layer in isolation.
 */
export interface BattleSimulationContext {
  // ---- Identity / clock ----
  readonly currentTick: number;
  readonly elapsedSeconds: number;
  readonly tickRate: number;
  /**
   * Exported GameplaySettings battle tuning (Session/BattleTuning). Optional so
   * test doubles keep compiling; read through `tuningOf(ctx)` (defaults when absent).
   */
  readonly tuning?: BattleTuning;

  // ---- Entity registries ----
  getUnit(id: number): UnitRuntime | undefined;
  getTower(id: string): TowerRuntime | undefined;
  readonly units: ReadonlyMap<number, UnitRuntime>;
  readonly towers: ReadonlyMap<string, TowerRuntime>;
  readonly projectiles: Map<number, ProjectileRuntime>;

  // ---- Mutators owned by the sim ----
  allocateProjectileId(): number;
  markOccupancyDirty(): void;
  onTowerDestroyed(tower: TowerRuntime): void;
  /**
   * A tower just lost HP (`prevHp` = HP before the hit). Drives the king
   * activation (Towers/KingTowerRules). Optional so test doubles keep compiling.
   */
  onTowerDamaged?(tower: TowerRuntime, prevHp: number): void;

  // ---- Event stream ----
  emitEvent(type: BattleSimulationEventType, payload: unknown): void;

  // ---- Spatial / geometry helpers (computed by the sim core) ----
  forEachEnemyUnitInRadius(
    team: BattleTeam,
    center: GridCoord,
    radiusCells: number,
    visitor: (unit: UnitRuntime) => void,
  ): void;

  isUnitDeploying(unit: UnitRuntime): boolean;
  canUnitMove(unit: UnitRuntime): boolean;

  isWithinAttackRange(unit: UnitRuntime, cell: GridCoord): boolean;
  isWithinAttackRangeToTower(unit: UnitRuntime, tower: TowerRuntime): boolean;
  hasLineOfSightForUnit(unit: UnitRuntime, cell: GridCoord): boolean;
  hasTowerLineOfSightForUnit(unit: UnitRuntime, tower: TowerRuntime): boolean;

  getTowerTargetCellForAttacker(
    attackerPoint: { x: number; y: number },
    tower: TowerRuntime,
  ): GridCoord;
  getTowerFootprintCells(tower: TowerRuntime): GridCoord[];
  distanceSquaredToTowerFootprint(
    from: { x: number; y: number },
    tower: TowerRuntime,
  ): number;
  distanceSquaredUnitToCell(unit: UnitRuntime, target: GridCoord): number;
  chebyshevDistanceUnitToCell(unit: UnitRuntime, target: GridCoord): number;
  getUnitQueryPosition(unit: UnitRuntime): { x: number; y: number };

  canUnitHitCandidate(unit: UnitRuntime, candidate: CombatCandidate): boolean;

  // ---- Ability seams (Abilities/AbilityRegistry). Optional so test doubles
  // of this interface keep compiling; absent = plain behavior. ----

  /**
   * Damage of the melee hit `unit` lands right now, including ability
   * bonuses (a Charge hit). Consumes the bonus. Absent = damagePerHit.
   */
  resolveAttackHitDamage?(unit: UnitRuntime): number;

  /**
   * Hit-speed multiplier of `unit` right now (a raged troop swings faster,
   * Abilities/RageSystem; a unit slowed by a spell zone swings slower,
   * Spells/SpellSlowStatus). The attack animation and the gap between
   * swings are divided by it. Absent = 1.
   */
  attackSpeedMultiplier?(unit: UnitRuntime): number;
}
