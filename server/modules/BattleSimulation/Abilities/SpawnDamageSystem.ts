// src/modules/BattleSimulation/Abilities/SpawnDamageSystem.ts

import { UnitState } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityAreaQuery } from "./AbilityAreaQuery.js";
import { AbilityDeps, AbilitySystem, abilityStateOf } from "./AbilitySystem.js";

/**
 * @summary Spawn damage - the Electro Wizard's deploy "zap".
 *
 * The first tick a unit with `abilities.spawnDamage` is active (its deploy
 * delay just ended, or it spawned without one) it deals ONE AoE burst around
 * its cell: `damagePerHit × damageMultiplier` to enemy units (auto-scales with
 * card level like a same-level Zap) plus an optional stun, and
 * `towerDamagePercent` of the burst to enemy crown towers (no stun).
 * Fires exactly once per unit (`abilityState.spawnDamageDone`).
 *
 * Anti-permastun: a unit that is already stunned takes the damage but its
 * stun is not refreshed, so overlapping zaps can never lock it forever.
 *
 * Phase slot: `afterLifecycle` (right after the sim's deploy transition).
 * Emits `unit_spawn_zap` for the client burst VFX.
 */
export class SpawnDamageSystem implements AbilitySystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
    private readonly area: AbilityAreaQuery,
  ) {}

  update(currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const cfg = unit.stats.abilities?.spawnDamage;
      if (!cfg) continue;
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(unit)) continue;

      const state = abilityStateOf(unit);
      if (state.spawnDamageDone) continue;
      state.spawnDamageDone = true;

      const radiusCells = Math.max(0, cfg.radiusCells);
      const burst = Math.floor(
        Math.max(0, unit.stats.damagePerHit) * Math.max(0, cfg.damageMultiplier),
      );
      const stunSeconds = Math.max(0, cfg.stunSeconds);
      const center = { x: unit.cell.x, y: unit.cell.y };

      this.ctx.emitEvent("unit_spawn_zap", {
        unitRuntimeId: unit.id,
        unitId: unit.unitId,
        team: unit.team,
        cellX: center.x,
        cellY: center.y,
        radiusCells,
        damage: burst,
        tick: currentTick,
      });

      if (radiusCells <= 0) continue;

      this.area.forEachEnemyUnitInBlast(unit.team, center, radiusCells, (enemy) => {
        if (burst > 0) this.deps.damage.applyToUnit(enemy, burst, { attacker: unit, kind: "splash" });
        if (stunSeconds > 0 && enemy.hp > 0 && (enemy.stunRemaining ?? 0) <= 0) {
          this.deps.applyStun(enemy, stunSeconds);
        }
      });

      const percent = Math.max(0, Math.min(100, cfg.towerDamagePercent));
      const towerBurst = Math.floor((burst * percent) / 100);
      if (towerBurst > 0) {
        this.area.forEachEnemyTowerInBlast(unit.team, center, radiusCells, (tower) => {
          this.deps.damage.applyToTower(tower, towerBurst, { attacker: unit, kind: "splash" });
        });
      }
    }
  }
}
