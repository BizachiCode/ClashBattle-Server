// src/modules/DTOs/MapGridDTO.ts

/**
 * Shared alphabet used by Unity and the backend to encode compact grid data.
 * Decoding rule: indexOf(char) => integer value.
 */
export const GRID_ENCODING_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

/**
 * Grid cell category values mirrored from the C# enum PlacementGrid.GridCellCategory.
 * Numeric values must remain in sync with the Unity client.
 */
export enum GridCellCategory {
  None = 0,

  // Base placement areas.
  TeamABase = 1,
  TeamBBase = 2,

  // Neutral bridge cells: walkable but not placeable.
  Neutral = 3,

  // Hard blocked cells: no walking, no placement.
  Blocked = 10,

  // Unlock zones near Team A side.
  UnlockForTeamA_Left = 20,
  UnlockForTeamA_Right = 21,

  // Unlock zones near Team B side.
  UnlockForTeamB_Left = 22,
  UnlockForTeamB_Right = 23,

  // Tower cells for Team A.
  TeamATowerPrincessLeft = 30,
  TeamATowerPrincessRight = 31,
  TeamATowerKing = 32,

  // Tower cells for Team B.
  TeamBTowerPrincessLeft = 33,
  TeamBTowerPrincessRight = 34,
  TeamBTowerKing = 35,
}

/**
 * Team identifier used by grid/tower helpers.
 */
export type GridTeam = "TeamA" | "TeamB";

/**
 * @summary Grid coordinate structure used by grid stores and battle modules.
 * This is intentionally minimal and serializable.
 */
export interface GridCoord {
  x: number;
  y: number;
}

/**
 * Tower kind (matches the Unity grid design).
 */
export enum TowerKind {
  King = "King",
  PrincessLeft = "PrincessLeft",
  PrincessRight = "PrincessRight",
}

/**
 * Single tower metadata extracted from the grid.
 */
export interface TowerInfo {
  category: GridCellCategory;
  team: GridTeam;
  kind: TowerKind;
  column: number;
  row: number;
}

/**
 * JSON payload as exported by Unity (maps_grid.json).
 */
export interface GridMapConfig {
  /** Unity scene name of this arena (e.g. "Arena_1"). */
  sceneName: string;

  /** Number of columns (expected 20 in Clash-style arenas). */
  columns: number;

  /** Number of rows (expected 48 in Clash-style arenas). */
  rows: number;

  /**
   * Encoded grid categories as a compact string.
   * Length = columns * rows.
   */
  cells: string;

  /**
   * Number of manually painted lanes supported by this map (1..16).
   * Optional for backward compatibility.
   */
  manualLaneCount?: number;

  /**
   * Team A lane masks encoded as 3 chars per cell (6-bit chunks).
   * Length = (columns * rows) * 3.
   * Optional for backward compatibility.
   */
  lanesA?: string;

  /**
   * Team B lane masks encoded as 3 chars per cell (6-bit chunks).
   * Length = (columns * rows) * 3.
   * Optional for backward compatibility.
   */
  lanesB?: string;
}

/**
 * Root payload for maps_grid.json.
 */
export interface GridMapsConfig {
  maps: GridMapConfig[];
}

/**
 * Internal decoded representation used by the backend at runtime.
 */
export interface DecodedGridMap {
  sceneName: string;
  columns: number;
  rows: number;

  /** Original encoded category string (debug purposes). */
  encodedCells: string;

  /** Decoded categories in row-major order (Uint8 for compactness). */
  cells: Uint8Array;

  /** Precomputed list of tower cells with team + kind + coordinates. */
  towers: TowerInfo[];

  /**
   * How many lanes exist for manual painting (1..16).
   * Server logic may ignore higher bits above this count.
   */
  manualLaneCount: number;

  /**
   * Per-cell lane membership masks for each team (bitset: up to 16 lanes).
   * laneMaskA[i] -> which lanes cell i belongs to for Team A perspective.
   * laneMaskB[i] -> which lanes cell i belongs to for Team B perspective.
   */
  laneMaskA: Uint16Array;
  laneMaskB: Uint16Array;

  /**
   * @summary Decoded manual lane cell lists per lane id.
   * @remarks
   * - manualLaneCellsA[laneId] contains all cells that belong to that lane for Team A.
   * - manualLaneCellsB[laneId] contains all cells that belong to that lane for Team B.
   * - Lane ids are 0-based (bit 0 => lane 0).
   * - Order is deterministic (row-major scan).
   */
  manualLaneCellsA: GridCoord[][];
  manualLaneCellsB: GridCoord[][];
}

/**
 * Returns true if the category represents a tower cell.
 */
export function isTowerCategory(category: GridCellCategory): boolean {
  switch (category) {
    case GridCellCategory.TeamATowerPrincessLeft:
    case GridCellCategory.TeamATowerPrincessRight:
    case GridCellCategory.TeamATowerKing:
    case GridCellCategory.TeamBTowerPrincessLeft:
    case GridCellCategory.TeamBTowerPrincessRight:
    case GridCellCategory.TeamBTowerKing:
      return true;
    default:
      return false;
  }
}

/**
 * Maps a tower category to (team, kind).
 * Returns null when the category is not a tower.
 */
export function getTowerInfoFromCategory(
  category: GridCellCategory,
): { team: GridTeam; kind: TowerKind } | null {
  switch (category) {
    case GridCellCategory.TeamATowerPrincessLeft:
      return { team: "TeamA", kind: TowerKind.PrincessLeft };
    case GridCellCategory.TeamATowerPrincessRight:
      return { team: "TeamA", kind: TowerKind.PrincessRight };
    case GridCellCategory.TeamATowerKing:
      return { team: "TeamA", kind: TowerKind.King };

    case GridCellCategory.TeamBTowerPrincessLeft:
      return { team: "TeamB", kind: TowerKind.PrincessLeft };
    case GridCellCategory.TeamBTowerPrincessRight:
      return { team: "TeamB", kind: TowerKind.PrincessRight };
    case GridCellCategory.TeamBTowerKing:
      return { team: "TeamB", kind: TowerKind.King };

    default:
      return null;
  }
}
