// src/modules/BattleSimulation/Buildings/HiddenBuildingSystem.ts

import {
  HiddenBuildingPhase,
  UnitBuildingState,
  UnitRuntime,
  UnitState,
} from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import type { AttackPhaseController } from "../Combat/AttackPhaseController.js";

/**
 * @summary Tesla-style POP-UP defense.
 *
 * A hidden building stays underground until an enemy it could actually shoot
 * walks inside `revealRangeCells` (0 = its attack range). While underground
 * it is UNTARGETABLE and IMMUNE to every damage / status source (spells
 * included), which is what makes it a real Tesla instead of a building with a
 * hide animation. Config: `buildingRules.hidden`.
 *
 * Phase machine (replicated as UnitViewState.hiddenPhase):
 *   Hidden --enemy in range--> Rising --popupSeconds--> Surfaced
 *   Surfaced --no enemy for hideDelaySeconds--> Sinking --sinkSeconds--> Hidden
 *   Sinking --enemy back / stunned--> Surfaced (the sink is interruptible)
 * Rising / Sinking bodies are targetable and damageable (Clash Royale parity);
 * the body can only swing while Surfaced.
 *
 * GUARDS: instead of a new flag threaded through every targeting and damage
 * site, the hidden body re-asserts the ability i-frame fields every tick - 
 * `untargetableRemaining` (unit targeting via canUnitHitCandidate, crown
 * towers) and `invulnerableRemaining` (DamageResolver: attacks, projectiles,
 * splash, spells, death bombs; stun / knockback refused by
 * AbilityRegistry.onCrowdControl; ability blasts skip it). Two ticks' worth
 * are asserted so the Phase 5c decay can never open a one-tick gap; they are
 * cleared the moment the body leaves the Hidden phase. Lifetime decay writes
 * hp directly, so an underground Tesla still expires.
 *
 * OWNS `buildingState.hiddenPhase / hiddenPhaseEndTick / hiddenIdleTicks`.
 * Phase slot: right after combat (targeting and combat of this tick already
 * ran), so enemy targeting observes a transition on the NEXT tick.
 * Determinism: integer ticks, Map insertion order, spatial index row order.
 */
