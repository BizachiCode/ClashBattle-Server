// src/modules/BattleSimulation/Abilities/DashSystem.ts

import {
  AttackPhase,
  DashPhase,
  UnitRuntime,
  UnitState,
} from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityAreaQuery } from "./AbilityAreaQuery.js";
import {
  AbilityDeps,
  AbilitySystem,
  abilityStateOf,
  secondsToTicks,
} from "./AbilitySystem.js";

/**
 * @summary Bandit-style DASH gap-closer.
 *
 * A walking unit with `abilities.dash` whose engage/attack target is an enemy
 * TROOP between `minCells` and `maxCells` away starts a dash:
 *  1. WINDUP  [start, windupEnd): holds in place, VULNERABLE (stun or
 *     knockback cancel it - counterplay), turning toward the landing cell.
 *  2. LEAP    [windupEnd, end): lerps onto the landing cell (in FRONT of the
 *     target, ~attack range away) with i-frames (invulnerable and/or
 *     untargetable, per config) covering exactly the leap.
 *  3. ARRIVAL: snaps the cell, deals `damagePerHit × damageMultiplier` to the
 *     locked target if it is still alive, then hands the unit back to the
 *     normal targeting/combat loop (cooldown starts).
 *
 * OWNS: `abilityState.dash`, `abilityState.dashCooldownRemaining`, and the
 * unit's `abilityMotionLock` / i-frame fields while a dash is in flight.
 * Targeting + movement skip the unit through `abilityMotionLock`.
 *
 * Phase slot: `beforeMovement` (after the first targeting pass, so the
 * engage target of this tick is known; before movement, so the movement sim
 * sees the lock). Replicated as `UnitViewState.dashPhase`.
 */
