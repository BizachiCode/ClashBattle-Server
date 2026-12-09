// src/modules/BattleSimulation/Combat/DamageResolver.ts

import {
  BattleTeam,
  TowerRuntime,
  UnitRuntime,
  UnitState,
} from "../Session/BattleTypes.js";
import { ResolvedTarget } from "./CombatTypes.js";
import type { BattleSimulationContext } from "./BattleSimulationContext.js";
import {
  buildTowerCombatHit,
  buildUnitCombatHit,
  DamageSource,
  recordUnitHit,
} from "./CombatFeedback.js";
import { crownTowerDamageScale } from "./CrownTowerDamage.js";

/**
 * @summary Centralizes mutations of HP for units and towers and the
 * derived side-effects (state transitions, occupancy invalidation, events).
 *
 * No targeting or AI logic lives here - callers ask "apply N damage to X"
 * and the resolver decides if that triggers death/destruction.
 */
export class DamageResolver {
  constructor(private readonly ctx: BattleSimulationContext) {}

  /**
   * Applies damage to a unit. Returns true if the unit died this call.
   * Deploying units are immune (Clash Royale parity).
   *
   * @param source Who/what dealt the hit (optional). Feeds the realtime
   *   "combat_hit" event and the kill context of "unit_died".
   */
  applyToUnit(unit: UnitRuntime, damage: number, source?: DamageSource): boolean {
    if (damage <= 0 || unit.hp <= 0) return false;
    if (this.ctx.isUnitDeploying(unit)) return false;
    // Ability i-frames (dash/spirit leap, spawn protection): immune to damage.
    if ((unit.invulnerableRemaining ?? 0) > 0) return false;

    const hpBefore = unit.hp;
    unit.hp = Math.max(0, unit.hp - damage);

    // Realtime feedback (Combat/CombatFeedback.ts): post-hit hp + sim tick for
    // the client's render clock, and the kill credit for unit_died.
    const overkill = unit.hp <= 0 ? Math.max(0, damage - hpBefore) : 0;
    recordUnitHit(unit, source, overkill, this.ctx.currentTick);
    this.ctx.emitEvent(
      "combat_hit",
      buildUnitCombatHit(unit, damage, source, overkill, this.ctx.currentTick),
    );

    if (unit.hp <= 0) {
      unit.state = UnitState.Dead;
      this.ctx.markOccupancyDirty();
      return true;
    }
    return false;
  }

  /**
   * Applies damage to a tower. Emits "tower_destroyed" when HP reaches 0.
   * Returns true if the tower was just destroyed by this call. The dealer's
   * crown tower damage share scales the hit first (Combat/CrownTowerDamage).
   */
  applyToTower(tower: TowerRuntime, damage: number, source?: DamageSource): boolean {
    damage *= crownTowerDamageScale(source);
    if (damage <= 0 || !tower.alive || tower.hp <= 0) return false;

    const prevHp = tower.hp;
    tower.hp = Math.max(0, tower.hp - damage);
    this.ctx.emitEvent(
      "combat_hit",
      buildTowerCombatHit(tower, damage, source, this.ctx.currentTick),
    );
    // King activation: a king wakes the instant it takes damage from any source.
    this.ctx.onTowerDamaged?.(tower, prevHp);

    if (prevHp > 0 && tower.hp <= 0) {
      tower.alive = false;
      this.ctx.emitEvent("tower_destroyed", {
        towerId: tower.id,
        team: tower.team,
        isKing: tower.config.isKing,
        cell: { ...tower.config.cell },
      });
      this.ctx.onTowerDestroyed(tower);
      return true;
    }
    return false;
  }

  /**
   * Applies damage to a generic ResolvedTarget. Routes by unit/tower id and
   * skips friendly-fire by checking the attacker team.
   */
  applyToTarget(
    target: ResolvedTarget,
    damage: number,
    attackerTeam: BattleTeam,
    source?: DamageSource,
  ): void {
    if (damage <= 0) return;

    if (target.unitId !== undefined) {
      const enemy = this.ctx.getUnit(target.unitId);
      if (enemy && enemy.team !== attackerTeam) {
        this.applyToUnit(enemy, damage, source);
      }
      return;
    }

    if (target.towerId !== undefined) {
      const tower = this.ctx.getTower(target.towerId);
      if (tower && tower.team !== attackerTeam) {
        this.applyToTower(tower, damage, source);
      }
    }
  }
}
