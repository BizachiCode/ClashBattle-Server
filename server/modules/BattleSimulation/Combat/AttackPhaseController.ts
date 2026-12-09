// src/modules/BattleSimulation/Combat/AttackPhaseController.ts

import {
  AttackPhase,
  TowerRuntime,
  UnitRuntime,
  UnitState,
} from "../Session/BattleTypes.js";
import { AttackCancelReason, ResolvedTarget } from "./CombatTypes.js";
import { BattleSimulationContext } from "./BattleSimulationContext.js";
import { DamageResolver } from "./DamageResolver.js";
import { ProjectileSystem } from "./ProjectileSystem.js";
import { SplashResolver } from "./SplashDamage.js";

/**
 * @summary Drives the sub-phase machine of an attacking unit so the
 * server's damage instant lines up with the client's animation hit frame.
 *
 * Lifecycle per swing:
 *   1. {@link tryStartSwing} - if the unit is in range, no recover/cooldown
 *      active, and not stunned, transitions the unit to AttackPhase.Windup
 *      and snapshots the target. Emits `unit_attack_start`.
 *   2. Each tick {@link advance} decrements the windup/recover timers.
 *      When the windup timer expires the unit enters AttackPhase.Hit for a
 *      single tick: damage fires (melee) or a projectile is spawned (ranged).
 *      Emits `unit_attack_hit`.
 *   3. After the hit, AttackPhase.Recover counts down. When it ends the
 *      unit returns to AttackPhase.Idle and may start a new swing or move.
 *
 * Cancellation paths:
 *  - Attacker dies during windup -> no damage applied, emits `unit_attack_cancel`.
 *  - Attacker is stunned during windup -> same as above.
 *  - Target dies during windup -> swing completes in the air (melee follows
 *    through, ranged simply doesn't spawn a projectile). Emits the cancel
 *    so the client can play a "miss" reaction without ghost hits.
 *
 * Note: the gap between swings (idle time between Recover end and the next
 * Windup start) is governed by `attackCooldownSeconds` from the unit stats.
 * If `attackAnimationDurationSeconds` is 0 (unconfigured), the controller
 * falls back to legacy "damage on cooldown expiry" behavior so unmigrated
 * units keep working.
 */
