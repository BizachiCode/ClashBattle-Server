// src/modules/BattleSimulation/Targeting/TargetingController.ts

import {
  AttackPhase,
  TowerRuntime,
  UnitRuntime,
  UnitState,
} from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { ResolvedTarget } from "../Combat/CombatTypes.js";
import { TargetSelection } from "./TargetSelection.js";
import { AggroPullRules } from "./AggroPullRules.js";
import { StructureCommitment } from "./StructureCommitment.js";
import { TargetRetention } from "./TargetRetention.js";
import { ChaseLeash } from "./ChaseLeash.js";
import { BuildingCombatRules } from "../Buildings/BuildingCombatRules.js";
import { tuningOf } from "../Session/BattleTuning.js";

/**
 * @summary Public hook used by BattleSimulation to walk the targeting state
 * machine each tick. The controller owns no entity state of its own - every
 * decision mutates fields on {@link UnitRuntime}.
 *
 * High-level flow per unit (skipped for Dead/Deploying/Stunned units):
 *
 *  - **Attacking**: the unit KEEPS its target (Clash Royale commit) until it
 *    dies, becomes untargetable or leaves the retention range
 *    ({@link TargetRetention}: range + hysteresis, + swing-commit grace while
 *    the first swing is owed). Structures are committed at acquisition
 *    ({@link StructureCommitment}), so nothing pulls an attacking unit away.
 *    On a lost target: chase it while it is inside aggro, else re-acquire
 *    another enemy already in range, else walk on.
 *
 *  - **Walking / Idle**: tower lock corridor first (melee: range + 1 cell),
 *    then an in-range target -> attack, then the troop lookahead
 *    ({@link AggroPullRules#findWalkingLookahead}) and the aggro fallback -
 *    a NEW troop chase only starts when that troop is closer than the tower
 *    the unit marches on. Finally the objective tower (movement simulator).
 */
export interface TargetingControllerCallbacks {
  /** Hook invoked when a unit transitions back to Walking (clears combat state). */
  onTransitionToWalking(unit: UnitRuntime): void;
  /** Hook invoked when a unit commits to a new attack target (after target lock). */
  onAttackTargetCommitted(unit: UnitRuntime, target: ResolvedTarget): void;
  /** Hook invoked when a unit begins a reactive engagement (chase, not attack). */
  onBeginReactiveEngage(unit: UnitRuntime, target: ResolvedTarget): void;
  /** Hook invoked when a unit switches attack mid-swing (e.g. structure -> troop pull). */
  onSwitchAttackTarget(unit: UnitRuntime, target: ResolvedTarget): void;

  /** Tells the AttackPhaseController to bail out of the current swing (no damage). */
  cancelOngoingSwing(unit: UnitRuntime, reason: "target_lost"): void;
}

