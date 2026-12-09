// src/modules/BattleSimulation/Abilities/RageSystem.ts

import { BattleTeam, UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilitySystem, abilityStateOf, secondsToTicks } from "./AbilitySystem.js";

/** A rage zone dropped on a death cell (or by a lingering spell zone). Detached from its source. */
export interface RageZone {
  team: BattleTeam;
  x: number;
  y: number;
  radiusCells: number;
  /** Last tick the zone rages troops (inclusive). */
  endTick: number;
  moveSpeedMultiplier: number;
  attackSpeedMultiplier: number;
  lingerSeconds: number;
}

/** Strongest rage offered to one troop during the current tick. */
interface RageOffer {
  move: number;
  attack: number;
  linger: number;
}

/**
 * @summary RAGE status: a raged troop moves `moveSpeedMultiplier` times and
 * attacks `attackSpeedMultiplier` times faster (attack animation and the gap
 * between swings both shrink; read by UnitMovementSimulator and
 * AttackPhaseController through the static helpers below).
 *
 * Two sources, both from `abilities.rage` of the source unit:
 *  - AURA: while the source lives (deployed), allied TROOPS whose position is
 *    within `auraRadiusCells` of it are raged (the source itself only with
 *    `auraAffectsSelf`);
 *  - DEATH ZONE: when the source dies a zone of `deathZoneRadiusCells` stays
 *    on its death cell for `deathZoneSeconds` and rages allied troops inside
 *    (`rage_zone_spawn` event for the client ring).
 * A lingering spell zone with rage (Spells/LingeringZoneSystem) adds its own
 * zone through {@link addZone}. Buildings are never raged. A troop keeps the rage `lingerSeconds` after it
 * leaves every source. Overlapping sources do not stack: the strongest
 * multipliers of the tick win.
 *
 * OWNS `abilityState.rageRemaining / rageMoveMultiplier / rageAttackMultiplier`
 * (the status of the RAGED unit) and the zone list.
 * Phase slot: `beforeMovement` (decay, zone expiry, then this tick's sources),
 * so the multipliers apply to this tick's movement and swings. Zones are
 * dropped in `afterCleanup` and work from the next tick on.
 * Replicated as `UnitViewState.ragePhase`.
 * Determinism: integer ticks, Map insertion order, no allocation per unit
 * unless the unit is raged.
 */
export class RageSystem implements AbilitySystem {
  private readonly zones: RageZone[] = [];
  private readonly offers = new Map<UnitRuntime, RageOffer>();

  constructor(private readonly ctx: BattleSimulationContext) {}

  /** Number of live death zones (tests / debug). */
  get activeZoneCount(): number {
    return this.zones.length;
  }

  update(currentTick: number): void {
    const dt = 1 / this.ctx.tickRate;

    // 1) Decay every rage status by one fixed tick.
    for (const unit of this.ctx.units.values()) {
      const state = unit.abilityState;
      if (!state || (state.rageRemaining ?? 0) <= 0) continue;
      state.rageRemaining = Math.max(0, (state.rageRemaining ?? 0) - dt);
      if (state.rageRemaining <= 0) {
        state.rageMoveMultiplier = 1;
        state.rageAttackMultiplier = 1;
      }
    }

    // 2) Expire zones.
    for (let i = this.zones.length - 1; i >= 0; i--) {
      if (currentTick > this.zones[i].endTick) this.zones.splice(i, 1);
    }

    // 3) Sources of this tick: auras of living units, then death zones.
    this.offers.clear();
    for (const source of this.ctx.units.values()) {
      const cfg = source.stats.abilities?.rage;
      if (!cfg || !cfg.aura || cfg.auraRadiusCells <= 0) continue;
      if (source.hp <= 0 || source.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(source)) continue;

      const center = this.ctx.getUnitQueryPosition(source);
      this.offerInRadius(source.team, center.x, center.y, cfg.auraRadiusCells, {
        move: cfg.moveSpeedMultiplier,
        attack: cfg.attackSpeedMultiplier,
        linger: cfg.lingerSeconds,
      }, cfg.auraAffectsSelf ? null : source);
    }

    for (const zone of this.zones) {
      this.offerInRadius(zone.team, zone.x, zone.y, zone.radiusCells, {
        move: zone.moveSpeedMultiplier,
        attack: zone.attackSpeedMultiplier,
        linger: zone.lingerSeconds,
      }, null);
    }

    // 4) Apply: this tick's strongest source replaces the multipliers; the
    // timer keeps the longest remaining window (+1 tick so the status is live
    // for this tick's movement and swings, decayed at the next update).
    for (const [unit, offer] of this.offers) {
      const state = abilityStateOf(unit);
      state.rageMoveMultiplier = Math.max(1, offer.move);
      state.rageAttackMultiplier = Math.max(1, offer.attack);
      state.rageRemaining = Math.max(state.rageRemaining ?? 0, Math.max(0, offer.linger) + dt);
    }
    this.offers.clear();
  }

