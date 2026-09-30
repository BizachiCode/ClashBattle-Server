// src/modules/Store/MapGridStore.ts

import fs from "fs";
import path from "path";
import {
  GRID_ENCODING_ALPHABET,
  GridMapsConfig,
  GridMapConfig,
  DecodedGridMap,
  GridCellCategory,
  TowerInfo,
  GridCoord,
  getTowerInfoFromCategory,
} from "../DTOs/MapGridDTO.js";

/**
 * @summary MapGridStore
 * Loads and decodes maps_grid.json exported by Unity.
 *
 * @remarks
 * Runtime representation:
 * - categories are decoded into Uint8Array for fast access
 * - lane masks are decoded into Uint16Array (bitset up to 16 lanes per cell)
 * - manual lane cell lists are precomputed per lane id for each team (A and B)
 * - tower metadata is precomputed from category map
 */
export class MapGridStore {
  /** Internal lookup: key = normalized sceneName (trim + lower-case). */
  private static mapsBySceneName = new Map<string, DecodedGridMap>();

  /** Lane encoding uses 3 chars per cell (6-bit chunks). */
  private static readonly LANE_CHARS_PER_CELL = 3;

  /**
   * @summary Loads maps_grid.json from the given base directory (Data folder).
   * @param baseDir Data folder base directory.
   */
  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "maps_grid.json");

    console.log(`[MapGridStore] Loading maps from: ${filePath}`);

    if (!fs.existsSync(filePath)) {
      console.warn("[MapGridStore] maps_grid.json not found in Data directory.");
      this.mapsBySceneName.clear();
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw) as GridMapsConfig;

      this.mapsBySceneName.clear();

      const maps = parsed?.maps ?? [];
      for (const map of maps) {
        const decoded = this.decodeMap(map);
        const key = decoded.sceneName.trim().toLowerCase();

        if (this.mapsBySceneName.has(key)) {
          console.warn(
            `[MapGridStore] Duplicate sceneName detected in maps_grid.json: '${decoded.sceneName}'. Overriding previous entry.`,
          );
        }

        this.mapsBySceneName.set(key, decoded);
      }

      const sceneNames = Array.from(
        new Set(Array.from(this.mapsBySceneName.values()).map((m) => m.sceneName)),
      );

      console.log(
        `[MapGridStore] Loaded ${this.mapsBySceneName.size} grid map(s). ` +
          `Scene names: ${sceneNames.join(", ")}`,
      );
    } catch (error) {
      console.error("[MapGridStore] Failed to parse maps_grid.json", error);
      this.mapsBySceneName.clear();
    }
  }

  /** @summary Returns all decoded grid maps. */
  static getAll(): DecodedGridMap[] {
    return Array.from(this.mapsBySceneName.values());
  }

  /**
   * @summary Finds a grid map by its scene name (case-insensitive and trim-safe).
   * @param sceneName Unity scene name.
   */
  static findBySceneName(sceneName: string): DecodedGridMap | undefined {
    if (!sceneName) {
      console.warn("[MapGridStore] findBySceneName called with empty sceneName.");
      return undefined;
    }

    const key = sceneName.trim().toLowerCase();
    const map = this.mapsBySceneName.get(key);

    if (!map) {
      const available = Array.from(this.mapsBySceneName.values()).map((m) => m.sceneName);
      console.error(
        `[MapGridStore] Grid map NOT found for sceneName='${sceneName}'. ` +
          `Available scene names: ${available.join(", ")}`,
      );
    }

    return map;
  }

  /**
   * @summary Returns the category value at (column, row).
   * @remarks Out-of-range indices return GridCellCategory.None.
   */
  static getCategoryAt(map: DecodedGridMap, column: number, row: number): GridCellCategory {
    if (column < 0 || column >= map.columns || row < 0 || row >= map.rows) {
      return GridCellCategory.None;
    }

    const index = row * map.columns + column;
    const value = map.cells[index] ?? 0;
    return value as GridCellCategory;
  }

  /**
   * @summary Returns the decoded lane mask at (column, row) for Team A.
   * @remarks Out-of-range indices return 0.
   */
  static getLaneMaskAAt(map: DecodedGridMap, column: number, row: number): number {
    if (column < 0 || column >= map.columns || row < 0 || row >= map.rows) {
      return 0;
    }
    const index = row * map.columns + column;
    return map.laneMaskA[index] ?? 0;
  }

  /**
   * @summary Returns the decoded lane mask at (column, row) for Team B.
   * @remarks Out-of-range indices return 0.
   */
  static getLaneMaskBAt(map: DecodedGridMap, column: number, row: number): number {
    if (column < 0 || column >= map.columns || row < 0 || row >= map.rows) {
      return 0;
    }
    const index = row * map.columns + column;
    return map.laneMaskB[index] ?? 0;
  }

  /**
   * @summary Returns manual lane cells for Team A by lane id.
   * @param map Decoded map.
   * @param laneId 0-based lane id.
   */
  static getManualLaneCellsA(map: DecodedGridMap, laneId: number): GridCoord[] {
    if (!Number.isFinite(laneId)) return [];
    if (laneId < 0 || laneId >= map.manualLaneCount) return [];
    return map.manualLaneCellsA[laneId] ?? [];
  }

  /**
   * @summary Returns manual lane cells for Team B by lane id.
   * @param map Decoded map.
   * @param laneId 0-based lane id.
   */
  static getManualLaneCellsB(map: DecodedGridMap, laneId: number): GridCoord[] {
    if (!Number.isFinite(laneId)) return [];
    if (laneId < 0 || laneId >= map.manualLaneCount) return [];
    return map.manualLaneCellsB[laneId] ?? [];
  }

  /**
   * @summary Returns true if the map contains manual lane data (A or B).
   * @remarks
   * This is useful to decide whether to use manual-lane logic or fallback to legacy lane building.
   */
  static hasManualLanes(map: DecodedGridMap): boolean {
    const a = map.manualLaneCellsA?.some((l) => l && l.length > 0) ?? false;
    const b = map.manualLaneCellsB?.some((l) => l && l.length > 0) ?? false;
    return a || b;
  }

  /**
   * @summary Internal helper to decode a single map from its JSON representation.
   * Executed only once at startup when loading Data.
   */
  private static decodeMap(map: GridMapConfig): DecodedGridMap {
    const columns = map.columns;
    const rows = map.rows;
    const totalCells = columns * rows;

    const encodedCells = map.cells ?? "";
    if (encodedCells.length !== totalCells) {
      console.warn(
        `[MapGridStore] Scene '${map.sceneName}' encoded cells length (${encodedCells.length}) ` +
          `does not match expected cell count (${totalCells}).`,
      );
    }

    const cells = new Uint8Array(totalCells);
    const towers: TowerInfo[] = [];

    const lengthToDecode = Math.min(totalCells, encodedCells.length);

    for (let i = 0; i < lengthToDecode; i++) {
      const ch = encodedCells[i];
      const categoryValue = this.decodeAlphabetChar(ch);
      cells[i] = categoryValue;

      const category = categoryValue as GridCellCategory;
      const info = getTowerInfoFromCategory(category);
      if (info) {
        const row = Math.floor(i / columns);
        const column = i % columns;

        towers.push({
          category,
          team: info.team,
          kind: info.kind,
          column,
          row,
        });
      }
    }

    const manualLaneCount = this.clampInt(map.manualLaneCount ?? 1, 1, 16);

    const laneMaskA = new Uint16Array(totalCells);
    const laneMaskB = new Uint16Array(totalCells);

    this.decodeLaneMaskString(map.lanesA ?? "", laneMaskA, totalCells, manualLaneCount, map.sceneName, "A");
    this.decodeLaneMaskString(map.lanesB ?? "", laneMaskB, totalCells, manualLaneCount, map.sceneName, "B");

    const manualLaneCellsA = this.buildManualLaneCells(laneMaskA, columns, rows, manualLaneCount);
    const manualLaneCellsB = this.buildManualLaneCells(laneMaskB, columns, rows, manualLaneCount);

    return {
      sceneName: map.sceneName,
      columns,
      rows,
      encodedCells,
      cells,
      towers,
      manualLaneCount,
      laneMaskA,
      laneMaskB,
      manualLaneCellsA,
      manualLaneCellsB,
    };
  }

  /**
   * @summary Decodes a single alphabet character into its integer value.
   * @remarks Unknown characters fall back to 0.
   */
  private static decodeAlphabetChar(char: string): number {
    const index = GRID_ENCODING_ALPHABET.indexOf(char);
    if (index < 0) {
      console.warn(`[MapGridStore] Unknown grid encoding char '${char}'. Falling back to 0.`);
      return 0;
    }
    return index;
  }

  /**
   * @summary Decodes lane masks from an encoded string into a Uint16Array.
   * @remarks
   * Encoding: 3 chars per cell, each char is a 6-bit chunk.
   * mask = c0 | (c1 << 6) | (c2 << 12)
   *
   * Bits above manualLaneCount are cleared to avoid accidental garbage.
   */
  private static decodeLaneMaskString(
    encoded: string,
    target: Uint16Array,
    totalCells: number,
    manualLaneCount: number,
    sceneName: string,
    label: "A" | "B",
  ): void {
    const expectedLength = totalCells * this.LANE_CHARS_PER_CELL;

    if (!encoded || encoded.length === 0) {
      console.warn(
        `[MapGridStore] Scene '${sceneName}' has no lanes${label} data. Lane masks will remain empty (all zeros).`,
      );
      return;
    }

    if (encoded.length !== expectedLength) {
      console.warn(
        `[MapGridStore] Scene '${sceneName}' lanes${label} length (${encoded.length}) ` +
          `does not match expected (${expectedLength}). Will decode what is available.`,
      );
    }

    const maxCellsToDecode = Math.min(
      totalCells,
      Math.floor(encoded.length / this.LANE_CHARS_PER_CELL),
    );

    const laneBitLimit =
      manualLaneCount >= 16 ? 0xffff : ((1 << manualLaneCount) - 1) & 0xffff;

    for (let i = 0; i < maxCellsToDecode; i++) {
      const off = i * this.LANE_CHARS_PER_CELL;

      const c0 = this.decodeAlphabetChar(encoded[off + 0]);
      const c1 = this.decodeAlphabetChar(encoded[off + 1]);
      const c2 = this.decodeAlphabetChar(encoded[off + 2]);

      const mask = ((c0 | (c1 << 6) | (c2 << 12)) & 0xffff) & laneBitLimit;
      target[i] = mask;
    }
  }

  /**
   * @summary Builds per-lane cell lists from a lane mask array.
   * @remarks
   * The resulting order is deterministic because we scan row-major (same as Unity export).
   */
  private static buildManualLaneCells(
    masks: Uint16Array,
    columns: number,
    rows: number,
    manualLaneCount: number,
  ): GridCoord[][] {
    const lanes: GridCoord[][] = new Array(manualLaneCount)
      .fill(null)
      .map((): GridCoord[] => []);

    const totalCells = columns * rows;
    const laneCount = this.clampInt(manualLaneCount, 1, 16);

    for (let i = 0; i < totalCells; i++) {
      const mask = masks[i] ?? 0;
      if (!mask) continue;

      const y = Math.floor(i / columns);
      const x = i % columns;

      for (let laneId = 0; laneId < laneCount; laneId++) {
        const bit = 1 << laneId;
        if ((mask & bit) !== 0) {
          lanes[laneId].push({ x, y });
        }
      }
    }

    return lanes;
  }

  /** @summary Integer clamp utility (safe for NaN/Infinity). */
  private static clampInt(v: number, min: number, max: number): number {
    if (!Number.isFinite(v)) return min;
    return Math.max(min, Math.min(max, Math.floor(v)));
  }
}