export class DashSystem implements AbilitySystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
  ) {}

  update(currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const dash = unit.stats.abilities?.dash;
      if (!dash) continue;

      const state = unit.abilityState;
      if (state?.dash) {
        this.advance(unit, currentTick);
        continue;
      }
      this.tryStart(unit, currentTick);
    }
  }

  /** Per-tick timer decay (cooldown). Called from the status slot. */
  decayTimers(unit: UnitRuntime, deltaSeconds: number): void {
    const state = unit.abilityState;
    if (!state || (state.dashCooldownRemaining ?? 0) <= 0) return;
    state.dashCooldownRemaining = Math.max(0, (state.dashCooldownRemaining ?? 0) - deltaSeconds);
  }

  /**
   * Crowd-control interruption (stun / knockback). A dash in WINDUP is
   * cancelled with no arrival hit; a LEAP is protected by its i-frames (the
   * caller already refused the CC in that case).
   */
  interrupt(unit: UnitRuntime): void {
    if (unit.abilityState?.dash) this.end(unit, /*arrived*/ false);
  }

  /** True while the unit is winding up or leaping. */
  isDashing(unit: UnitRuntime): boolean {
    return !!unit.abilityState?.dash;
  }

  // -------------------------------------------------------------------------

  private tryStart(unit: UnitRuntime, currentTick: number): void {
    const dash = unit.stats.abilities!.dash!;
    if (unit.hp <= 0 || unit.state === UnitState.Dead) return;
    if (unit.state !== UnitState.Walking && unit.state !== UnitState.Idle) return;
    if (this.ctx.isUnitDeploying(unit)) return;
    if ((unit.stunRemaining ?? 0) > 0) return;
    if (unit.abilityMotionLock === true) return;
    if ((unit.abilityState?.dashCooldownRemaining ?? 0) > 0) return;

    const targetId = unit.engageTargetUnitId ?? unit.targetUnitId ?? null;
    if (targetId == null) return;
    const target = this.ctx.getUnit(targetId);
    if (!target || target.hp <= 0 || target.team === unit.team) return;
    if (this.ctx.isUnitDeploying(target)) return;
    if (target.stats.isBuilding) return; // gap-close onto troops only
    if (AbilityAreaQuery.isUntargetable(target)) return;
    if (!this.ctx.canUnitHitCandidate(unit, { unit: target })) return;

    const targetPos = this.ctx.getUnitQueryPosition(target);
    const distSq = this.ctx.distanceSquaredUnitToCell(unit, targetPos);
    const minCells = Math.max(0, dash.minCells);
    const maxCells = Math.max(minCells, dash.maxCells);
    if (distSq < minCells * minCells || distSq > maxCells * maxCells) return;

    // Land IN FRONT of the target (about attack range away along the approach
    // line) instead of on its cell, then snap to the nearest walkable cell.
    const from = this.ctx.getUnitQueryPosition(unit);
    let stopX = targetPos.x;
    let stopY = targetPos.y;
    const apX = targetPos.x - from.x;
    const apY = targetPos.y - from.y;
    const apLen = Math.hypot(apX, apY);
    if (apLen > 1e-4) {
      const standoff = Math.min(apLen - 0.1, Math.max(0.9, unit.stats.attackRangeCells));
      stopX = targetPos.x - (apX / apLen) * standoff;
      stopY = targetPos.y - (apY / apLen) * standoff;
    }
    const landing = AbilityAreaQuery.snapToWalkable(
      { x: Math.round(stopX), y: Math.round(stopY) },
      this.deps.mapWidth,
      this.deps.mapHeight,
      (c) => this.deps.isWalkableCell(c),
    );

    // Integer-tick timeline: a 0 windup stays 0, the leap is >= 1 tick.
    const windupTicks = secondsToTicks(dash.windupSeconds, this.ctx.tickRate, 0);
    const leapTicks = secondsToTicks(dash.durationSeconds, this.ctx.tickRate, 1);
    const windupEndTick = currentTick + windupTicks;

    const state = abilityStateOf(unit);
    state.dash = {
      phase: windupTicks > 0 ? DashPhase.Windup : DashPhase.Leap,
      targetUnitId: target.id,
      startTick: currentTick,
      windupEndTick,
      endTick: windupEndTick + leapTicks,
      fromX: from.x,
      fromY: from.y,
      toCellX: landing.x,
      toCellY: landing.y,
    };

    // The dash owns the unit now: drop combat/engage state.
    if (unit.attackPhase !== AttackPhase.Idle) {
      this.deps.attacks.cancelOngoingSwing(unit, "target_lost");
    }
    unit.targetUnitId = null;
    unit.targetTowerId = null;
    unit.engageTargetUnitId = null;
    unit.engageTargetTowerId = null;
    unit.engageUntilTick = undefined;
    unit.state = UnitState.Walking;
    unit.abilityMotionLock = true;

    this.ctx.emitEvent("unit_dash_start", {
      unitRuntimeId: unit.id,
      unitId: unit.unitId,
      team: unit.team,
      targetUnitId: target.id,
      cellX: landing.x,
      cellY: landing.y,
      windupEndTick,
      endTick: state.dash.endTick,
      tick: currentTick,
    });

    // A zero-windup dash applies its leap i-frames on this same tick.
    this.advance(unit, currentTick);
  }

  private advance(unit: UnitRuntime, currentTick: number): void {
    const flight = unit.abilityState!.dash!;
    const dash = unit.stats.abilities?.dash;

    if (!dash || unit.hp <= 0 || unit.state === UnitState.Dead) {
      this.end(unit, false);
      return;
    }
    // Zap/Freeze during the windup cancels (the leap is protected by i-frames).
    if ((unit.stunRemaining ?? 0) > 0) {
      this.end(unit, false);
      return;
    }

    unit.abilityMotionLock = true;

    // WINDUP: hold at the start position, no i-frames.
    if (currentTick < flight.windupEndTick) {
      flight.phase = DashPhase.Windup;
      unit.position = { x: flight.fromX, y: flight.fromY };
      return;
    }

    // LEAP: i-frames re-asserted every tick for the rest of the leap (+1 tick
    // so the status-slot decay never opens a gap before the next re-assert;
    // arrival clears them explicitly).
    flight.phase = DashPhase.Leap;
    const leapLeftSeconds = (Math.max(0, flight.endTick - currentTick) + 1) / this.ctx.tickRate;
    if (dash.invulnerableDuringDash) {
      unit.invulnerableRemaining = Math.max(unit.invulnerableRemaining ?? 0, leapLeftSeconds);
    }
    if (dash.untargetableDuringDash) {
      unit.untargetableRemaining = Math.max(unit.untargetableRemaining ?? 0, leapLeftSeconds);
    }

    const span = Math.max(1, flight.endTick - flight.windupEndTick);
    const t = Math.min(1, (currentTick - flight.windupEndTick) / span);
    unit.position = {
      x: flight.fromX + (flight.toCellX - flight.fromX) * t,
      y: flight.fromY + (flight.toCellY - flight.fromY) * t,
    };

    if (currentTick < flight.endTick) return;

    // ARRIVAL.
    unit.cell = { x: flight.toCellX, y: flight.toCellY };
    unit.position = { x: flight.toCellX, y: flight.toCellY };
    this.deps.invalidateUnitSpatialIndex();
    this.ctx.markOccupancyDirty();

    const target = this.ctx.getUnit(flight.targetUnitId);
    const targetAlive =
      !!target &&
      target.hp > 0 &&
      target.team !== unit.team &&
      !this.ctx.isUnitDeploying(target);
    if (targetAlive && dash.damageMultiplier > 0) {
      const bonus = Math.max(0, unit.stats.damagePerHit) * dash.damageMultiplier;
      this.deps.damage.applyToUnit(target!, bonus, { attacker: unit, kind: "attack" });
      this.ctx.emitEvent("unit_dash_hit", {
        unitRuntimeId: unit.id,
        unitId: unit.unitId,
        team: unit.team,
        targetUnitId: target!.id,
        cellX: target!.cell.x,
        cellY: target!.cell.y,
        damage: bonus,
        tick: currentTick,
      });
    }

    this.end(unit, true);
  }

  /** Ends a dash: clears flight + i-frames, starts the cooldown, forces a repath. */
  private end(unit: UnitRuntime, arrived: boolean): void {
    const state = abilityStateOf(unit);
    const dash = unit.stats.abilities?.dash;
    const wasLeaping = state.dash?.phase === DashPhase.Leap;
    state.dash = null;
    state.dashCooldownRemaining = dash ? Math.max(0, dash.cooldownSeconds) : 0;

    unit.abilityMotionLock = false;
    if (wasLeaping || arrived) {
      unit.invulnerableRemaining = 0;
      unit.untargetableRemaining = 0;
    }

    unit.forceRepath = true;
    unit.lastRepathTick = undefined;
    unit.path = [];
    unit.pathSegmentIndex = 0;
    unit.pathSegmentProgress = 0;
    unit.pathSegmentLengths = [];
    if (unit.state !== UnitState.Dead && unit.hp > 0) unit.state = UnitState.Walking;
  }
}
