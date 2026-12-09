// src/modules/BattleSimulation/Abilities/StealthSystem.ts

import { AttackPhase, UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilitySystem, abilityStateOf, secondsToTicks } from "./AbilitySystem.js";

/**
 * @summary STEALTH: a unit with `abilities.stealth` is hidden from enemy
 * troops, buildings and crown towers while it has not attacked for
 * `revealSeconds`. Every tick of an attack swing (windup, hit, recover)
 * reveals it, and it hides again `revealSeconds` after the swing ends. It
 * comes out of the deploy already hidden.
 *
 * Hidden = untargetable only: spells, splash, ability blasts and projectiles
 * already in the air still hit it (no i-frames). The guard is the shared
 * `untargetableRemaining` field, so every targeting site that already honors
 * dash leaps and hidden buildings (canUnitHitCandidate, target retention,
 * crown tower lock, hidden-building wake-up) drops a hidden unit with no new
 * check. Two ticks' worth are asserted every tick (deploy included, and at
 * spawn) so the Phase 5c decay never opens a one-tick gap; the guard is
 * cleared the moment the unit is revealed (unless a dash / spirit leap owns
 * the unit and its own guard).
 *
 * OWNS `abilityState.stealthRevealUntilTick / stealthHidden`.
 * Phase slot: `afterCombat` (this tick's swings already started), so a reveal
 * shows on the snapshot of the tick the swing began and enemy targeting sees
 * it from the next tick on. Replicated as `UnitViewState.stealthPhase`.
 * Determinism: integer ticks, Map insertion order.
 */
export class StealthSystem implements AbilitySystem {
  constructor(private readonly ctx: BattleSimulationContext) {}

  update(currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const cfg = unit.stats.abilities?.stealth;
      if (!cfg) continue;

      const state = abilityStateOf(unit);
      if (unit.hp <= 0 || unit.state === UnitState.Dead) {
        state.stealthHidden = false;
        continue;
      }

      // Deploying: already hidden (the client materializes it straight into
      // the faded look) with the guard up, so the first active tick cannot be
      // targeted before this phase slot runs again.
      if (this.ctx.isUnitDeploying(unit)) {
        state.stealthRevealUntilTick = currentTick;
        state.stealthHidden = true;
        this.assertGuard(unit);
        continue;
      }

      if (unit.attackPhase !== AttackPhase.Idle) {
        state.stealthRevealUntilTick =
          currentTick + secondsToTicks(cfg.revealSeconds, this.ctx.tickRate, 0);
      }

      const hidden = currentTick >= (state.stealthRevealUntilTick ?? 0);
      if (hidden) {
        this.assertGuard(unit);
      } else if (state.stealthHidden === true && unit.abilityMotionLock !== true) {
        // Revealed: targetable from the next targeting pass on.
        unit.untargetableRemaining = 0;
      }
      state.stealthHidden = hidden;
    }
  }

  /**
   * Spawn hook (AbilityRegistry.onUnitSpawned): a stealth body starts hidden
   * with its guard up, also when it has no deploy delay (death spawn, summon).
   */
  onSpawned(unit: UnitRuntime): void {
    if (!unit.stats.abilities?.stealth) return;
    const state = abilityStateOf(unit);
    state.stealthRevealUntilTick = this.ctx.currentTick;
    state.stealthHidden = true;
    this.assertGuard(unit);
  }

  /** True while the unit is hidden by its stealth. */
  static isHidden(unit: UnitRuntime): boolean {
    return unit.abilityState?.stealthHidden === true;
  }

  private assertGuard(unit: UnitRuntime): void {
    const seconds = 2 / this.ctx.tickRate;
    unit.untargetableRemaining = Math.max(unit.untargetableRemaining ?? 0, seconds);
  }
}
