// src/modules/BattleSimulation/Abilities/AbilityAreaQuery.ts

import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import {
  BattleTeam,
  GridCoord,
  TowerRuntime,
  UnitRuntime,
} from "../Session/BattleTypes.js";

/**
 * @summary Shared area queries for the ability modules (blasts, zaps, heals).
 *
 * Every blast in Abilities/ goes through these helpers so the covered area is
 * identical everywhere: a circle around `center` tested against each unit's
 * CONTINUOUS position (the same point targeting/combat and area spells use),
 * towers tested against their footprint. Iteration order is deterministic:
 * enemies come from the sim's spatial index (row-major cells, then insertion
 * order inside a cell); allies and towers use Map insertion order.
 *
 * Units that are dead, still deploying or under ability i-frames
 * (`invulnerableRemaining`) are skipped - i-frames make a unit immune to
 * damage AND to the status effects blasts apply.
 */
export class AbilityAreaQuery {
  constructor(private readonly ctx: BattleSimulationContext) {}

  /** True when `unit` is under ability i-frames (immune to damage/status/CC). */
  static isInvulnerable(unit: UnitRuntime): boolean {
    return (unit.invulnerableRemaining ?? 0) > 0;
  }

  /** True when enemies cannot pick `unit` as a target right now. */
  static isUntargetable(unit: UnitRuntime): boolean {
    return (unit.untargetableRemaining ?? 0) > 0;
  }

  /** Visits every live enemy UNIT of `team` inside the blast circle. */
  forEachEnemyUnitInBlast(
    team: BattleTeam,
    center: { x: number; y: number },
    radiusCells: number,
    visitor: (enemy: UnitRuntime) => void,
  ): void {
    if (radiusCells <= 0) return;
    const radiusSq = radiusCells * radiusCells;
    // The spatial index buckets by integer cell; +1 covers bodies whose
    // continuous position sits inside the circle while their cell does not.
    const queryCell: GridCoord = { x: Math.round(center.x), y: Math.round(center.y) };
    // Collect first, visit after the spatial query ended: visitors mutate the
    // world (damage, knockback, stun) and must never run inside the index walk.
    const victims: UnitRuntime[] = [];
    this.ctx.forEachEnemyUnitInRadius(team, queryCell, radiusCells + 1, (enemy) => {
      if (!this.isAffectable(enemy)) return;
      if (this.distanceSq(enemy, center) > radiusSq) return;
      victims.push(enemy);
    });
    for (const enemy of victims) visitor(enemy);
  }

  /** Visits every live ally UNIT of `team` inside the blast circle (Map insertion order). */
  forEachAllyUnitInBlast(
    team: BattleTeam,
    center: { x: number; y: number },
    radiusCells: number,
    visitor: (ally: UnitRuntime) => void,
  ): void {
    if (radiusCells <= 0) return;
    const radiusSq = radiusCells * radiusCells;
    for (const unit of this.ctx.units.values()) {
      if (unit.team !== team) continue;
      if (!this.isAffectable(unit)) continue;
      if (this.distanceSq(unit, center) > radiusSq) continue;
      visitor(unit);
    }
  }

  /** Visits every live enemy TOWER of `team` whose footprint touches the blast circle. */
  forEachEnemyTowerInBlast(
    team: BattleTeam,
    center: { x: number; y: number },
    radiusCells: number,
    visitor: (tower: TowerRuntime) => void,
  ): void {
    if (radiusCells <= 0) return;
    const radiusSq = radiusCells * radiusCells;
    for (const tower of this.ctx.towers.values()) {
      if (tower.team === team || !tower.alive || tower.hp <= 0) continue;
      if (this.ctx.distanceSquaredToTowerFootprint(center, tower) > radiusSq) continue;
      visitor(tower);
    }
  }

  /** Counts enemy units + towers a blast at `center` would hit (spirit aim scoring). */
  countEnemiesInBlast(team: BattleTeam, center: GridCoord, radiusCells: number): number {
    let score = 0;
    const radiusSq = radiusCells * radiusCells;
    this.ctx.forEachEnemyUnitInRadius(team, center, radiusCells + 1, (enemy) => {
      if (!this.isAffectable(enemy)) return;
      if (this.distanceSq(enemy, center) > radiusSq) return;
      score++;
    });
    this.forEachEnemyTowerInBlast(team, center, radiusCells, () => {
      score++;
    });
    return score;
  }

  /**
   * Nearest walkable cell to `cell` (spiral search, deterministic ring order).
   * Falls back to the clamped input when nothing walkable is found nearby.
   */
  static snapToWalkable(
    cell: GridCoord,
    width: number,
    height: number,
    isWalkable: (c: GridCoord) => boolean,
  ): GridCoord {
    const clamp = (c: GridCoord): GridCoord => ({
      x: Math.min(Math.max(0, c.x), Math.max(0, width - 1)),
      y: Math.min(Math.max(0, c.y), Math.max(0, height - 1)),
    });
    const origin = clamp(cell);
    if (isWalkable(origin)) return origin;

    const maxRadius = Math.min(6, Math.max(width, height));
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const c = { x: origin.x + dx, y: origin.y + dy };
          if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
          if (isWalkable(c)) return c;
        }
      }
    }
    return origin;
  }

  private isAffectable(unit: UnitRuntime): boolean {
    if (unit.hp <= 0) return false;
    if (this.ctx.isUnitDeploying(unit)) return false;
    if (AbilityAreaQuery.isInvulnerable(unit)) return false;
    return true;
  }

  private distanceSq(unit: UnitRuntime, center: { x: number; y: number }): number {
    const pos = this.ctx.getUnitQueryPosition(unit);
    const dx = pos.x - center.x;
    const dy = pos.y - center.y;
    return dx * dx + dy * dy;
  }
}
