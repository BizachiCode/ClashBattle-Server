// src/modules/BattleSimulation/Targeting/TargetRetention.ts

import { GridCoord, TowerRuntime, UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { ResolvedTarget } from "../Combat/CombatTypes.js";
import { aimCellOf } from "../Buildings/BuildingFootprint.js";
import { BuildingCombatRules } from "../Buildings/BuildingCombatRules.js";
import { tuningOf } from "../Session/BattleTuning.js";

/*
 * Target-commitment bands, exported from Unity's GameplaySettings > Targeting
 * (Session/BattleTuning, read through tuningOf(ctx)). The offline simulator
 * reads the same ScriptableObject in
 * `Offline/Targeting/OfflineBattleSimulator.Targeting.cs`.
 *  - attackRangeHysteresisCells (0.5): extra cells a unit keeps attacking past
 *    its range. Added ONLY to the "still in range" (retention) checks, never to
 *    acquisition, so an attack still starts exactly at attackRange - this only
 *    kills the attack/walk jitter at the range boundary.
 *  - swingCommitGraceCells (1.0): once a unit ACQUIRED its attack target in
 *    range, the target may drift this many EXTRA cells without cancelling the
 *    owed first swing (kills the "enters range, cancels, chases" loop).
 *  - meleeTowerLockExtraCells (1.0): a melee unit marching on an enemy tower
 *    locks onto it at attackRange + this; ranged units lock at attack range.
 */

/**
 * @summary Retention side of targeting: "is the target I ALREADY have still
 * mine?". Acquisition (TargetSelection) uses the exact attack range; retention
 * adds the hysteresis band and, while the first swing on a fresh target is
 * owed, the swing-commit grace band. The targeting controller and the combat
 * tick both validate through {@link resolveRetainedTarget}, so the two layers
 * can never disagree and flip-flop a unit between Attacking and Walking.
 *
 * A retained target is dropped only when it dies, becomes untargetable
 * (stealth / dash leap / hidden building / filters), or leaves the widened
 * range. Pure queries over the context: no mutation, deterministic.
 */
export class TargetRetention {
  /** Grace band the unit currently gets on top of the hysteresis. */
  static graceCellsFor(ctx: BattleSimulationContext, unit: UnitRuntime): number {
    return unit.swingCommitLocked === true ? tuningOf(ctx).swingCommitGraceCells : 0;
  }

  /**
   * Retention range check against a unit target cell (melee: Chebyshev like
   * acquisition; ranged: Euclidean), widened by hysteresis + `extraCells`.
   */
  static isStillWithinAttackRange(
    ctx: BattleSimulationContext,
    unit: UnitRuntime,
    targetCell: GridCoord,
    extraCells = 0,
  ): boolean {
    if (BuildingCombatRules.isInsideDeadZone(unit, targetCell)) return false;
    const reach =
      Math.max(0, unit.stats.attackRangeCells) +
      tuningOf(ctx).attackRangeHysteresisCells +
      Math.max(0, extraCells);
    if (!unit.stats.isRanged) {
      return ctx.chebyshevDistanceUnitToCell(unit, targetCell) <= reach + 1e-6;
    }
    return ctx.distanceSquaredUnitToCell(unit, targetCell) <= reach * reach + 1e-6;
  }

  /** Tower flavor of {@link isStillWithinAttackRange} (nearest footprint cell). */
  static isStillWithinAttackRangeToTower(
    ctx: BattleSimulationContext,
    unit: UnitRuntime,
    tower: TowerRuntime,
    extraCells = 0,
  ): boolean {
    if (BuildingCombatRules.isTowerInsideDeadZone(ctx, unit, tower)) return false;
    const reach =
      Math.max(0, unit.stats.attackRangeCells) +
      tuningOf(ctx).attackRangeHysteresisCells +
      Math.max(0, extraCells);
    return TargetRetention.isTowerWithinReach(ctx, unit, tower, reach);
  }

  /**
   * Tower lock corridor: true when the unit is close enough to `tower` that
   * it must LOCK onto it (melee: attackRange + MELEE_TOWER_LOCK_EXTRA_CELLS;
   * ranged: plain attack range).
   */
  static isWithinTowerLockRange(
    ctx: BattleSimulationContext,
    unit: UnitRuntime,
    tower: TowerRuntime,
  ): boolean {
    if (unit.stats.isRanged) return ctx.isWithinAttackRangeToTower(unit, tower);
    const reach =
      Math.max(0, unit.stats.attackRangeCells) + tuningOf(ctx).meleeTowerLockExtraCells;
    return TargetRetention.isTowerWithinReach(ctx, unit, tower, reach);
  }

  /**
   * The unit's current attack target when it is still valid to KEEP (alive,
   * not deploying, hittable by the unit's air/ground/building filters, not
   * untargetable, inside the retention range with line of sight). Null when
   * the target is lost.
   */
  static resolveRetainedTarget(
    ctx: BattleSimulationContext,
    unit: UnitRuntime,
  ): ResolvedTarget | null {
    if (ctx.isUnitDeploying(unit)) return null;
    const grace = TargetRetention.graceCellsFor(ctx, unit);

    if (unit.targetUnitId !== null) {
      const enemy = ctx.getUnit(unit.targetUnitId);
      if (
        enemy &&
        enemy.hp > 0 &&
        !ctx.isUnitDeploying(enemy) &&
        // Untargetable (dash leap, spirit leap, hidden building) drops the
        // lock through the ability guard inside canUnitHitCandidate.
        ctx.canUnitHitCandidate(unit, { unit: enemy })
      ) {
        // Multi-cell buildings are hit through their nearest footprint cell.
        const aimCell = aimCellOf(enemy, ctx.getUnitQueryPosition(unit));
        if (
          TargetRetention.isStillWithinAttackRange(ctx, unit, aimCell, grace) &&
          ctx.hasLineOfSightForUnit(unit, aimCell)
        ) {
          return { cell: aimCell, unitId: enemy.id };
        }
      }
    }

    if (unit.targetTowerId !== null) {
      const tower = ctx.getTower(unit.targetTowerId);
      if (tower && tower.alive && tower.hp > 0 && ctx.canUnitHitCandidate(unit, { tower })) {
        if (
          TargetRetention.isStillWithinAttackRangeToTower(ctx, unit, tower, grace) &&
          ctx.hasTowerLineOfSightForUnit(unit, tower)
        ) {
          const cell = ctx.getTowerTargetCellForAttacker(ctx.getUnitQueryPosition(unit), tower);
          return { cell, towerId: tower.id };
        }
      }
    }

    return null;
  }

  private static isTowerWithinReach(
    ctx: BattleSimulationContext,
    unit: UnitRuntime,
    tower: TowerRuntime,
    reach: number,
  ): boolean {
    if (!unit.stats.isRanged) {
      for (const cell of ctx.getTowerFootprintCells(tower)) {
        if (ctx.chebyshevDistanceUnitToCell(unit, cell) <= reach + 1e-6) return true;
      }
      return false;
    }
    const distSq = ctx.distanceSquaredToTowerFootprint(ctx.getUnitQueryPosition(unit), tower);
    return distSq <= reach * reach + 1e-6;
  }
}