export class AttackPhaseController {
  /** Melee AreaSplash (Combat/SplashDamage.ts). */
  private readonly splash: SplashResolver;

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly damage: DamageResolver,
    private readonly projectiles: ProjectileSystem,
  ) {
    this.splash = new SplashResolver(ctx, damage);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Advances every attacking unit's phase machine by deltaSeconds and
   * resolves windup expiry, damage application, and recover transitions.
   *
   * Stunned, dead, deploying or non-Attacking units are skipped - they will
   * have their phase reset by their state transitions.
   */
  update(deltaSeconds: number): void {
    for (const unit of this.ctx.units.values()) {
      if (unit.state !== UnitState.Attacking) {
        this.resetIfNeeded(unit, "attacker_died", /*emitCancel*/ false);
        // Hit speed is wall-clock, not "time spent in Attacking": the cooldown
        // owed between swings keeps draining while the unit walks / chases.
        // Freezing it added the whole chase on top of the hit speed at every
        // re-engage. The cooldown is still CHARGED in full after every hit.
        if (
          unit.hp > 0 &&
          unit.attackCooldownRemaining > 0 &&
          (unit.stunRemaining ?? 0) <= 0
        ) {
          unit.attackCooldownRemaining = Math.max(
            0,
            unit.attackCooldownRemaining - deltaSeconds,
          );
        }
        continue;
      }
      if (unit.hp <= 0) {
        this.cancelOngoingSwing(unit, "attacker_died");
        continue;
      }
      if ((unit.stunRemaining ?? 0) > 0) {
        this.cancelOngoingSwing(unit, "attacker_stunned");
        continue;
      }
      if (this.ctx.isUnitDeploying(unit)) {
        continue;
      }

      this.advance(unit, deltaSeconds);
    }
  }

  /**
   * Attempts to begin a new windup against `target`. Should be called by
   * the combat tick after target resolution / range checks have passed.
   *
   * @returns true if a new swing started this call.
   */
  tryStartSwing(
    unit: UnitRuntime,
    target: ResolvedTarget,
    isFirstHitOnTarget: boolean,
  ): boolean {
    if (unit.attackPhase !== AttackPhase.Idle) return false;
    if (unit.attackCooldownRemaining > 0) return false;

    const nowSeconds = this.ctx.elapsedSeconds;
    const currentTick = this.ctx.currentTick;

    // Rage (Abilities/RageSystem) shortens the whole swing.
    const animDuration =
      Math.max(0, unit.stats.attackAnimationDurationSeconds ?? 0) / this.attackSpeedOf(unit);
    const hitFraction = this.resolveHitFraction(unit, isFirstHitOnTarget);

    // Compute windup/recover from the animation duration.
    // When animDuration is 0 we keep windup = 0 (legacy: instant damage).
    const windup = animDuration * hitFraction;
    const recover = animDuration - windup;

    unit.attackPhase = AttackPhase.Windup;
    unit.attackPhaseStartTick = currentTick;
    unit.attackPhaseHitAtSeconds = nowSeconds + windup;
    unit.attackPhaseEndAtSeconds = nowSeconds + animDuration;
    unit.attackPhaseHitTick = currentTick + Math.max(0, Math.round(windup * this.ctx.tickRate));
    unit.attackPhaseEndTick = currentTick + Math.max(1, Math.round(animDuration * this.ctx.tickRate));

    unit.attackLockedTargetUnitId = target.unitId ?? null;
    unit.attackLockedTargetTowerId = target.towerId ?? null;
    unit.attackLockedTargetCell = { ...target.cell };
    unit.attackLockedIsFirstHit = isFirstHitOnTarget;

    this.ctx.emitEvent("unit_attack_start", {
      unitRuntimeId: unit.id,
      team: unit.team,
      startTick: unit.attackPhaseStartTick,
      hitTick: unit.attackPhaseHitTick,
      endTick: unit.attackPhaseEndTick,
      targetUnitId: target.unitId ?? null,
      targetTowerId: target.towerId ?? null,
      targetCell: { ...target.cell },
      hitFraction,
      animationDurationSeconds: animDuration,
    });

    // Zero-windup edge case: resolve immediately so we don't drop a tick.
    if (windup <= 0) {
      this.resolveHit(unit);
    }

    return true;
  }

  /**
   * @summary Returns the snapshot ticks for the active swing (or zero when
   * the unit is idle). Used by the state synchronizer to project to clients.
   */
  snapshot(unit: UnitRuntime): {
    phase: AttackPhase;
    startTick: number;
    hitTick: number;
    endTick: number;
  } {
    return {
      phase: unit.attackPhase,
      startTick: unit.attackPhaseStartTick,
      hitTick: unit.attackPhaseHitTick,
      endTick: unit.attackPhaseEndTick,
    };
  }

  /**
   * @summary Cancels any in-flight swing without applying damage. Public so
   * BattleSimulation can call it from knockback/stun/death helpers.
   */
  cancelOngoingSwing(unit: UnitRuntime, reason: AttackCancelReason): void {
    if (unit.attackPhase === AttackPhase.Idle) return;

    const phaseBeforeCancel = unit.attackPhase;
    this.resetIfNeeded(unit, reason, /*emitCancel*/ true);

    // When cancelling during Hit (rare; only via knockback applied at the
    // exact hit tick), we still consider the hit "did not happen" because
    // resolveHit() advances the phase to Recover before this point.
    void phaseBeforeCancel;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private advance(unit: UnitRuntime, deltaSeconds: number): void {
    const nowSeconds = this.ctx.elapsedSeconds;

    switch (unit.attackPhase) {
      case AttackPhase.Idle: {
        // Cooldown gap between swings (when animation is shorter than
        // attackCooldownSeconds). Decrement and let the next combat tick try
        // to start a new swing.
        if (unit.attackCooldownRemaining > 0) {
          unit.attackCooldownRemaining = Math.max(
            0,
            unit.attackCooldownRemaining - deltaSeconds,
          );
        }
        return;
      }

      case AttackPhase.Windup: {
        if (nowSeconds >= unit.attackPhaseHitAtSeconds) {
          this.resolveHit(unit);
        }
        return;
      }

      case AttackPhase.Hit: {
        // Transient: leaves Hit on the next advance() pass so the
        // synchronizer can serialize at least one snapshot in Hit phase.
        this.enterRecover(unit);
        return;
      }

      case AttackPhase.Recover: {
        if (nowSeconds >= unit.attackPhaseEndAtSeconds) {
          this.endSwing(unit);
        }
        return;
      }
    }
  }

  private resolveHit(unit: UnitRuntime): void {
    unit.attackPhase = AttackPhase.Hit;

    const target = this.resolveLockedTarget(unit);

    if (!target) {
      // Target lost mid-swing. The swing visual still completes (Recover),
      // but no damage / projectile is produced. Emit cancel for UX hooks.
      this.ctx.emitEvent("unit_attack_cancel", {
        unitRuntimeId: unit.id,
        reason: "target_lost" as AttackCancelReason,
      });
      this.enterRecover(unit);
      return;
    }

    // Compose a ResolvedTarget for downstream systems.
    const composed: ResolvedTarget = {
      cell: target.cell,
      unitId: target.unitId ?? undefined,
      towerId: target.towerId ?? undefined,
    };

    // Ability bonuses (Abilities/ChargeSystem: a charged hit) resolve here and
    // are consumed by every landed hit; plain units get damagePerHit. Ranged
    // projectiles keep their base damage.
    const hitDamage = this.ctx.resolveAttackHitDamage?.(unit) ?? unit.stats.damagePerHit;

    // Beam is HITSCAN (Inferno): ranged for range/LOS purposes, but the damage
    // (with the inferno ramp multiplier) lands at the hit instant like a melee
    // hit, matching the instant client beam. Only Projectile shooters fly a bolt.
    if (unit.stats.isRanged && unit.stats.attackStyle !== "Beam") {
      this.projectiles.spawnFromUnit(unit, composed);
    } else {
      this.damage.applyToTarget(composed, hitDamage, unit.team, {
        attacker: unit,
        kind: "attack",
      });
      // Melee AreaSplash: the primary took its full hit above; the SAME damage
      // splashes the OTHER enemy units around it (or around the attacker for
      // meleeSplashAroundSelf). No-op for single-target units.
      this.splash.applyMeleeSplash(unit, composed, hitDamage);
    }

    this.ctx.emitEvent("unit_attack_hit", {
      unitRuntimeId: unit.id,
      hitTick: this.ctx.currentTick,
      targetUnitId: composed.unitId ?? null,
      targetTowerId: composed.towerId ?? null,
      damage: unit.stats.isRanged ? unit.stats.damagePerHit : hitDamage,
    });
  }

  private enterRecover(unit: UnitRuntime): void {
    unit.attackPhase = AttackPhase.Recover;
  }

  private endSwing(unit: UnitRuntime): void {
    // The guaranteed hit was delivered: release the swing commit so the plain
    // retention range decides between the next swing and resuming the chase.
    unit.swingCommitLocked = false;

    // Reset for the next swing; consume the configured cooldown gap (if any),
    // shortened by the rage hit speed like the swing itself.
    const animDuration = Math.max(0, unit.stats.attackAnimationDurationSeconds ?? 0);
    const cooldown = Math.max(0.01, unit.stats.attackCooldownSeconds);
    const gap = Math.max(0, cooldown - animDuration) / this.attackSpeedOf(unit);

    unit.attackPhase = AttackPhase.Idle;
    unit.attackPhaseStartTick = 0;
    unit.attackPhaseHitTick = 0;
    unit.attackPhaseEndTick = 0;
    unit.attackPhaseEndAtSeconds = 0;
    unit.attackPhaseHitAtSeconds = 0;
    unit.attackLockedTargetUnitId = null;
    unit.attackLockedTargetTowerId = null;
    unit.attackLockedTargetCell = null;
    unit.attackLockedIsFirstHit = false;

    unit.attackCooldownRemaining = gap;
    unit.lastAttackTick = this.ctx.currentTick;
    unit.attackCooldownEndTick =
      this.ctx.currentTick + Math.max(1, Math.ceil(gap * this.ctx.tickRate));
    unit.lastAttackAtSeconds = this.ctx.elapsedSeconds;
    unit.attackCooldownEndAtSeconds = this.ctx.elapsedSeconds + gap;
  }

  private resetIfNeeded(
    unit: UnitRuntime,
    reason: AttackCancelReason,
    emitCancel: boolean,
  ): void {
    if (unit.attackPhase === AttackPhase.Idle) return;

    // If the hit already landed (Hit/Recover) the attack DID happen: charge
    // the post-attack cooldown no matter which path clears the phase (target
    // lost mid-recover, retarget, dash, stun...). Without it a unit cut out of
    // its recover got a free instant attack on the next target. A Windup
    // cancel dealt nothing, so nothing is owed.
    if (unit.attackPhase === AttackPhase.Hit || unit.attackPhase === AttackPhase.Recover) {
      this.chargeCutSwingCooldown(unit);
    }

    if (emitCancel) {
      this.ctx.emitEvent("unit_attack_cancel", {
        unitRuntimeId: unit.id,
        reason,
      });
    }

    // A cancelled swing owes no guaranteed hit.
    unit.swingCommitLocked = false;
    unit.attackPhase = AttackPhase.Idle;
    unit.attackPhaseStartTick = 0;
    unit.attackPhaseHitTick = 0;
    unit.attackPhaseEndTick = 0;
    unit.attackPhaseEndAtSeconds = 0;
    unit.attackPhaseHitAtSeconds = 0;
    unit.attackLockedTargetUnitId = null;
    unit.attackLockedTargetTowerId = null;
    unit.attackLockedTargetCell = null;
    unit.attackLockedIsFirstHit = false;
  }

  /**
   * @summary Charges the post-attack cooldown of a swing CUT SHORT after its
   * hit landed: the regular gap (attackCooldown - animation) plus the
   * un-played remainder of the animation, so the next swing can start no
   * earlier than swingStart + attackCooldown - exactly as if the swing had
   * run to its end. Called before the phase fields are cleared.
   */
  private chargeCutSwingCooldown(unit: UnitRuntime): void {
    const animDuration = Math.max(0, unit.stats.attackAnimationDurationSeconds ?? 0);
    const cooldown = Math.max(0.01, unit.stats.attackCooldownSeconds);
    const gap = Math.max(0, cooldown - animDuration) / this.attackSpeedOf(unit);
    const phaseTicksLeft = Math.max(0, (unit.attackPhaseEndTick ?? 0) - this.ctx.currentTick);
    const remaining = gap + phaseTicksLeft / this.ctx.tickRate;

    unit.attackCooldownRemaining = Math.max(unit.attackCooldownRemaining, remaining);
    unit.lastAttackTick = this.ctx.currentTick;
    unit.attackCooldownEndTick =
      this.ctx.currentTick + Math.max(1, Math.ceil(remaining * this.ctx.tickRate));
    unit.lastAttackAtSeconds = this.ctx.elapsedSeconds;
    unit.attackCooldownEndAtSeconds = this.ctx.elapsedSeconds + remaining;
  }

  /** Hit-speed multiplier through the context seam: rage (> 1) x zone slow (< 1). */
  private attackSpeedOf(unit: UnitRuntime): number {
    const m = this.ctx.attackSpeedMultiplier?.(unit) ?? 1;
    return Number.isFinite(m) && m > 0 ? Math.max(0.05, m) : 1;
  }

  private resolveHitFraction(unit: UnitRuntime, isFirstHit: boolean): number {
    const baseFraction = clamp01(unit.stats.attackHitFraction);
    if (!isFirstHit) return baseFraction || 0.5;

    const firstFraction = unit.stats.firstAttackHitFraction;
    if (firstFraction != null && firstFraction >= 0) {
      return clamp01(firstFraction);
    }
    return baseFraction || 0.5;
  }

  private resolveLockedTarget(
    unit: UnitRuntime,
  ): { cell: { x: number; y: number }; unitId?: number; towerId?: string } | null {
    if (unit.attackLockedTargetUnitId !== null) {
      const enemy = this.ctx.getUnit(unit.attackLockedTargetUnitId);
      if (enemy && enemy.hp > 0 && !this.ctx.isUnitDeploying(enemy)) {
        return { cell: enemy.cell, unitId: enemy.id };
      }
      // Fallback: aim at the snapshotted cell for ranged so the projectile
      // still launches in the right direction even if the unit died.
      if (unit.stats.isRanged && unit.attackLockedTargetCell) {
        return { cell: unit.attackLockedTargetCell };
      }
      return null;
    }

    if (unit.attackLockedTargetTowerId !== null) {
      const tower: TowerRuntime | undefined = this.ctx.getTower(
        unit.attackLockedTargetTowerId,
      );
      if (tower && tower.alive && tower.hp > 0) {
        const cell = this.ctx.getTowerTargetCellForAttacker(
          this.ctx.getUnitQueryPosition(unit),
          tower,
        );
        return { cell, towerId: tower.id };
      }
      return null;
    }

    if (unit.attackLockedTargetCell) {
      return { cell: unit.attackLockedTargetCell };
    }
    return null;
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
