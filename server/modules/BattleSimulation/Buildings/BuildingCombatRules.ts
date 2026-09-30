// src/modules/BattleSimulation/Buildings/BuildingCombatRules.ts

import { HiddenBuildingPhase, TowerRuntime, UnitRuntime } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";

/**
 * @summary STATELESS combat rules that only buildings exercise. No tick
 * phase, no state: the targeting predicates that already exist call these so
 * target selection, the controller and the combat tick never disagree.
 *
 *  - {@link neverAttacks}: a building with no damage (spawner hut, elixir
 *    collector, tombstone) never acquires a target, so it never plays an
 *    empty swing.
 *  - {@link isInsideDeadZone} / {@link isTowerInsideDeadZone}: Mortar-style
 *    blind spot (`buildingRules.minAttackRangeCells`), measured center to
 *    center like Clash Royale states it. 0 for everything else, so it is a
 *    single compare for every other unit.
 *  - {@link ignoresTowerLineOfSight}: structures shoot over the river and out
 *    of their own footprint, like every Clash Royale projectile.
 *
 * Determinism: pure arithmetic over runtime fields.
 */
export class BuildingCombatRules {
  /** A damage-less building (spawner, collector) never picks a target. */
  static neverAttacks(unit: UnitRuntime): boolean {
    return unit.stats.isBuilding === true && !(unit.stats.damagePerHit > 0);
  }

  /**
   * True while a pop-up building (Tesla) is underground or mid-animation: it
   * neither (re)targets nor swings until it is fully Surfaced.
   */
  static isHeldByHiddenPhase(unit: UnitRuntime): boolean {
    if (!unit.stats.buildingRules?.hidden) return false;
    return (unit.buildingState?.hiddenPhase ?? HiddenBuildingPhase.Hidden) !== HiddenBuildingPhase.Surfaced;
  }

  /** Targeting skips bodies that must not acquire anything this tick. */
  static skipsTargeting(unit: UnitRuntime): boolean {
    return BuildingCombatRules.neverAttacks(unit) || BuildingCombatRules.isHeldByHiddenPhase(unit);
  }

  /** True when a target at `targetPos` sits inside the attacker's blind spot. */
  static isInsideDeadZone(attacker: UnitRuntime, targetPos: { x: number; y: number }): boolean {
    const minRange = attacker.stats.buildingRules?.minAttackRangeCells ?? 0;
    if (minRange <= 0) return false;

    const from = attacker.position ?? attacker.cell;
    const dx = targetPos.x - from.x;
    const dy = targetPos.y - from.y;
    return dx * dx + dy * dy < minRange * minRange - 1e-6;
  }

  /** Tower flavor: the tower is inside the blind spot when its NEAREST footprint cell is. */
  static isTowerInsideDeadZone(
    ctx: BattleSimulationContext,
    attacker: UnitRuntime,
    tower: TowerRuntime,
  ): boolean {
    const minRange = attacker.stats.buildingRules?.minAttackRangeCells ?? 0;
    if (minRange <= 0) return false;

    const nearestSq = ctx.distanceSquaredToTowerFootprint(ctx.getUnitQueryPosition(attacker), tower);
    return nearestSq < minRange * minRange - 1e-6;
  }

  /** Structures ignore the ranged tower line-of-sight walk (river, own footprint). */
  static ignoresTowerLineOfSight(attacker: UnitRuntime): boolean {
    return attacker.stats.isBuilding === true;
  }
}
