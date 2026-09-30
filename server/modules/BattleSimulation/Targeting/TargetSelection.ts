// src/modules/BattleSimulation/Targeting/TargetSelection.ts

import { GridCoord, UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { ResolvedTarget } from "../Combat/CombatTypes.js";
import { aimCellOf } from "../Buildings/BuildingFootprint.js";
import { BuildingCombatRules } from "../Buildings/BuildingCombatRules.js";
import { tuningOf } from "../Session/BattleTuning.js";

/**
 * @summary Pure target-search helpers used by the targeting controller.
 *
 * Each method walks the candidate set (units inside the spatial index +
 * tower registry) and picks the best by distance, respecting:
 *  - The unit's `targeting` rule (Ground/Air/Buildings).
 *  - The unit's `preferredTarget` (Any/BuildingOnly/TowerOnly/TroopOnly).
 *  - Range/LOS predicates owned by the simulation core.
 *
 * No mutation happens here - callers decide what to do with the result.
 */
export class TargetSelection {
  constructor(private readonly ctx: BattleSimulationContext) {}

  /**
   * @summary Clash Royale-style "reactive aggro" floor for troops
   * (GameplaySettings.reactiveTroopAggroRangeCells, default 5.5). Walking units
   * detect enemy troops within this radius even when their configured
   * aggroRangeCells is smaller. Does not apply to tower aggro.
   */
  get reactiveTroopAggroRange(): number {
    return tuningOf(this.ctx).reactiveTroopAggroRangeCells;
  }

  /**
   * Best target inside the unit's normal attack range. Used when deciding
   * whether to transition Walking -> Attacking.
   *
   * Troop priority: for `preferredTarget == Any` we return the first valid
   * troop in range (mirrors CR behavior); otherwise we fall back to towers.
   */
  findBestTargetInAttackRange(unit: UnitRuntime): ResolvedTarget | null {
    if (this.ctx.isUnitDeploying(unit)) return null;

    let best: ResolvedTarget | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;

    const attackRange = Math.max(0, unit.stats.attackRangeCells);
    const attackRangeSq = attackRange * attackRange;
    const isMelee = !unit.stats.isRanged;
    const searchRadius = isMelee ? attackRange + 1 : attackRange;

    const evaluate = (cell: GridCoord): number | null => {
      // Mortar-style blind spot (0 for everyone else).
      if (BuildingCombatRules.isInsideDeadZone(unit, cell)) return null;
      if (isMelee) {
        if (this.ctx.chebyshevDistanceUnitToCell(unit, cell) > attackRange + 1e-6) {
          return null;
        }
        return this.ctx.distanceSquaredUnitToCell(unit, cell);
      }
      const d = this.ctx.distanceSquaredUnitToCell(unit, cell);
      return d > attackRangeSq ? null : d;
    };

    const from = this.ctx.getUnitQueryPosition(unit);

    // 1) Troops first (priority over buildings for "Any" units).
    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, searchRadius, (enemy) => {
      if (enemy.hp <= 0 || this.ctx.isUnitDeploying(enemy)) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;

      // Multi-cell buildings are measured to their nearest footprint cell.
      const aimCell = aimCellOf(enemy, from);
      const d = evaluate(aimCell);
      if (d === null) return;

      if (d < bestDistSq) {
        bestDistSq = d;
        best = { cell: aimCell, unitId: enemy.id };
      }
    });

    if (best && unit.stats.preferredTarget === "Any") {
      return best;
    }

    // 2) Towers.
    for (const tower of this.ctx.towers.values()) {
      if (tower.team === unit.team || !tower.alive || tower.hp <= 0) continue;
      if (!this.ctx.canUnitHitCandidate(unit, { tower })) continue;
      if (!this.ctx.isWithinAttackRangeToTower(unit, tower)) continue;
      if (!this.ctx.hasTowerLineOfSightForUnit(unit, tower)) continue;
      if (BuildingCombatRules.isTowerInsideDeadZone(this.ctx, unit, tower)) continue;

      const towerCell = this.ctx.getTowerTargetCellForAttacker(
        this.ctx.getUnitQueryPosition(unit),
        tower,
      );
      const d = this.ctx.distanceSquaredToTowerFootprint(
        this.ctx.getUnitQueryPosition(unit),
        tower,
      );
      if (d < bestDistSq) {
        bestDistSq = d;
        best = { cell: towerCell, towerId: tower.id };
      }
    }

    return best;
  }

  /**
   * Best aggro target (something to walk toward). Uses the expanded reactive
   * troop aggro range so units engage nearby troops even with low configured
   * aggro radii.
   */
  findBestAggroTarget(unit: UnitRuntime): ResolvedTarget | null {
    if (this.ctx.isUnitDeploying(unit)) return null;

    let best: ResolvedTarget | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;

    const aggroRange = Math.max(0, unit.stats.aggroRangeCells);
    const aggroRangeSq = aggroRange * aggroRange;

    const ignoresTroops =
      unit.stats.preferredTarget === "BuildingOnly" ||
      unit.stats.preferredTarget === "TowerOnly";

    const troopAggroRange = ignoresTroops
      ? aggroRange
      : Math.max(aggroRange, this.reactiveTroopAggroRange);
    const troopAggroRangeSq = troopAggroRange * troopAggroRange;

    const from = this.ctx.getUnitQueryPosition(unit);
    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, troopAggroRange, (enemy) => {
      if (enemy.hp <= 0 || this.ctx.isUnitDeploying(enemy)) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;

      // Multi-cell buildings are measured to their nearest footprint cell.
      const aimCell = aimCellOf(enemy, from);
      const d = this.ctx.distanceSquaredUnitToCell(unit, aimCell);
      if (d > troopAggroRangeSq) return;
      if (d < bestDistSq) {
        bestDistSq = d;
        best = { cell: aimCell, unitId: enemy.id };
      }
    });

    if (best) return best;

    for (const tower of this.ctx.towers.values()) {
      if (tower.team === unit.team || !tower.alive || tower.hp <= 0) continue;
      if (!this.ctx.canUnitHitCandidate(unit, { tower })) continue;

      const d = this.ctx.distanceSquaredToTowerFootprint(
        this.ctx.getUnitQueryPosition(unit),
        tower,
      );
      if (d > aggroRangeSq) continue;
      if (!this.ctx.hasTowerLineOfSightForUnit(unit, tower)) continue;

      if (d < bestDistSq) {
        bestDistSq = d;
        const cell = this.ctx.getTowerTargetCellForAttacker(
          this.ctx.getUnitQueryPosition(unit),
          tower,
        );
        best = { cell, towerId: tower.id };
      }
    }

    return best;
  }

  /** Closest enemy troop (non-building) inside attack range. */
  findBestTroopInAttackRange(unit: UnitRuntime): ResolvedTarget | null {
    let best: ResolvedTarget | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;

    const attackRange = Math.max(0, unit.stats.attackRangeCells);
    const isMelee = !unit.stats.isRanged;
    const searchRadius = isMelee ? attackRange + 1 : attackRange;

    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, searchRadius, (enemy) => {
      if (enemy.hp <= 0 || this.ctx.isUnitDeploying(enemy)) return;
      if (enemy.stats.isBuilding) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;
      if (!this.ctx.isWithinAttackRange(unit, enemy.cell)) return;

      const d = this.ctx.distanceSquaredUnitToCell(unit, enemy.cell);
      if (d < bestDistSq) {
        bestDistSq = d;
        best = { cell: enemy.cell, unitId: enemy.id };
      }
    });

    return best;
  }

  /** Closest enemy troop (non-building) inside a custom radius. */
  findBestTroopInRadius(unit: UnitRuntime, radius: number): ResolvedTarget | null {
    let best: ResolvedTarget | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    const radiusSq = radius * radius;

    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, radius, (enemy) => {
      if (enemy.hp <= 0 || this.ctx.isUnitDeploying(enemy)) return;
      if (enemy.stats.isBuilding) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;

      const d = this.ctx.distanceSquaredUnitToCell(unit, enemy.cell);
      if (d > radiusSq) return;
      if (d < bestDistSq) {
        bestDistSq = d;
        best = { cell: enemy.cell, unitId: enemy.id };
      }
    });

    return best;
  }

  /** Alternative structure target in attack range (used by Building-pref units). */
  findAlternativeStructureInAttackRange(
    unit: UnitRuntime,
    excludeStructureKey: string,
  ): ResolvedTarget | null {
    const attackRange = Math.max(0, unit.stats.attackRangeCells);
    const searchRadius = !unit.stats.isRanged ? attackRange + 1 : attackRange;

    let bestBuilding: ResolvedTarget | null = null;
    let bestBuildingDistSq = Number.POSITIVE_INFINITY;

    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, searchRadius, (enemy) => {
      if (enemy.hp <= 0 || this.ctx.isUnitDeploying(enemy)) return;
      if (!enemy.stats.isBuilding) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;
      if (`unit:${enemy.id}` === excludeStructureKey) return;
      // Multi-cell buildings are measured to their nearest footprint cell.
      const aimCell = aimCellOf(enemy, this.ctx.getUnitQueryPosition(unit));
      if (!this.ctx.isWithinAttackRange(unit, aimCell)) return;
      if (!this.ctx.hasLineOfSightForUnit(unit, aimCell)) return;

      const d = this.ctx.distanceSquaredUnitToCell(unit, aimCell);
      if (d < bestBuildingDistSq) {
        bestBuildingDistSq = d;
        bestBuilding = { cell: aimCell, unitId: enemy.id };
      }
    });

    if (bestBuilding) return bestBuilding;

    let bestTower: ResolvedTarget | null = null;
    let bestTowerDistSq = Number.POSITIVE_INFINITY;

    for (const tower of this.ctx.towers.values()) {
      if (tower.team === unit.team || !tower.alive || tower.hp <= 0) continue;
      if (!this.ctx.canUnitHitCandidate(unit, { tower })) continue;
      if (`tower:${tower.id}` === excludeStructureKey) continue;
      if (!this.ctx.isWithinAttackRangeToTower(unit, tower)) continue;
      if (!this.ctx.hasTowerLineOfSightForUnit(unit, tower)) continue;

      const cell = this.ctx.getTowerTargetCellForAttacker(
        this.ctx.getUnitQueryPosition(unit),
        tower,
      );
      const d = this.ctx.distanceSquaredToTowerFootprint(
        this.ctx.getUnitQueryPosition(unit),
        tower,
      );
      if (d < bestTowerDistSq) {
        bestTowerDistSq = d;
        bestTower = { cell, towerId: tower.id };
      }
    }

    return bestTower;
  }

  /** Alternative structure target in aggro range (used by Building-pref units). */
  findAlternativeStructureInAggroRange(
    unit: UnitRuntime,
    excludeStructureKey: string,
  ): ResolvedTarget | null {
    const aggroRange = Math.max(0, unit.stats.aggroRangeCells);
    const aggroRangeSq = aggroRange * aggroRange;

    let bestBuilding: ResolvedTarget | null = null;
    let bestBuildingDistSq = Number.POSITIVE_INFINITY;

    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, aggroRange, (enemy) => {
      if (enemy.hp <= 0 || this.ctx.isUnitDeploying(enemy)) return;
      if (!enemy.stats.isBuilding) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;
      if (`unit:${enemy.id}` === excludeStructureKey) return;

      const aimCell = aimCellOf(enemy, this.ctx.getUnitQueryPosition(unit));
      const d = this.ctx.distanceSquaredUnitToCell(unit, aimCell);
      if (d > aggroRangeSq) return;
      if (d < bestBuildingDistSq) {
        bestBuildingDistSq = d;
        bestBuilding = { cell: aimCell, unitId: enemy.id };
      }
    });

    if (bestBuilding) return bestBuilding;

    let bestTower: ResolvedTarget | null = null;
    let bestTowerDistSq = Number.POSITIVE_INFINITY;

    for (const tower of this.ctx.towers.values()) {
      if (tower.team === unit.team || !tower.alive || tower.hp <= 0) continue;
      if (!this.ctx.canUnitHitCandidate(unit, { tower })) continue;
      if (`tower:${tower.id}` === excludeStructureKey) continue;

      const d = this.ctx.distanceSquaredToTowerFootprint(
        this.ctx.getUnitQueryPosition(unit),
        tower,
      );
      if (d > aggroRangeSq) continue;
      if (!this.ctx.hasTowerLineOfSightForUnit(unit, tower)) continue;

      if (d < bestTowerDistSq) {
        bestTowerDistSq = d;
        const cell = this.ctx.getTowerTargetCellForAttacker(
          this.ctx.getUnitQueryPosition(unit),
          tower,
        );
        bestTower = { cell, towerId: tower.id };
      }
    }

    return bestTower;
  }
}
