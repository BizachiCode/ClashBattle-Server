// src/modules/BattleSimulation/Buildings/BuildingPlacementRules.ts

import {
  BattleMapConfig,
  BattleTeam,
  GridCoord,
  TowerUnlockState,
} from "../Session/BattleTypes.js";
import { BattleMapAdapter } from "../Navigation/BattleMapAdapter.js";
import { getFootprintCells } from "./BuildingFootprint.js";

/**
 * Outcome of a footprint placement check.
 *  - `ok`            : every covered cell is legal.
 *  - `out_of_bounds` : part of the body would hang off the grid.
 *  - `not_allowed`   : a covered cell exists but the team may not deploy on it
 *                      (river, tower body, enemy half, locked zone).
 */
export type BuildingPlacementResult = "ok" | "out_of_bounds" | "not_allowed";

/**
 * @summary STATELESS placement rules for MULTI-CELL buildings.
 *
 * Validating only the anchor (what the engine does for every card) would let
 * a 2×2 sit half in the river, half on a crown tower or half on the enemy
 * side. Every covered cell must pass the same PlacementGrid rule the anchor
 * does (BattleMapAdapter.canTeamPlaceAt). Uses the exact footprint geometry
 * the simulation spawns with (BuildingFootprint.getFootprintCells).
 *
 * Occupancy by other bodies is deliberately NOT checked: the engine never
 * checked it (not even for 1×1 troops) and the client has no reliable
 * occupancy source to mirror; a building placed over troops just makes them
 * path out of its footprint.
 *
 * Determinism: pure arithmetic over the map config.
 */
export class BuildingPlacementRules {
  static validate(
    map: BattleMapConfig,
    team: BattleTeam,
    anchor: GridCoord,
    width: number,
    height: number,
    towerState: TowerUnlockState,
  ): BuildingPlacementResult {
    const w = Math.max(1, Math.round(width || 1));
    const h = Math.max(1, Math.round(height || 1));

    // getFootprintCells DROPS off-grid cells: a short list = hanging off the arena.
    const cells = getFootprintCells(anchor, w, h, map.width, map.height);
    if (cells.length !== w * h) return "out_of_bounds";

    // Fail-safe, same as the anchor check: no categories -> cannot prove it legal.
    if (!map.categories || map.categories.length !== map.width * map.height) {
      return "not_allowed";
    }

    for (const cell of cells) {
      if (!BattleMapAdapter.canTeamPlaceAt(map, team, cell, towerState)) return "not_allowed";
    }
    return "ok";
  }
}
