// src/modules/BattleSimulation/Navigation/MeleeApproach.ts

import { GridCoord } from "../Session/BattleTypes.js";
import { BATTLE_TUNING_DEFAULTS } from "../Session/BattleTuning.js";

export interface MeleeApproachDeps {
  /** True when the cell is on the board and walkable for this attacker's layer. */
  isWalkable(cell: GridCoord): boolean;
  /** True when SOME OTHER unit (same movement layer) occupies the cell. */
  isOccupied(cell: GridCoord): boolean;
  /**
   * GameplaySettings.meleeApproachDetourToleranceCells (Session/BattleTuning).
   * Absent = {@link FREE_CELL_DETOUR_TOLERANCE_CELLS}.
   */
  detourToleranceCells?: number;
}

/** 8 neighbors, cardinal first then diagonals (deterministic tie order). */
const NEIGHBOR_DIRS: ReadonlyArray<{ dx: number; dy: number }> = [
  { dx: 0, dy: -1 }, { dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 },
  { dx: 1, dy: -1 }, { dx: 1, dy: 1 }, { dx: -1, dy: 1 }, { dx: -1, dy: -1 },
];

/**
 * Default extra distance (in cells) a melee attacker accepts to reach a FREE
 * neighbor instead of queueing behind an ally on the nearest neighbor. Small on
 * purpose: Clash Royale melee packs in from the near side and queues; it does
 * not walk around the target to claim a distant open slot. The live value is
 * GameplaySettings.meleeApproachDetourToleranceCells (same default).
 */
export const FREE_CELL_DETOUR_TOLERANCE_CELLS = BATTLE_TUNING_DEFAULTS.meleeApproachDetourToleranceCells;

/**
 * @summary Picks the cell a melee attacker should stand in to hit a target
 * occupying `targetCell`, given where the attacker currently is.
 *
 * Anchors on the neighbor CLOSEST to the attacker and only diverts to a free
 * neighbor when that free cell is not a meaningful detour past it
 * ({@link FREE_CELL_DETOUR_TOLERANCE_CELLS}). Otherwise it returns the nearest
 * (possibly ally-occupied) neighbor, so the unit walks straight in and queues
 * behind the front ally; when the front ally dies the follower steps into the
 * freed cell. Returning the nearest FREE slot instead made surplus attackers
 * (5 allies vs 1 enemy) walk AROUND their own allies to the far side.
 *
 * @returns the chosen neighbor cell, or null when no neighbor is walkable.
 */
export function pickMeleeApproachCell(
  targetCell: GridCoord,
  attackerCell: GridCoord,
  deps: MeleeApproachDeps,
): GridCoord | null {
  let bestAny: GridCoord | null = null;
  let bestAnyDist = Number.POSITIVE_INFINITY;
  let bestFree: GridCoord | null = null;
  let bestFreeDist = Number.POSITIVE_INFINITY;

  for (const d of NEIGHBOR_DIRS) {
    const cell = { x: targetCell.x + d.dx, y: targetCell.y + d.dy };
    if (!deps.isWalkable(cell)) continue;

    const dist = Math.hypot(attackerCell.x - cell.x, attackerCell.y - cell.y);

    if (dist < bestAnyDist) {
      bestAnyDist = dist;
      bestAny = cell;
    }
    if (dist < bestFreeDist && !deps.isOccupied(cell)) {
      bestFreeDist = dist;
      bestFree = cell;
    }
  }

  // A free slot wins only when it is not a real detour past the nearest slot;
  // otherwise queue behind the nearest (front) cell.
  const tolerance = deps.detourToleranceCells ?? FREE_CELL_DETOUR_TOLERANCE_CELLS;
  if (bestFree && bestFreeDist <= bestAnyDist + tolerance) {
    return bestFree;
  }
  return bestAny;
}
