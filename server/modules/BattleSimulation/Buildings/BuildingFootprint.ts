// src/modules/BattleSimulation/Buildings/BuildingFootprint.ts
//
// MULTI-CELL BUILDINGS: which cells a building covers and how the rest of the
// simulation measures distance to it.
//
// Geometry (shared with the client's offline mirror,
// Offline/Buildings/OfflineBuildingFootprint.cs, and the death-spawn ring):
// the box is ANCHORED on the deploy cell; odd sizes are centered on it, even
// sizes grow towards +x/+y (2×2 = anchor, +x, +y, +xy). Cells outside the grid
// are DROPPED (clamping would duplicate a cell).
//
// How a footprint takes part in the fight:
//  - the body's continuous `position` is the footprint CENTER (the building
//    shoots from its middle and the client draws it centered for free, both
//    backends replicate `position` as posXCells/posYCells);
//  - attackers aim at the footprint cell NEAREST to them ({@link aimCellOf}),
//    so a melee troop on the far side of a 2×2 is in range, and crown towers
//    measure to the nearest cell too ({@link distanceSquaredToTower});
//  - every cell is occupied for ground pathing (UnitMovementSimulator
//    occupancy + avoid cells), so troops walk around the building;
//  - the spatial index still buckets the body on its anchor, so radius
//    queries are padded by the largest footprint reach in play.
//
// Pure geometry over integer cells; no PRNG, no clock -> deterministic.

import {
  GridCoord,
  TowerRuntime,
  UnitRuntime,
  UnitRuntimeStats,
} from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";

/** Footprint size (cells) of a unit's stats. Troops and plain buildings are 1×1. */
export function footprintSizeOf(stats: UnitRuntimeStats): { width: number; height: number } {
  const rules = stats.buildingRules;
  if (!stats.isBuilding || !rules) return { width: 1, height: 1 };
  return {
    width: Math.max(1, Math.round(rules.footprintWidth || 1)),
    height: Math.max(1, Math.round(rules.footprintHeight || 1)),
  };
}

/** True when the stats describe a building covering more than one cell. */
export function isMultiCellBuilding(stats: UnitRuntimeStats): boolean {
  const size = footprintSizeOf(stats);
  return size.width > 1 || size.height > 1;
}

/** Every in-grid cell of a w×h box anchored on `anchor` (row-major, deterministic). */
export function getFootprintCells(
  anchor: GridCoord,
  width: number,
  height: number,
  columns: number,
  rows: number,
): GridCoord[] {
  const w = Math.max(1, Math.round(width || 1));
  const h = Math.max(1, Math.round(height || 1));
  const startX = (anchor.x | 0) - Math.floor((w - 1) / 2);
  const startY = (anchor.y | 0) - Math.floor((h - 1) / 2);

  const cells: GridCoord[] = [];
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const x = startX + dx;
      const y = startY + dy;
      if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
      cells.push({ x, y });
    }
  }
  return cells;
}

/** Center of the w×h box (x.5 on even sides). */
export function footprintCenter(
  anchor: GridCoord,
  width: number,
  height: number,
): { x: number; y: number } {
  const w = Math.max(1, Math.round(width || 1));
  const h = Math.max(1, Math.round(height || 1));
  return {
    x: (anchor.x | 0) - Math.floor((w - 1) / 2) + (w - 1) / 2,
    y: (anchor.y | 0) - Math.floor((h - 1) / 2) + (h - 1) / 2,
  };
}

/**
 * Farthest a footprint cell can sit from its anchor (Chebyshev, cells): the
 * padding radius queries need because the spatial index buckets the body on
 * its anchor. 1×1 = 0, 2×2 / 3×3 = 1, 4×4 = 2.
 */
export function footprintReach(width: number, height: number): number {
  const side = Math.max(1, Math.round(Math.max(width || 1, height || 1)));
  return Math.ceil((side - 1) / 2);
}

/**
 * Called once when a building spawns. Multi-cell bodies get their cell list
 * and their continuous position moved to the footprint center. Returns the
 * footprint reach (0 for one-cell bodies).
 */
export function attachFootprint(unit: UnitRuntime, columns: number, rows: number): number {
  const { width, height } = footprintSizeOf(unit.stats);
  if (width <= 1 && height <= 1) {
    unit.footprintCells = null;
    return 0;
  }

  unit.footprintCells = getFootprintCells(unit.cell, width, height, columns, rows);
  const center = footprintCenter(unit.cell, width, height);
  unit.position = { x: center.x, y: center.y };
  return footprintReach(width, height);
}

/**
 * The cell an attacker standing at `from` aims at on `target`: the footprint
 * cell closest to it for a multi-cell building (ties -> lower y, then lower x),
 * the target's own cell otherwise.
 */
export function aimCellOf(target: UnitRuntime, from: { x: number; y: number }): GridCoord {
  const cells = target.footprintCells;
  if (!cells || cells.length <= 1) return target.cell;

  let best = cells[0];
  let bestDist = distanceSquared(from, best);
  for (let i = 1; i < cells.length; i++) {
    const c = cells[i];
    const d = distanceSquared(from, c);
    if (d < bestDist || (d === bestDist && (c.y < best.y || (c.y === best.y && c.x < best.x)))) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

/** Cells a body blocks for ground pathing: its footprint, or its own cell. */
export function occupiedCellsOf(unit: UnitRuntime): GridCoord[] {
  const cells = unit.footprintCells;
  return cells && cells.length > 0 ? cells : [unit.cell];
}

/**
 * Squared distance from a crown tower's footprint to `unit`: to the nearest
 * footprint cell of a multi-cell building, to the body's position otherwise
 * (the metric TowerCombatSystem always used).
 */
export function distanceSquaredToTower(
  ctx: BattleSimulationContext,
  unit: UnitRuntime,
  tower: TowerRuntime,
): number {
  const cells = unit.footprintCells;
  if (!cells || cells.length <= 1) {
    return ctx.distanceSquaredToTowerFootprint(ctx.getUnitQueryPosition(unit), tower);
  }
  let best = Number.POSITIVE_INFINITY;
  for (const cell of cells) {
    const d = ctx.distanceSquaredToTowerFootprint(cell, tower);
    if (d < best) best = d;
  }
  return best;
}

function distanceSquared(a: { x: number; y: number }, b: GridCoord): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}
