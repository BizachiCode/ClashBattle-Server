// src/modules/BattleSimulation/Buildings/InfernoRampSystem.ts

import { UnitBuildingState, UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";

/**
 * @summary Inferno Tower RAMP driver.
 *
 * The card's identity: the beam is weak when it latches on and grows into a
 * tank-melting laser the longer it stays on the SAME victim, and drops back to
 * zero the moment that link breaks. Everything else (building, Beam attack
 * style = hitscan, air+ground, single target) is plain config; only the ramp
 * needs a driver. Config: `buildingRules.inferno` (stages weakest first).
 *
 * OWNS `buildingState.infernoTargetKey / infernoChargeTicks / infernoStage /
 * infernoOffTargetTicks`. The stage is replicated (UnitViewState.infernoStage)
 * so the client beam can escalate with the damage.
 *
 * RESETS (Clash Royale parity):
 *  - target changed, died or left the beam -> reset;
 *  - stun / freeze on the building (Zap, E-Wiz, Ice Spirit) -> reset, applied
 *    at the instant the stun lands ({@link reset} from BattleSimulation.applyStun);
 *  - no target for longer than `resetGraceSeconds` (0 = instant) -> reset.
 *
 * PHASE: right BEFORE combat resolution, so a swing landing this tick uses
 * the stage the beam has EARNED up to this tick. The multiplier reaches the
 * hit through BattleSimulation.resolveAttackHitDamage (Beam is hitscan).
 *
 * Determinism: integer ticks only (thresholds converted with Math.round per
 * evaluation, no float accumulation), Map insertion order.
 */
export class InfernoRampSystem {
  constructor(private readonly ctx: BattleSimulationContext) {}

  update(_currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const cfg = unit.stats.buildingRules?.inferno;
      if (!cfg) continue;

      const state = stateOf(unit);
      if (unit.hp <= 0 || unit.state === UnitState.Dead) {
        this.reset(unit);
        continue;
      }

      // Stun / freeze wipes the charge (also done at the stun instant).
      if (cfg.resetOnStun && (unit.stunRemaining ?? 0) > 0) {
        this.reset(unit);
        continue;
      }

      const key = this.resolveBeamTargetKey(unit);
      if (key === null) {
        // Beam off: burn the grace window before dropping the charge.
        const graceTicks = Math.max(0, Math.round(cfg.resetGraceSeconds * this.ctx.tickRate));
        const offTicks = (state.infernoOffTargetTicks ?? 0) + 1;
        state.infernoOffTargetTicks = offTicks;
        if (offTicks > graceTicks) this.reset(unit);
        continue;
      }

      state.infernoOffTargetTicks = 0;
      if (state.infernoTargetKey !== key) {
        // New victim: the ramp always starts from scratch.
        state.infernoTargetKey = key;
        state.infernoChargeTicks = 0;
      }

      state.infernoChargeTicks = (state.infernoChargeTicks ?? 0) + 1;
      state.infernoStage = this.resolveStage(unit);
    }
  }

  /** Damage multiplier the beam has earned right now (1 for units without a ramp). */
  getDamageMultiplier(unit: UnitRuntime): number {
    const cfg = unit.stats.buildingRules?.inferno;
    if (!cfg || cfg.stages.length === 0) return 1;
    const index = Math.min(unit.buildingState?.infernoStage ?? 0, cfg.stages.length - 1);
    return Math.max(0, cfg.stages[index]?.damageMultiplier ?? 1);
  }

  /** Drops the charge back to stage 0 (public: the stun path calls it at once). */
  reset(unit: UnitRuntime): void {
    const state = unit.buildingState;
    if (!state) return;
    state.infernoTargetKey = null;
    state.infernoChargeTicks = 0;
    state.infernoStage = 0;
    state.infernoOffTargetTicks = 0;
  }

  /**
   * Who the beam is on this tick, or null when it is not beaming anyone.
   * Prefers the target LOCKED by an in-flight swing (that is who takes the
   * damage) and falls back to the current target between swings, so the ramp
   * keeps running through the attack cooldown.
   */
  private resolveBeamTargetKey(unit: UnitRuntime): string | null {
    if (unit.state === UnitState.Deploying) return null;

    const lockedUnit = unit.attackLockedTargetUnitId;
    if (lockedUnit !== null && lockedUnit !== undefined) {
      return this.isUnitBeamable(lockedUnit) ? `u:${lockedUnit}` : null;
    }
    const lockedTower = unit.attackLockedTargetTowerId;
    if (lockedTower !== null && lockedTower !== undefined) return `t:${lockedTower}`;

    if (unit.targetUnitId !== null && unit.targetUnitId !== undefined) {
      return this.isUnitBeamable(unit.targetUnitId) ? `u:${unit.targetUnitId}` : null;
    }
    if (unit.targetTowerId !== null && unit.targetTowerId !== undefined) {
      return `t:${unit.targetTowerId}`;
    }
    return null;
  }

  /** A corpse does not hold the beam: its death is what breaks the link. */
  private isUnitBeamable(unitId: number): boolean {
    const target = this.ctx.getUnit(unitId);
    return !!target && target.hp > 0 && target.state !== UnitState.Dead;
  }

  /** Highest stage whose threshold the current charge reached (stage 0 = entry). */
  private resolveStage(unit: UnitRuntime): number {
    const cfg = unit.stats.buildingRules?.inferno;
    if (!cfg || cfg.stages.length === 0) return 0;

    const charge = unit.buildingState?.infernoChargeTicks ?? 0;
    let stage = 0;
    for (let i = 1; i < cfg.stages.length; i++) {
      const threshold = Math.max(0, Math.round(cfg.stages[i].afterSeconds * this.ctx.tickRate));
      if (charge >= threshold) stage = i;
      else break;
    }
    return stage;
  }
}

function stateOf(unit: UnitRuntime): UnitBuildingState {
  if (!unit.buildingState) unit.buildingState = {};
  return unit.buildingState;
}