  /** Drops the death zone the tick `unit` actually dies (AbilityRegistry.afterCleanup). */
  onUnitDied(unit: UnitRuntime): void {
    const cfg = unit.stats.abilities?.rage;
    if (!cfg || !cfg.deathZone || cfg.deathZoneRadiusCells <= 0) return;

    const durationTicks = secondsToTicks(cfg.deathZoneSeconds, this.ctx.tickRate, 1);
    const zone: RageZone = {
      team: unit.team,
      x: unit.cell.x,
      y: unit.cell.y,
      radiusCells: cfg.deathZoneRadiusCells,
      endTick: this.ctx.currentTick + durationTicks,
      moveSpeedMultiplier: cfg.moveSpeedMultiplier,
      attackSpeedMultiplier: cfg.attackSpeedMultiplier,
      lingerSeconds: cfg.lingerSeconds,
    };
    this.zones.push(zone);

    this.ctx.emitEvent("rage_zone_spawn", {
      unitRuntimeId: unit.id,
      unitId: unit.unitId,
      team: unit.team,
      cellX: zone.x,
      cellY: zone.y,
      radiusCells: zone.radiusCells,
      delaySeconds: durationTicks / this.ctx.tickRate,
      endTick: zone.endTick,
      tick: this.ctx.currentTick,
    });
  }

  /**
   * Adds a zone from another source (a lingering spell zone, Spells/LingeringZoneSystem).
   * Same rules as a death zone: troops only, strongest of the tick wins. No event:
   * the spell draws its own zone on the client.
   */
  addZone(zone: RageZone): void {
    if (!(zone.radiusCells > 0)) return;
    this.zones.push({ ...zone });
  }

  /** Move-speed multiplier of `unit` this tick (1 when not raged). */
  static moveSpeedMultiplierOf(unit: UnitRuntime): number {
    const state = unit.abilityState;
    if (!state || (state.rageRemaining ?? 0) <= 0) return 1;
    return Math.max(1, state.rageMoveMultiplier ?? 1);
  }

  /** Attack-speed multiplier of `unit` this tick (1 when not raged). */
  static attackSpeedMultiplierOf(unit: UnitRuntime): number {
    const state = unit.abilityState;
    if (!state || (state.rageRemaining ?? 0) <= 0) return 1;
    return Math.max(1, state.rageAttackMultiplier ?? 1);
  }

  // -------------------------------------------------------------------------

  private offerInRadius(
    team: BattleTeam,
    cx: number,
    cy: number,
    radiusCells: number,
    offer: RageOffer,
    exclude: UnitRuntime | null,
  ): void {
    const radiusSq = radiusCells * radiusCells;
    for (const ally of this.ctx.units.values()) {
      if (ally.team !== team || ally === exclude) continue;
      if (!this.canBeRaged(ally)) continue;
      const pos = this.ctx.getUnitQueryPosition(ally);
      const dx = pos.x - cx;
      const dy = pos.y - cy;
      if (dx * dx + dy * dy > radiusSq) continue;

      const current = this.offers.get(ally);
      if (!current) {
        this.offers.set(ally, { move: offer.move, attack: offer.attack, linger: offer.linger });
      } else {
        current.move = Math.max(current.move, offer.move);
        current.attack = Math.max(current.attack, offer.attack);
        current.linger = Math.max(current.linger, offer.linger);
      }
    }
  }

  /** Live, deployed troops only (buildings are never raged). */
  private canBeRaged(unit: UnitRuntime): boolean {
    if (unit.hp <= 0 || unit.state === UnitState.Dead) return false;
    if (unit.stats.isBuilding) return false;
    return !this.ctx.isUnitDeploying(unit);
  }
}
