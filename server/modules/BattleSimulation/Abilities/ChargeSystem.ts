// src/modules/BattleSimulation/Abilities/ChargeSystem.ts

import { UnitRuntime } from "../Session/BattleTypes.js";

/**
 * @summary Prince-style CHARGE ramp. A STATELESS helper over UnitRuntime (no
 * ctx, no constructor deps), so both the movement loop and the ability
 * registry can hold their own instance.
 *
 * Rule: after walking `charge.afterCells` without interruption the unit
 * speeds up (`speedMultiplier`) and arms a bonus hit. The next MELEE hit
 * deals `damagePerHit × damageMultiplier`; any landed hit, a stun or a
 * knockback resets the ramp.
 *
 * OWNS: `abilityState.chargeWalkedCells / isCharging / chargeBonusReady`.
 * Seams:
 *  - {@link getSpeedMultiplier} + {@link accumulate}: UnitMovementSimulator,
 *    mid-advance (before/after the unit walks this tick).
 *  - {@link consumeHitDamage}: AttackPhaseController via the context hook
 *    `resolveAttackHitDamage` at the hit instant.
 *  - {@link reset}: stun / knockback (AbilityRegistry.onCrowdControl) and
 *    the per-tick stun check.
 * Replicated as `UnitViewState.chargePhase` (1 while charging).
 */
export class ChargeSystem {
  /**
   * Arms the ramp once enough cells were walked and returns this tick's
   * move-speed multiplier (1 when not charging / no charge config).
   */
  getSpeedMultiplier(unit: UnitRuntime): number {
    const charge = unit.stats.abilities?.charge;
    if (!charge) return 1;

    const state = unit.abilityState ?? (unit.abilityState = {});
    const walked = state.chargeWalkedCells ?? 0;
    if (walked >= Math.max(0, charge.afterCells)) {
      state.isCharging = true;
      state.chargeBonusReady = true;
      return Math.max(1, charge.speedMultiplier);
    }
    return 1;
  }

  /** Credits the cells actually walked this tick toward the ramp. */
  accumulate(unit: UnitRuntime, advancedCells: number): void {
    if (!unit.stats.abilities?.charge || !(advancedCells > 0)) return;
    const state = unit.abilityState ?? (unit.abilityState = {});
    state.chargeWalkedCells = (state.chargeWalkedCells ?? 0) + advancedCells;
  }

  /**
   * Called at a hit instant. Returns the damage the hit should deal (the
   * charge bonus when armed, else damagePerHit) and resets the ramp - any hit
   * consumes the charge. `onBonus` fires only when the bonus was applied.
   */
  consumeHitDamage(unit: UnitRuntime, onBonus?: (damage: number) => void): number {
    const base = unit.stats.damagePerHit;
    const charge = unit.stats.abilities?.charge;
    if (!charge) return base;

    const armed = unit.abilityState?.chargeBonusReady === true;
    this.reset(unit);
    if (!armed || unit.stats.isRanged) return base;

    const damage = Math.max(0, base) * Math.max(1, charge.damageMultiplier);
    onBonus?.(damage);
    return damage;
  }

  /** Clears the ramp (stun / knockback / hit). */
  reset(unit: UnitRuntime): void {
    const state = unit.abilityState;
    if (!state) return;
    state.chargeWalkedCells = 0;
    state.isCharging = false;
    state.chargeBonusReady = false;
  }
}
