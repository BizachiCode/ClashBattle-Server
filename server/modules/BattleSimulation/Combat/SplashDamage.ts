// src/modules/BattleSimulation/Combat/SplashDamage.ts

import {
  BattleTeam,
  GridCoord,
  TowerRuntime,
  UnitRuntime,
  UnitTargeting,
} from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "./BattleSimulationContext.js";
import { ResolvedTarget } from "./CombatTypes.js";
import { DamageSource } from "./CombatFeedback.js";
import { DamageResolver } from "./DamageResolver.js";

/**
 * @summary Area (splash) damage for unit attacks: melee AreaSplash (Valkyrie
 * spin, Royal Ghost cleave) and the victims of a splash projectile.
 *
 * Rules (ported from the private game's fixes):
 *  - Radius is in CELLS, tested against each unit's CONTINUOUS position (the
 *    same point targeting and area spells use); towers against their
 *    footprint.
 *  - The primary target is EXCLUDED: the caller already applied the full hit
 *    to it. Counting it again made every splash attacker deal double damage
 *    to whatever it aimed at.
 *  - Air/ground gate: a splash only reaches what its attacker can target. A
 *    GroundOnly (or BuildingsOnly) attacker never clips flyers hovering over
 *    the scrum; an AirOnly one never hits ground bodies. preferredTarget stays
 *    an acquisition preference and never blocks splash damage.
 *  - Melee splash never hits crown towers (a struck tower already took the
 *    primary hit). Projectile splash does hit towers whose footprint is in
 *    range. Buildings are units and are splashed like troops.
 *  - Deploying units are immune (DamageResolver also guards it).
 */
export class SplashResolver {
  /** Reused victim buffer: damage is applied after the spatial query ends. */
  private readonly victimBuffer: UnitRuntime[] = [];

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly damage: DamageResolver,
  ) {}

  /** True when a splash from an attacker with `targeting` may damage `victim`. */
  static canSplashReach(
    targeting: UnitTargeting | null | undefined,
    victim: UnitRuntime,
  ): boolean {
    const flying = victim.stats.movement === "Flying";
    switch (targeting) {
      case "AirOnly":
        return flying;
      case "GroundOnly":
      case "BuildingsOnly":
        return !flying;
      default:
        return true;
    }
  }

  /**
   * @summary Melee AreaSplash: after the primary hit, applies `damage` to
   * every OTHER enemy unit inside the attacker's splash radius. No-op for
   * single-target or splash-less attackers.
   *
   * Center: the attacker itself when the card sets `meleeSplashAroundSelf`
   * (spin), otherwise the struck unit (or the struck tower cell).
   */
  applyMeleeSplash(attacker: UnitRuntime, primary: ResolvedTarget, damage: number): void {
    const radius = attacker.stats.splashRadiusCells ?? 0;
    if (attacker.stats.damagePattern !== "AreaSplash" || radius <= 0 || damage <= 0) return;

    const center = this.resolveMeleeCenter(attacker, primary);
    const source: DamageSource = { attacker, kind: "splash" };
    const primaryUnitId = primary.unitId ?? null;

    const victims = this.victimBuffer;
    victims.length = 0;
    this.forEachUnitVictim(
      attacker.team,
      center,
      radius,
      attacker.stats.targeting,
      primaryUnitId,
      (victim) => {
        victims.push(victim);
      },
    );

    for (const victim of victims) {
      this.damage.applyToUnit(victim, damage, source);
    }
    victims.length = 0;
  }

  /**
   * @summary Visits the splash victims of a projectile impact: enemy units in
   * range (air/ground gated) and enemy towers whose footprint is in range.
   * The primary unit/tower is excluded (the caller hits it separately).
   */
  forEachProjectileVictim(
    team: BattleTeam,
    center: { x: number; y: number },
    radiusCells: number,
    shooterTargeting: UnitTargeting | null | undefined,
    primaryUnitId: number | null,
    primaryTowerId: string | null,
    onUnit: (unit: UnitRuntime) => void,
    onTower: (tower: TowerRuntime) => void,
  ): void {
    if (radiusCells <= 0) return;

    this.forEachUnitVictim(team, center, radiusCells, shooterTargeting, primaryUnitId, onUnit);

    // Towers are ground structures: only an AirOnly shooter cannot splash them.
    if (shooterTargeting === "AirOnly") return;

    const radiusSq = radiusCells * radiusCells;
    for (const tower of this.ctx.towers.values()) {
      if (tower.team === team || !tower.alive || tower.hp <= 0) continue;
      if (primaryTowerId !== null && tower.id === primaryTowerId) continue;
      if (this.ctx.distanceSquaredToTowerFootprint(center, tower) > radiusSq) continue;
      onTower(tower);
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private resolveMeleeCenter(
    attacker: UnitRuntime,
    primary: ResolvedTarget,
  ): { x: number; y: number } {
    if (attacker.stats.meleeSplashAroundSelf === true) {
      return this.ctx.getUnitQueryPosition(attacker);
    }

    if (primary.unitId !== undefined) {
      const struck = this.ctx.getUnit(primary.unitId);
      if (struck) return this.ctx.getUnitQueryPosition(struck);
    }

    return primary.cell;
  }

  private forEachUnitVictim(
    team: BattleTeam,
    center: { x: number; y: number },
    radiusCells: number,
    targeting: UnitTargeting | null | undefined,
    excludeUnitId: number | null,
    visitor: (unit: UnitRuntime) => void,
  ): void {
    const radiusSq = radiusCells * radiusCells;
    // The spatial index buckets by integer cell: query one extra cell so a
    // body whose continuous position is inside the circle is never missed.
    const queryCell: GridCoord = { x: Math.round(center.x), y: Math.round(center.y) };

    this.ctx.forEachEnemyUnitInRadius(team, queryCell, radiusCells + 1, (enemy) => {
      if (excludeUnitId !== null && enemy.id === excludeUnitId) return;
      if (enemy.hp <= 0) return;
      if (this.ctx.isUnitDeploying(enemy)) return;
      if (!SplashResolver.canSplashReach(targeting, enemy)) return;

      const pos = this.ctx.getUnitQueryPosition(enemy);
      const dx = pos.x - center.x;
      const dy = pos.y - center.y;
      if (dx * dx + dy * dy > radiusSq) return;

      visitor(enemy);
    });
  }
}