export class TargetingController {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly selection: TargetSelection,
    private readonly pull: AggroPullRules,
    private readonly callbacks: TargetingControllerCallbacks,
    private readonly firstAttackCooldownFraction: number,
    private readonly postAttackRetargetLockSeconds: number,
  ) {}

  update(): void {
    const nowSeconds = this.ctx.elapsedSeconds;

    for (const unit of this.ctx.units.values()) {
      if (unit.state === UnitState.Dead) continue;
      if (unit.state === UnitState.Deploying) continue;
      if ((unit.stunRemaining ?? 0) > 0) continue;
      // An ability owns this unit right now (dash flight, spirit leap).
      if (unit.abilityMotionLock === true) continue;
      // Damage-less buildings never target; a pop-up waits until it surfaced.
      if (BuildingCombatRules.skipsTargeting(unit)) continue;

      if (unit.state === UnitState.Attacking) {
        this.updateAttacking(unit, nowSeconds);
        continue;
      }

      if (unit.state === UnitState.Walking || unit.state === UnitState.Idle) {
        this.updateWalkingOrIdle(unit, nowSeconds);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Attacking state
  // -------------------------------------------------------------------------

  private updateAttacking(unit: UnitRuntime, nowSeconds: number): void {
    // Never disturb the damage frame: the hit is firing this tick.
    if (unit.attackPhase === AttackPhase.Hit) return;

    // RETENTION check (range + hysteresis, + swing-commit grace while the first
    // swing is owed). The same resolver validates the combat tick, so a unit
    // is never dropped here and re-acquired there (or vice versa).
    const current = this.resolveCurrentTarget(unit);

    // PRE-COMMIT STRUCTURE PULL (defensive remnant). Structures are committed
    // at ACQUISITION (commitAttack / switchAttackTarget): reached range =
    // locked, Clash Royale parity. An Attacking unit with an UNCOMMITTED
    // structure target only exists when a target was injected from outside
    // the controller; pulls toward troops happen during the WALK-UP instead
    // (updateWalkingOrIdle, gated by the "troop closer than the tower" rule).
    // Static bodies (buildings) never pull: they keep their target.
    if (current && this.ctx.canUnitMove(unit)) {
      const currentStructureKey = this.getStructureTargetKey(current);
      if (
        currentStructureKey &&
        !StructureCommitment.isCommittedTo(unit, currentStructureKey)
      ) {
        const decision = this.pull.findPullForStructureTarget(unit, currentStructureKey);
        if (decision) {
          // An uncommitted windup is cancelled (no damage, no cooldown owed).
          if (unit.attackPhase === AttackPhase.Windup) {
            this.callbacks.cancelOngoingSwing(unit, "target_lost");
          }
          if (decision.mode === "attack") {
            this.callbacks.onSwitchAttackTarget(unit, decision.target);
          } else {
            this.callbacks.onBeginReactiveEngage(unit, decision.target);
          }
          return;
        }
      }
    }

    // Past this point an in-flight swing is never interrupted: it resolves on
    // its locked target (resolveHit handles a target lost mid-windup).
    if (unit.attackPhase === AttackPhase.Windup) return;

    // COMMIT: a valid target is kept - no closer troop, tower or freshly
    // dropped unit may steal an attacking unit (Clash Royale parity).
    if (current) return;

    // Current target lost. Chase it if it merely left attack range but is
    // still a legal target inside aggro range (measured to its continuous
    // position: a mid-segment enemy deviates up to ~0.7 cells from its cell).
    if (unit.targetUnitId !== null) {
      const enemy = this.ctx.getUnit(unit.targetUnitId);
      if (
        enemy &&
        enemy.hp > 0 &&
        !this.ctx.isUnitDeploying(enemy) &&
        this.ctx.canUnitMove(unit) &&
        this.ctx.canUnitHitCandidate(unit, { unit: enemy })
      ) {
        const aggroRange = unit.stats.aggroRangeCells;
        const distSq = this.ctx.distanceSquaredUnitToCell(
          unit,
          this.ctx.getUnitQueryPosition(enemy),
        );
        if (distSq <= aggroRange * aggroRange) {
          unit.lastTargetUnitId = unit.targetUnitId;
          unit.engageTargetUnitId = unit.targetUnitId;
          this.callbacks.onTransitionToWalking(unit);
          return;
        }
      }
    }

    // Before walking off, re-scan for another enemy ALREADY in attack range, so
    // a unit that just killed A engages the adjacent B at once instead of
    // resuming its lane. commitAttack keeps the cooldown owed from the kill.
    // Static bodies (buildings) re-acquire in place through the same call.
    const reacquire = this.selection.findBestTargetInAttackRange(unit);
    if (reacquire) {
      this.commitAttack(unit, reacquire);
      return;
    }

    if (this.ctx.canUnitMove(unit)) {
      // If the lost target was a troop that died (not just out of range),
      // the unit just won its fight - flag a lane reselection so the
      // movement simulator picks a fresh lane next tick (Clash Royale
      // parity: never sidestep into another lane just to chase).
      this.maybeFlagLaneReselectionAfterKill(unit);
      this.callbacks.onTransitionToWalking(unit);
    } else {
      unit.lastTargetUnitId = unit.targetUnitId;
      unit.targetUnitId = null;
      unit.targetTowerId = null;
      unit.swingCommitLocked = false;
      StructureCommitment.clear(unit);
    }
  }

  /**
   * @internal Sets `needsLaneReselection` when the unit's previous troop
   * target is gone (HP <= 0 or no longer in the sim). Does NOT flag when
   * the target merely walked out of range - that's handled separately
   * by the engage chase logic.
   */
  private maybeFlagLaneReselectionAfterKill(unit: UnitRuntime): void {
    const lastId = unit.targetUnitId;
    if (lastId === null || lastId === undefined) return;
    const enemy = this.ctx.getUnit(lastId);
    if (!enemy || enemy.hp <= 0) {
      unit.needsLaneReselection = true;
    }
  }

  // -------------------------------------------------------------------------
  // Walking / Idle state
  // -------------------------------------------------------------------------

  private updateWalkingOrIdle(unit: UnitRuntime, nowSeconds: number): void {
    const retargetLocked = this.isPostAttackRetargetLocked(unit, nowSeconds);

    // 0) Did our chase target die between ticks? Drop the engagement and
    //    flag the unit so the movement simulator picks a fresh lane this
    //    tick - we just won a fight, the original objective lane may not
    //    be the best one anymore (Clash Royale parity).
    if (unit.engageTargetUnitId != null) {
      const chased = this.ctx.getUnit(unit.engageTargetUnitId);
      if (!chased || chased.hp <= 0) {
        unit.engageTargetUnitId = null;
        unit.engageTargetTowerId = null;
        unit.engageUntilTick = undefined;
        unit.needsLaneReselection = true;
      }
    }

    // 0.5) TOWER LOCK CORRIDOR (Clash Royale parity). A unit that reached the
    //      lock band of the enemy tower it marches on (melee: attackRange + 1
    //      cell; ranged: attackRange) belongs to that tower now: attack it if
    //      already in range, otherwise keep walking straight at it. No troop
    //      lookahead / aggro pull can steal it from here. Skipped while
    //      chasing a troop so an ongoing engagement keeps its leash rules.
    if (unit.engageTargetUnitId == null) {
      const lockedTower = this.findTowerInLockRange(unit);
      if (lockedTower) {
        if (
          this.ctx.isWithinAttackRangeToTower(unit, lockedTower) &&
          this.ctx.hasTowerLineOfSightForUnit(unit, lockedTower) &&
          !BuildingCombatRules.isTowerInsideDeadZone(this.ctx, unit, lockedTower)
        ) {
          const cell = this.ctx.getTowerTargetCellForAttacker(
            this.ctx.getUnitQueryPosition(unit),
            lockedTower,
          );
          this.commitAttack(unit, { cell, towerId: lockedTower.id });
          return;
        }
        // Locked but not in attack range yet (melee +1 corridor): keep
        // marching straight at the tower. Idle units (post-stun) must still be
        // released into Walking or they would freeze inside the corridor.
        if (unit.state === UnitState.Idle && this.ctx.canUnitMove(unit)) {
          unit.state = UnitState.Walking;
        }
        return;
      }
    }

    // 1) Direct target in attack range.
    const attackTarget = this.selection.findBestTargetInAttackRange(unit);
    if (attackTarget) {
      this.commitAttack(unit, attackTarget);
      return;
    }

    if (retargetLocked) return;

    // 2) Walking lookahead: troops just ahead of us -> engage them.
    //    Aggro-pull distance rule: a troop may only start a NEW chase when it
    //    is CLOSER than the tower the unit marches on (tower at 3.0, troop at
    //    2.7 -> pull; troop at 3.15 -> stay on the tower). Ongoing chases and
    //    troops already inside attack range are not re-gated (no flip-flop).
    const lookahead = this.pull.findWalkingLookahead(unit);
    if (
      lookahead &&
      (lookahead.mode === "attack" || this.allowNewTroopEngage(unit, lookahead.target))
    ) {
      // The pull rules can return mode "attack" when a troop already crossed
      // into our attack range during this re-evaluation pass.
      if (lookahead.mode === "attack") {
        this.commitAttack(unit, lookahead.target);
        return;
      }
      this.engage(unit, lookahead.target);
      return;
    }

    // 3) Chase timeout: the enemy escaped. Drop the chase and re-pick the lane
    //    objective from HERE (Targeting/ChaseLeash), so the unit never walks
    //    back across the map to the tower it was born aiming at.
    ChaseLeash.expireIfDue(unit, this.ctx.currentTick);

    // 4) Generic aggro fallback (tower or far-away troop). New troop chases
    //    obey the same "closer than my tower" rule as the lookahead above: a
    //    gated troop simply doesn't start a chase and the unit keeps marching.
    const aggroTarget = this.selection.findBestAggroTarget(unit);
    if (aggroTarget && this.allowNewTroopEngage(unit, aggroTarget)) {
      this.engage(unit, aggroTarget);
    } else {
      unit.engageTargetUnitId = null;
      unit.engageTargetTowerId = null;
      unit.engageUntilTick = undefined;
    }

    if (unit.state === UnitState.Idle && this.ctx.canUnitMove(unit)) {
      unit.state = UnitState.Walking;
    }
  }

  // -------------------------------------------------------------------------
  // State transitions
  // -------------------------------------------------------------------------

  private commitAttack(unit: UnitRuntime, target: ResolvedTarget): void {
    const isSameTarget =
      target.unitId !== undefined && target.unitId === unit.lastTargetUnitId;

    unit.targetUnitId = target.unitId ?? null;
    unit.targetTowerId = target.towerId ?? null;
    unit.state = UnitState.Attacking;
    unit.engageTargetUnitId = null;
    unit.engageTargetTowerId = null;
    unit.engageUntilTick = undefined;

    // Swing commit: the unit ACQUIRED this target in range - the first hit is
    // guaranteed. The target drifting a little no longer cancels the pending
    // attack (grace band in TargetRetention); the unit stands, swings, deals
    // the damage and only then may resume chasing.
    unit.swingCommitLocked = true;

    // Reached-range structure lock: a tower / building target is committed the
    // moment it is ACQUIRED in attack range - no troop lookahead or aggro pull
    // can steal the unit anymore. No-op for troop targets.
    StructureCommitment.commitOnHit(unit, target, this.isBuildingUnit);

    if (isSameTarget || unit.lastAttackTick != null) {
      // Same target, OR a unit that has already attacked: respect the cooldown
      // still owed from the last hit, so killing a target and switching to a
      // new one waits the full hit speed instead of a free instant attack.
      unit.attackCooldownRemaining = Math.max(0, unit.attackCooldownRemaining);
    } else {
      // Genuinely fresh unit reaching its first-ever target: reduced first-hit delay.
      const firstHitDelay =
        unit.stats.attackCooldownSeconds * this.firstAttackCooldownFraction;
      unit.attackCooldownRemaining = firstHitDelay;
    }

    this.callbacks.onAttackTargetCommitted(unit, target);
  }

  private engage(unit: UnitRuntime, target: ResolvedTarget): void {
    // Engaging is a MOVE intention and the movement simulator only advances
    // Walking units: an Idle unit (post-stun / post-knockback) is released
    // here, otherwise it would "chase" in place forever.
    if (unit.state === UnitState.Idle && this.ctx.canUnitMove(unit)) {
      unit.state = UnitState.Walking;
    }

    const isNewEngage =
      unit.engageTargetUnitId !== (target.unitId ?? null) ||
      unit.engageTargetTowerId !== (target.towerId ?? null);
    unit.engageTargetUnitId = target.unitId ?? null;
    unit.engageTargetTowerId = target.towerId ?? null;
    if (isNewEngage) {
      unit.engageUntilTick =
        this.ctx.currentTick + Math.round(tuningOf(this.ctx).chaseLeashSeconds * this.ctx.tickRate);
      // A fresh engagement takes effect NOW: without a forced repath the unit
      // keeps following its objective path until the next natural repath and
      // walks straight past the enemy it just picked.
      unit.forceRepath = true;
      unit.lastRepathTick = undefined;
    }
  }

  // -------------------------------------------------------------------------
  // Predicates
  // -------------------------------------------------------------------------

  /**
   * @internal Tower the unit is marching on (objective or engaged tower) when
   * it is already inside the lock corridor (melee: attackRange + 1 cell;
   * ranged: attackRange). Null when there is no such tower, it died, or this
   * unit cannot hit towers at all (buildings-only units still can).
   */
  private findTowerInLockRange(unit: UnitRuntime): TowerRuntime | null {
    if (!this.ctx.canUnitMove(unit)) return null;
    const towerId = unit.objectiveTowerId ?? unit.engageTargetTowerId ?? null;
    if (towerId == null) return null;
    const tower = this.ctx.getTower(towerId);
    if (!tower || !tower.alive || tower.hp <= 0) return null;
    if (tower.team === unit.team) return null;
    if (!this.ctx.canUnitHitCandidate(unit, { tower })) return null;
    return TargetRetention.isWithinTowerLockRange(this.ctx, unit, tower) ? tower : null;
  }

  /**
   * @internal Aggro-pull distance rule: a troop may only start a NEW chase when
   * it is strictly CLOSER to this unit than the tower the unit marches on.
   * Tower targets, the ongoing chase of the same troop, and units with no
   * valid / hittable tower objective are never gated.
   */
  private allowNewTroopEngage(unit: UnitRuntime, target: ResolvedTarget): boolean {
    if (target.unitId === undefined) return true; // towers aren't gated
    if (unit.engageTargetUnitId === target.unitId) return true; // ongoing chase
    const towerId = unit.objectiveTowerId ?? unit.engageTargetTowerId ?? null;
    if (towerId == null) return true;
    const tower = this.ctx.getTower(towerId);
    if (!tower || !tower.alive || tower.hp <= 0) return true;
    if (!this.ctx.canUnitHitCandidate(unit, { tower })) return true;
    const enemy = this.ctx.getUnit(target.unitId);
    if (!enemy || enemy.hp <= 0) return false;
    const unitPos = this.ctx.getUnitQueryPosition(unit);
    const troopDistSq = this.ctx.distanceSquaredUnitToCell(unit, target.cell);
    const towerDistSq = this.ctx.distanceSquaredToTowerFootprint(unitPos, tower);
    return troopDistSq < towerDistSq;
  }

  /** Retention check shared with the combat tick (see {@link TargetRetention}). */
  private resolveCurrentTarget(unit: UnitRuntime): ResolvedTarget | null {
    return TargetRetention.resolveRetainedTarget(this.ctx, unit);
  }

  private getStructureTargetKey(target: ResolvedTarget | null): string | null {
    return StructureCommitment.keyFor(target, this.isBuildingUnit);
  }

  /** Building resolver for {@link StructureCommitment} (bound once, no per-call closure). */
  private readonly isBuildingUnit = (unitId: number): boolean =>
    this.ctx.getUnit(unitId)?.stats.isBuilding === true;

  private isPostAttackRetargetLocked(unit: UnitRuntime, nowSeconds: number): boolean {
    return nowSeconds < (unit.postAttackRetargetLockUntilSeconds ?? 0);
  }
}

/**
 * @internal Helper kept here so the controller doesn't need to import
 * TowerRuntime everywhere. Reserved for future tower-target keys.
 */
export function _typingHelperKeepsToweRuntimeReferenced(_t: TowerRuntime): void {
  void _t;
}
