// src/modules/BattleSimulation/Spells/SpellPull.ts

import { UnitRuntime } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { spellStatusOf } from "./SpellStatusState.js";

/** What the pull needs from the simulation besides the shared context. */
export interface SpellPullDeps {
  mapWidth: number;
  mapHeight: number;
  /** Grid walkability of an in-bounds cell (the same map the knockback reads). */
  isWalkable(cellX: number, cellY: number): boolean;
  /** Call when a unit changed cell outside the movement sim. */
  invalidateUnitSpatialIndex(): void;
}

/** Length of one walkability sample along the drag (cells). */
const PULL_SAMPLE_CELLS = 0.25;

/**
 * @summary PULL of a lingering zone (`zone.pullCellsPerSecond`, a whirlpool):
 * every tick an enemy troop inside is dragged toward the zone center.
 *
 *  - Ground and air troops; buildings never move. A unit whose body is owned
 *    by an ability (dash flight, spirit leap: `abilityMotionLock`) is skipped.
 *  - Walkability like the knockback: ground troops stop before the first
 *    blocked or off-grid cell (river, tower bodies), sampled every quarter cell
 *    because one tick of drag is far shorter than the knockback's half-cell step;
 *    flyers only stay inside the grid. The drag never overshoots the center.
 *  - While pulled, the troop's own walk is HELD (`spellStatus.pullHeld`, read
 *    by UnitMovementSimulator on the next tick), otherwise the path movement
 *    would snap it back onto its route. It keeps targeting and swinging at
 *    whatever is in range. Its path is dropped, so it re-paths from where it
 *    stands once the hold ends.
 *
 * The hold flag follows SpellSlowStatus: set by the zones of tick N, read by
 * the movement of tick N+1, cleared by SpellMechanics before the next zone pass.
 * Offline mirror: Offline/Spells/OfflineSpellStatus.cs (ApplyOfflinePull).
 */
export class SpellPull {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: SpellPullDeps,
  ) {}

  /** True while a zone holds `unit`'s own walk (UnitMovementSimulator skips it). */
  static isHeld(unit: UnitRuntime): boolean {
    return unit.spellStatus?.pullHeld === true;
  }

  /** Drags `unit` up to `distanceCells` toward (`centerX`, `centerY`) and holds its walk. */
  pullToward(unit: UnitRuntime, centerX: number, centerY: number, distanceCells: number): void {
    if (unit.stats.isBuilding) return;
    if (unit.abilityMotionLock === true) return;

    spellStatusOf(unit).pullHeld = true;

    const startX = unit.position.x;
    const startY = unit.position.y;
    const dx = centerX - startX;
    const dy = centerY - startY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist <= 1e-4 || !(distanceCells > 0)) return;

    const travel = Math.min(distanceCells, dist);
    const dirX = dx / dist;
    const dirY = dy / dist;
    const flying = unit.stats.movement === "Flying";

    let bestX = startX;
    let bestY = startY;
    const samples = Math.max(1, Math.ceil(travel / PULL_SAMPLE_CELLS));
    for (let i = 1; i <= samples; i++) {
      const d = (travel * i) / samples;
      const x = startX + dirX * d;
      const y = startY + dirY * d;
      const cellX = roundHalfUp(x);
      const cellY = roundHalfUp(y);
      if (cellX < 0 || cellX >= this.deps.mapWidth || cellY < 0 || cellY >= this.deps.mapHeight) break;
      if (!flying && !this.deps.isWalkable(cellX, cellY)) break;
      bestX = x;
      bestY = y;
    }
    if (bestX === startX && bestY === startY) return;

    unit.position.x = bestX;
    unit.position.y = bestY;
    const cellX = roundHalfUp(bestX);
    const cellY = roundHalfUp(bestY);
    if (cellX !== unit.cell.x || cellY !== unit.cell.y) {
      unit.cell = { x: cellX, y: cellY };
      this.deps.invalidateUnitSpatialIndex();
      this.ctx.markOccupancyDirty();
    }

    // The old route starts where the unit no longer stands.
    unit.forceRepath = true;
    unit.path = [];
    unit.pathSegmentIndex = 0;
    unit.pathSegmentProgress = 0;
    unit.pathSegmentLengths = [];
  }
}

/** floor(v + 0.5), spelled out so the C# mirror rounds the same way. */
function roundHalfUp(v: number): number {
  return Math.floor(v + 0.5);
}
