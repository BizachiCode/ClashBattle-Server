// src/modules/BattleSimulation/Abilities/DeathSpawnFormation.ts
//
// WHERE spawned children appear (death spawns: Golem -> Golemites, Tombstone
// -> Skeletons; summon waves: Witch -> Skeletons). Clash Royale drops them in
// a ring AROUND the body instead of piling them on its center cell: the ring
// hugs the body's half extent (footprint for buildings, body radius for
// troops), so a unit splitting in two pops its children left/right.
//
// Pure geometry, no PRNG -> deterministic and replay-safe. The sim's
// findNearestFreeCell (inside spawnUnit) still snaps every ring cell to the
// closest walkable, unoccupied tile (river, tower bodies, batch-mates).
//
// Mirrored 1:1 by the client's Offline/Abilities/DeathSpawnFormation.cs for
// the offline simulator - keep the two in step.

import { GridCoord, UnitRuntime } from "../Session/BattleTypes.js";

/** Gap between the body's edge and the ring, in cells. */
export const DEATH_SPAWN_RING_GAP_CELLS = 0.6;

/** Default half extent of a body, in cells (a one-cell troop/building). */
export const DEFAULT_BODY_HALF_EXTENT_CELLS = 0.5;

export interface DeathSpawnRing {
  /** Center of the body (may be x.5 for even footprints). */
  x: number;
  y: number;
  /** Half of the body's extent in cells. */
  halfExtent: number;
}

/**
 * Ring center + half extent for `unit`. The template has one-cell bodies, so
 * the half extent is {@link DEFAULT_BODY_HALF_EXTENT_CELLS}. Buildings with a
 * footprint (w×h cells, odd sizes centered on the anchor, even sizes growing
 * towards +x/+y) can pass `footprint` to hug it instead; when omitted, a
 * building's own footprint (buildingRules, Buildings/BuildingFootprint) is used.
 */
export function deathSpawnRing(
  unit: UnitRuntime,
  footprint?: { width: number; height: number } | null,
): DeathSpawnRing {
  const rules = unit.stats.isBuilding ? unit.stats.buildingRules : null;
  if (!footprint && rules) {
    footprint = { width: rules.footprintWidth, height: rules.footprintHeight };
  }
  if (footprint && (footprint.width > 1 || footprint.height > 1)) {
    const w = Math.max(1, Math.round(footprint.width));
    const h = Math.max(1, Math.round(footprint.height));
    const startX = (unit.cell.x | 0) - Math.floor((w - 1) / 2);
    const startY = (unit.cell.y | 0) - Math.floor((h - 1) / 2);
    return {
      x: startX + (w - 1) / 2,
      y: startY + (h - 1) / 2,
      halfExtent: Math.max(w, h) / 2,
    };
  }
  return {
    x: unit.cell.x,
    y: unit.cell.y,
    halfExtent: DEFAULT_BODY_HALF_EXTENT_CELLS,
  };
}

/**
 * The `count` cells the children are requested on, clamped to the grid.
 *
 *  - 1 child  -> the body's center cell.
 *  - 2 children -> left / right.
 *  - N >= 3 -> evenly spaced, rotated by half a step so 4 children land on
 *    the four diagonal corners.
 */
export function computeDeathSpawnCells(
  ring: DeathSpawnRing,
  count: number,
  columns: number,
  rows: number,
): GridCoord[] {
  const n = Math.max(1, Math.floor(count));
  const clampCell = (x: number, y: number): GridCoord => ({
    x: Math.min(Math.max(0, roundHalfUp(x)), Math.max(0, columns - 1)),
    y: Math.min(Math.max(0, roundHalfUp(y)), Math.max(0, rows - 1)),
  });

  if (n === 1) return [clampCell(ring.x, ring.y)];

  const radius = ring.halfExtent + DEATH_SPAWN_RING_GAP_CELLS;
  const step = (Math.PI * 2) / n;
  const start = n === 2 ? 0 : step / 2;
  const cells: GridCoord[] = [];
  for (let i = 0; i < n; i++) {
    const angle = start + i * step;
    cells.push(clampCell(ring.x + Math.cos(angle) * radius, ring.y + Math.sin(angle) * radius));
  }
  return cells;
}

/** floor(v + 0.5): what JS Math.round does, spelled out so the C# mirror matches. */
function roundHalfUp(v: number): number {
  return Math.floor(v + 0.5);
}