export class HiddenBuildingSystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly attacks: AttackPhaseController,
  ) {}

  update(currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const cfg = unit.stats.buildingRules?.hidden;
      if (!cfg) continue;

      const state = stateOf(unit);
      if (unit.hp <= 0 || unit.state === UnitState.Dead) {
        // A corpse never keeps re-asserting the guard.
        state.hiddenPhase = HiddenBuildingPhase.Surfaced;
        state.hiddenPhaseEndTick = 0;
        state.hiddenIdleTicks = 0;
        continue;
      }

      // Deploying: pinned underground, so the body comes out of the deploy
      // fill ALREADY hidden (the deploy state blocks targeting on its own).
      if (this.ctx.isUnitDeploying(unit)) {
        state.hiddenPhase = HiddenBuildingPhase.Hidden;
        state.hiddenPhaseEndTick = 0;
        state.hiddenIdleTicks = 0;
        this.assertHiddenGuard(unit);
        continue;
      }

      const previous = state.hiddenPhase ?? HiddenBuildingPhase.Hidden;
      let phase = previous;
      const stunned = (unit.stunRemaining ?? 0) > 0;
      const revealRange = cfg.revealRangeCells > 0 ? cfg.revealRangeCells : unit.stats.attackRangeCells;
      const enemyNear = this.hasEnemyInRevealRange(unit, revealRange);

      switch (phase) {
        case HiddenBuildingPhase.Hidden:
          // (A hidden body refuses stuns, so `stunned` is defensive only.)
          if (enemyNear && !stunned) {
            phase = HiddenBuildingPhase.Rising;
            state.hiddenPhaseEndTick = currentTick + this.ticksFor(cfg.popupSeconds);
          }
          break;

        case HiddenBuildingPhase.Rising:
          if (currentTick >= (state.hiddenPhaseEndTick ?? currentTick)) {
            phase = HiddenBuildingPhase.Surfaced;
            state.hiddenIdleTicks = 0;
          }
          break;

        case HiddenBuildingPhase.Surfaced:
          if (enemyNear) {
            state.hiddenIdleTicks = 0;
          } else {
            const idle = (state.hiddenIdleTicks ?? 0) + 1;
            state.hiddenIdleTicks = idle;
            if (!stunned && idle >= this.ticksFor(cfg.hideDelaySeconds)) {
              phase = HiddenBuildingPhase.Sinking;
              state.hiddenPhaseEndTick = currentTick + this.ticksFor(cfg.sinkSeconds);
            }
          }
          break;

        case HiddenBuildingPhase.Sinking:
          // Interruptible: a returning enemy (or a stun, which the exposed
          // body CAN take) puts it back up.
          if (enemyNear || stunned) {
            phase = HiddenBuildingPhase.Surfaced;
            state.hiddenIdleTicks = 0;
          } else if (currentTick >= (state.hiddenPhaseEndTick ?? currentTick)) {
            phase = HiddenBuildingPhase.Hidden;
          }
          break;

        default:
          phase = HiddenBuildingPhase.Hidden;
          break;
      }

      if (phase === HiddenBuildingPhase.Hidden) {
        this.assertHiddenGuard(unit);
        if (previous !== HiddenBuildingPhase.Hidden) this.onWentUnderground(unit);
      } else if (previous === HiddenBuildingPhase.Hidden) {
        // Leaving the ground: targetable and damageable from this tick on.
        unit.untargetableRemaining = 0;
        unit.invulnerableRemaining = 0;
      }

      // No swing unless Surfaced: hold the attack cooldown (re-asserted each
      // tick so the cooldown decay cannot free it early).
      if (phase !== HiddenBuildingPhase.Surfaced) {
        const holdSeconds =
          phase === HiddenBuildingPhase.Hidden
            ? 2 / this.ctx.tickRate
            : Math.max(1, (state.hiddenPhaseEndTick ?? currentTick) - currentTick) / this.ctx.tickRate;
        unit.attackCooldownRemaining = Math.max(unit.attackCooldownRemaining, holdSeconds);
      }

      state.hiddenPhase = phase;
    }
  }

  /** Spawn hook: the body starts Hidden with its guard up (see BuildingSystems.onUnitSpawned). */
  onSpawned(unit: UnitRuntime): void {
    if (!unit.stats.buildingRules?.hidden) return;
    const state = stateOf(unit);
    state.hiddenPhase = HiddenBuildingPhase.Hidden;
    state.hiddenPhaseEndTick = 0;
    state.hiddenIdleTicks = 0;
    this.assertHiddenGuard(unit);
  }

  /** Replicated phase of `unit` (0 for every non-hidden body). */
  static phaseOf(unit: UnitRuntime): number {
    if (!unit.stats.buildingRules?.hidden) return HiddenBuildingPhase.Surfaced;
    return unit.buildingState?.hiddenPhase ?? HiddenBuildingPhase.Hidden;
  }

  private assertHiddenGuard(unit: UnitRuntime): void {
    const seconds = 2 / this.ctx.tickRate;
    unit.untargetableRemaining = Math.max(unit.untargetableRemaining ?? 0, seconds);
    unit.invulnerableRemaining = Math.max(unit.invulnerableRemaining ?? 0, seconds);
  }

  /**
   * The body just went underground: its own swing is dropped (no hit from
   * below ground) and every enemy that had COMMITTED to it as a structure
   * target is released, so it walks on instead of guarding an empty cell.
   */
  private onWentUnderground(unit: UnitRuntime): void {
    this.attacks.cancelOngoingSwing(unit, "target_lost");
    const key = `unit:${unit.id}`;
    for (const enemy of this.ctx.units.values()) {
      if (enemy.team === unit.team) continue;
      if (enemy.committedStructureTargetKey === key) enemy.committedStructureTargetKey = null;
    }
  }

  /** Seconds -> whole ticks, rounded, never negative. */
  private ticksFor(seconds: number): number {
    return Math.max(0, Math.round(Math.max(0, seconds) * this.ctx.tickRate));
  }

  /**
   * True when a LIVE enemy the building could actually shoot stands inside the
   * reveal radius (measured from the building center to the enemy position).
   * Crown towers never wake it (they never move, it would never hide), and
   * the targeting gate keeps a GroundOnly pop-up asleep under a flyer.
   */
  private hasEnemyInRevealRange(unit: UnitRuntime, rangeCells: number): boolean {
    const range = Math.max(0, rangeCells);
    if (range <= 0) return false;

    const center = this.ctx.getUnitQueryPosition(unit);
    const rangeSq = range * range;
    let found = false;
    this.ctx.forEachEnemyUnitInRadius(unit.team, unit.cell, range + 1, (enemy) => {
      if (found) return;
      if (enemy.hp <= 0 || enemy.state === UnitState.Dead) return;
      if (this.ctx.isUnitDeploying(enemy)) return;
      if (!this.ctx.canUnitHitCandidate(unit, { unit: enemy })) return;

      const pos = this.ctx.getUnitQueryPosition(enemy);
      const dx = pos.x - center.x;
      const dy = pos.y - center.y;
      if (dx * dx + dy * dy > rangeSq) return;
      found = true;
    });
    return found;
  }
}

function stateOf(unit: UnitRuntime): UnitBuildingState {
  if (!unit.buildingState) unit.buildingState = {};
  return unit.buildingState;
}
