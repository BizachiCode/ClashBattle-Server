// src/modules/BattleSimulation/Combat/TowerCombatSystem.ts

import { TowerRuntime, UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "./BattleSimulationContext.js";
import { DamageResolver } from "./DamageResolver.js";
import { distanceSquaredToTower } from "../Buildings/BuildingFootprint.js";
import { TowerTargetLock } from "./TowerTargetLock.js";
import { KingTowerRules } from "../Towers/KingTowerRules.js";

/**
 * @summary Drives the tower attack tick: cooldown decrement, target
 * acquisition (nearest enemy in range) and damage application.
 *
 * Towers have a simpler model than units (no windup machine at this stage,
 * they fire at the moment the cooldown expires) but they still go through
 * {@link DamageResolver} so their damage path is centralized.
 */
export class TowerCombatSystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly damage: DamageResolver,
  ) {}

  update(deltaSeconds: number): void {
    const currentTick = this.ctx.currentTick;
    const nowSeconds = this.ctx.elapsedSeconds;

    for (const tower of this.ctx.towers.values()) {
      if (!tower.alive || tower.hp <= 0) {
        tower.alive = false;
        continue;
      }

      // A dormant king tower neither targets nor fires (Towers/KingTowerRules).
      if (!KingTowerRules.isActive(tower)) continue;

      tower.attackCooldownRemaining -= deltaSeconds;
      if (tower.attackCooldownRemaining > 0) continue;

      // Keep the locked unit (Clash Royale tower lock), else the nearest.
      const target =
        TowerTargetLock.keep(this.ctx, tower) ?? this.findNearestEnemyUnitForTower(tower);
      TowerTargetLock.lock(tower, target);
      if (!target) continue;

      tower.attackCooldownRemaining = Math.max(0.01, tower.config.attackCooldownSeconds);
      tower.lastAttackTick = currentTick;
      tower.lastAttackAtSeconds = nowSeconds;
      tower.lastTargetCell = { x: target.cell.x, y: target.cell.y };

      this.ctx.emitEvent("tower_attack_start", {
        towerId: tower.id,
        team: tower.team,
        targetUnitId: target.id,
        startTick: currentTick,
      });

      // Kill credit + combat_hit: the client resolves the arrow's victim from
      // the attackerTowerId of this hit (homing arrow + deferred HP drop).
      this.damage.applyToUnit(target, tower.config.damagePerShot, {
        towerId: tower.id,
        kind: "tower",
      });

      this.ctx.emitEvent("tower_attack_hit", {
        towerId: tower.id,
        targetUnitId: target.id,
        hitTick: currentTick,
        damage: tower.config.damagePerShot,
      });
    }
  }

  private findNearestEnemyUnitForTower(tower: TowerRuntime): UnitRuntime | null {
    let best: UnitRuntime | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    const rangeSq = tower.config.rangeCells * tower.config.rangeCells;
    const searchRadius = Math.max(0, tower.config.rangeCells + 2);

    this.ctx.forEachEnemyUnitInRadius(tower.team, tower.config.cell, searchRadius, (unit) => {
      if (unit.hp <= 0 || this.ctx.isUnitDeploying(unit)) return;
      // Ability untargetability (dash leap, spirit leap, hidden building): towers ignore the unit.
      if ((unit.untargetableRemaining ?? 0) > 0) return;

      // Multi-cell buildings are measured to their nearest footprint cell.
      const distSq = distanceSquaredToTower(this.ctx, unit, tower);
      if (distSq > rangeSq) return;

      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = unit;
      }
    });

    return best;
  }
}
