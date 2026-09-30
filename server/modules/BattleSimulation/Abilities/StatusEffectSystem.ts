// src/modules/BattleSimulation/Abilities/StatusEffectSystem.ts

import { UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityDeps, abilityStateOf } from "./AbilitySystem.js";

/**
 * @summary Minimal timed status effects the abilities need and the template
 * simulation did not have: BURN (damage over time, Fire Spirit) and HEAL
 * (heal over time, Heal Spirit). FREEZE is not here on purpose - it reuses the
 * simulation stun (`deps.applyStun`), which already blocks movement + attacks.
 *
 * OWNS: `abilityState.burnRemaining / burnDps / healRemaining / healHps`.
 * Stacking: the strongest application wins (max-merge of rate and duration),
 * so overlapping sources never multiply.
 *
 * Burn damage goes through DamageResolver (deploy/i-frame/death handling for
 * free) and is AGGREGATED: it accrues every tick but lands as one "dot" hit
 * every {@link BURN_APPLY_INTERVAL_TICKS} ticks (and when the burn ends), so a
 * burning unit does not flood the combat_hit stream. Heal clamps to maxHp.
 * Both advance by the fixed step `deltaSeconds` (clamped to the remaining
 * duration) - deterministic with the fixed tick.
 *
 * Phase slot: `afterStatusEffects` (next to the sim's stun decay).
 */
/** Burn damage is applied in one hit every N ticks (0.25 s at 20 TPS). */
const BURN_APPLY_INTERVAL_TICKS = 5;

export class StatusEffectSystem {
  /** Burn damage accrued but not applied yet (flushed every N ticks). */
  private readonly burnPending = new WeakMap<UnitRuntime, number>();

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
  ) {}

  /** Applies (or refreshes) a burn: `dps` damage per second for `durationSeconds`. */
  applyBurn(unit: UnitRuntime, dps: number, durationSeconds: number): void {
    if (!(dps > 0) || !(durationSeconds > 0) || unit.hp <= 0) return;
    const state = abilityStateOf(unit);
    state.burnRemaining = Math.max(state.burnRemaining ?? 0, durationSeconds);
    state.burnDps = Math.max(state.burnDps ?? 0, dps);
  }

  /** Applies (or refreshes) a heal-over-time: `hps` HP per second for `durationSeconds`. */
  applyHeal(unit: UnitRuntime, hps: number, durationSeconds: number): void {
    if (!(hps > 0) || !(durationSeconds > 0) || unit.hp <= 0) return;
    const state = abilityStateOf(unit);
    state.healRemaining = Math.max(state.healRemaining ?? 0, durationSeconds);
    state.healHps = Math.max(state.healHps ?? 0, hps);
  }

  update(deltaSeconds: number): void {
    if (deltaSeconds <= 0) return;

    for (const unit of this.ctx.units.values()) {
      const state = unit.abilityState;
      if (!state) continue;
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;

      const burnLeft = state.burnRemaining ?? 0;
      if (burnLeft > 0) {
        const step = Math.min(deltaSeconds, burnLeft);
        const pending = (this.burnPending.get(unit) ?? 0) + (state.burnDps ?? 0) * step;
        state.burnRemaining = Math.max(0, burnLeft - deltaSeconds);
        const ended = state.burnRemaining <= 0;
        if (ended || this.ctx.currentTick % BURN_APPLY_INTERVAL_TICKS === 0) {
          this.burnPending.set(unit, 0);
          this.deps.damage.applyToUnit(unit, pending, { kind: "dot" });
        } else {
          this.burnPending.set(unit, pending);
        }
        if (ended) state.burnDps = 0;
      }

      const healLeft = state.healRemaining ?? 0;
      if (healLeft > 0 && unit.hp > 0) {
        const step = Math.min(deltaSeconds, healLeft);
        unit.hp = Math.min(unit.stats.maxHp, unit.hp + (state.healHps ?? 0) * step);
        state.healRemaining = Math.max(0, healLeft - deltaSeconds);
        if (state.healRemaining <= 0) state.healHps = 0;
      }
    }
  }
}
