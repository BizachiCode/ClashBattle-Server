/* =========================================================
 * BattleMapAdapter.ts
 * @summary
 * Converts a Unity-exported DecodedGridMap into:
 * - BattleMapConfig (static board definition with lane guidance)
 * - TowerConfig[] (deterministic ids for king/princess)
 * - GridNavMesh with Flow Fields for all tower objectives
 *
 * @remarks
 * Manual lane painting is interpreted as a soft navigation hint.
 * The navmesh still decides the final path, with a bias toward the hint.
 * ========================================================= */

import {
  DecodedGridMap,
  GridCellCategory,
  TowerInfo,
  TowerKind,
} from "../../DTOs/MapGridDTO.js";

import {
  BattleMapConfig,
  BattleTeam,
  CellKind,
  ObjectiveDistanceFieldSet,
  LanePathConfig,
  TowerConfig,
  TowerUnlockState,
} from "../Session/BattleTypes.js";

import { BattleGridRules } from "./BattleGridRules.js";
import { GridNavMesh, BattleTeamId, NavTowerKind, GridCoord } from "./GridNavMesh.js";
import { DataStore } from "../../Store/DataStore.js";

/**
 * Fallbacks used ONLY when a key is missing from the Unity-exported
 * <c>gameplay_settings.json</c> (older export / boot race). They equal the
 * GameplaySettings.cs defaults; the real values always come from Unity so
 * design can iterate on tower balance without touching the server.
 */
const TOWER_DEFAULTS = {
  hpKing: 4000,
  hpPrincess: 2500,
  dmgKing: 80,
  dmgPrincess: 50,
  rangeKing: 7.5,
  rangePrincess: 7.5,
  cooldownKing: 1.0,
  cooldownPrincess: 0.8,
  // Search radius used when a tower's preferred approach cell is blocked.
  // Pathfinding fallback - not gameplay-balance-relevant.
  kingSearchRadius: 8,
  princessSearchRadius: 10,
} as const;

function getTowerStats() {
  const gs: any = DataStore.getGameplaySettings?.();
  const pick = (value: unknown, fallback: number, min: number): number => {
    const n = Number(value);
    return value === null || value === undefined || !Number.isFinite(n) ? fallback : Math.max(min, n);
  };
  return {
    hpKing: pick(gs?.kingTowerBaseHp, TOWER_DEFAULTS.hpKing, 1),
    hpPrincess: pick(gs?.princessTowerBaseHp, TOWER_DEFAULTS.hpPrincess, 1),
    dmgKing: pick(gs?.kingTowerDamagePerShot, TOWER_DEFAULTS.dmgKing, 0),
    dmgPrincess: pick(gs?.princessTowerDamagePerShot, TOWER_DEFAULTS.dmgPrincess, 0),
    // Ranges are in CELLS (rangeCells), like every other battle distance.
    rangeKing: pick(gs?.kingTowerRange, TOWER_DEFAULTS.rangeKing, 0.1),
    rangePrincess: pick(gs?.princessTowerRange, TOWER_DEFAULTS.rangePrincess, 0.1),
    cooldownKing: pick(gs?.kingTowerAttackCooldown, TOWER_DEFAULTS.cooldownKing, 0.05),
    cooldownPrincess: pick(gs?.princessTowerAttackCooldown, TOWER_DEFAULTS.cooldownPrincess, 0.05),
  } as const;
}

/**
 * @summary Result returned by the adapter.
 */
export interface BattleMapBuildResult {
  map: BattleMapConfig;
  towers: TowerConfig[];
  nav: GridNavMesh;
}

interface AggregatedTowerInfo {
  category: GridCellCategory;
  team: TowerInfo["team"];
  kind: TowerKind;
  column: number;
  row: number;
  footprintCells: GridCoord[];
}

/**
 * @summary Builds battle map data and navigation from a decoded Unity grid.
 */
export class BattleMapAdapter {
  /**
   * @summary Creates map config, towers, and navigation for a given arena.
   * @param arenaId Arena identifier used by the match.
   * @param grid DecodedGridMap loaded from MapGridStore.
   */
  static fromDecodedGrid(arenaId: string, grid: DecodedGridMap): BattleMapBuildResult {
    const width = grid.columns | 0;
    const height = grid.rows | 0;

    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error(`[BattleMapAdapter] Invalid grid size columns=${String(grid.columns)} rows=${String(grid.rows)}.`);
    }

    const total = width * height;

    if (!grid.cells || grid.cells.length !== total) {
      throw new Error(
        `[BattleMapAdapter] Invalid grid.cells length=${grid.cells?.length ?? 0}. Expected ${total}.`,
      );
    }

    const cells: CellKind[] = new Array(total);
    const categories: GridCellCategory[] = new Array(total);
    const walkable: boolean[] = new Array(total);

    for (let i = 0; i < total; i++) {
      const cat = grid.cells[i] as GridCellCategory;
      categories[i] = cat;
      cells[i] = BattleGridRules.mapCategoryToCellKind(cat);
      walkable[i] = BattleGridRules.isWalkableCategory(cat);
    }

    const towersInfo = this.buildAggregatedTowerInfos(grid);

    const approachCellsByCategory = this.buildTowerApproachCellsByCategory(
      width,
      height,
      categories,
      walkable,
      towersInfo,
    );

    const towers = this.buildTowerConfigs(towersInfo, approachCellsByCategory);

    const nav = this.buildNavigation(width, height, categories, towers);

    const objectiveDistanceByTeam = this.buildObjectiveDistanceByTeam(nav);

    const { lanes, laneDistanceFields } = this.buildLaneGuidance(
      grid,
      width,
      height,
      nav,
      towers,
    );

    const map: BattleMapConfig = {
      arenaId,
      width,
      height,
      cells,
      categories,
      lanes,
      walkable,
      laneDistanceFields,
      objectiveDistanceByTeam,
    };

    return { map, towers, nav };
  }

  /**
   * @summary Placement rules wrapper used by BattleSession.
   */
  static canTeamPlaceAt(
    map: BattleMapConfig,
    team: BattleTeam,
    cell: GridCoord,
    towerState: TowerUnlockState,
  ): boolean {
    const width = map.width;
    const height = map.height;
    if (cell.x < 0 || cell.y < 0 || cell.x >= width || cell.y >= height) {
      return false;
    }
    const idx = cell.y * width + cell.x;
    const category = map.categories[idx];
    return BattleGridRules.canTeamPlaceAt(category, team, towerState);
  }

  /* =========================
   * Navigation
   * ========================= */

  private static buildNavigation(
    width: number,
    height: number,
    categories: GridCellCategory[],
    towers: TowerConfig[],
  ): GridNavMesh {
    const cats = new Uint8Array(width * height);
    for (let i = 0; i < cats.length; i++) cats[i] = (categories[i] ?? 0) as number;

    const nav = new GridNavMesh(width, height, cats);

    for (const t of towers) {
      const teamId = this.toTeamId(t.team);
      if (!teamId) continue;

      const kind = this.toNavTowerKind(t);
      if (!kind) continue;

      const approach =
        this.pickPrimaryApproachCell(t.approachCells, t.cell) ??
        t.approachCell ??
        t.cell;
      nav.registerTowerAnchor(teamId, kind, approach);
    }

    nav.buildTowerFlowFields();
    return nav;
  }

  private static buildObjectiveDistanceByTeam(nav: GridNavMesh): Partial<Record<BattleTeam, ObjectiveDistanceFieldSet>> {
    const out: Partial<Record<BattleTeam, ObjectiveDistanceFieldSet>> = {};

    const fill = (team: BattleTeam, teamId: BattleTeamId) => {
      const left = nav.getFlowFieldDistance(teamId, "PrincessLeft");
      const right = nav.getFlowFieldDistance(teamId, "PrincessRight");
      const king = nav.getFlowFieldDistance(teamId, "King");

      if (!left || !right || !king) return;

      out[team] = { princessLeft: left, princessRight: right, king };
    };

    fill(BattleTeam.Player1, 1);
    fill(BattleTeam.Player2, 2);

    return out;
  }

  /* =========================
   * Lane guidance
   * ========================= */

  private static buildLaneGuidance(
    grid: DecodedGridMap,
    width: number,
    height: number,
    nav: GridNavMesh,
    towers: TowerConfig[],
  ): { lanes: LanePathConfig[]; laneDistanceFields: Record<number, Float32Array> } {
    const lanes: LanePathConfig[] = [];
    const laneDistanceFields: Record<number, Float32Array> = {};

    const laneCount = Math.max(0, grid.manualLaneCount ?? 0);

    for (let laneId = 0; laneId < laneCount; laneId++) {
      const team1Cells = grid.manualLaneCellsA?.[laneId] ?? [];
      const team2Cells = grid.manualLaneCellsB?.[laneId] ?? [];

      const team1Corridor = this.buildLaneMask(width, height, team1Cells);
      const team2Corridor = this.buildLaneMask(width, height, team2Cells);

      const team1DistToCorridor = team1Cells.length
        ? nav.buildDistanceField(team1Cells)
        : undefined;
      const team2DistToCorridor = team2Cells.length
        ? nav.buildDistanceField(team2Cells)
        : undefined;

      const lane: LanePathConfig = {
        laneId,
        team1Path: team1Cells,
        team2Path: team2Cells,
        team1Corridor,
        team2Corridor,
        team1DistToCorridor,
        team2DistToCorridor,
      };

      lanes.push(lane);

      const fallbackField = team1DistToCorridor ?? team2DistToCorridor;
      if (fallbackField) {
        laneDistanceFields[laneId] = fallbackField;
      }
    }

    this.assignLanePrincessTargets(lanes, towers);

    return { lanes, laneDistanceFields };
  }

  private static buildLaneMask(
    width: number,
    height: number,
    cells: GridCoord[],
  ): boolean[] | undefined {
    if (!cells.length) return undefined;
    const mask = new Array(width * height).fill(false);
    for (const cell of cells) {
      if (cell.x < 0 || cell.y < 0 || cell.x >= width || cell.y >= height) continue;
      mask[cell.y * width + cell.x] = true;
    }
    return mask;
  }

  private static assignLanePrincessTargets(lanes: LanePathConfig[], towers: TowerConfig[]): void {
    const team1Princesses = towers.filter((t) => t.team === BattleTeam.Player1 && !t.isKing);
    const team2Princesses = towers.filter((t) => t.team === BattleTeam.Player2 && !t.isKing);

    const resolveClosest = (cells: GridCoord[], candidates: TowerConfig[]): TowerConfig | null => {
      if (!cells.length || candidates.length === 0) return null;
      let best: { tower: TowerConfig; dist: number } | null = null;
      for (const tower of candidates) {
        const target =
          this.pickPrimaryApproachCell(tower.approachCells, tower.cell) ??
          tower.approachCell ??
          tower.cell;
        for (const cell of cells) {
          const dx = cell.x - target.x;
          const dy = cell.y - target.y;
          const dist = dx * dx + dy * dy;
          if (!best || dist < best.dist) {
            best = { tower, dist };
          }
        }
      }
      return best?.tower ?? null;
    };

    for (const lane of lanes) {
      const t1 = resolveClosest(lane.team1Path, team1Princesses);
      const t2 = resolveClosest(lane.team2Path, team2Princesses);
      lane.team1PrincessTowerId = t1?.id ?? null;
      lane.team2PrincessTowerId = t2?.id ?? null;
      lane.team1PrincessCell =
        (t1
          ? this.pickPrimaryApproachCell(t1.approachCells, t1.cell) ??
            t1.approachCell ??
            t1.cell
          : null) ?? null;
      lane.team2PrincessCell =
        (t2
          ? this.pickPrimaryApproachCell(t2.approachCells, t2.cell) ??
            t2.approachCell ??
            t2.cell
          : null) ?? null;
    }
  }

  /* =========================
   * Towers
   * ========================= */

  private static buildTowerConfigs(
    towersInfo: AggregatedTowerInfo[],
    approachByCategory: Map<GridCellCategory, GridCoord[]>,
  ): TowerConfig[] {
    const towers: TowerConfig[] = [];

    for (const info of towersInfo) {
      const team = this.mapTowerTeam(info);
      const resolvedKind = this.resolveTowerKind(info);
      const isKing = resolvedKind === TowerKind.King;

      const laneId = isKing ? null : this.princessLaneIdFromKind(resolvedKind);
      const id = this.buildTowerId(team, resolvedKind);

      // Tower stats sourced from Unity's gameplay_settings export. Hard
      // defaults are last-resort fallbacks for the boot race only.
      const stats = getTowerStats();
      const maxHp = isKing ? stats.hpKing : stats.hpPrincess;
      const damage = isKing ? stats.dmgKing : stats.dmgPrincess;
      const baseRange = isKing ? stats.rangeKing : stats.rangePrincess;
      const baseCooldown = isKing ? stats.cooldownKing : stats.cooldownPrincess;

      const centerCell = { x: info.column, y: info.row };
      const footprintCells =
        info.footprintCells && info.footprintCells.length > 0
          ? this.sortAndUniqueCells(info.footprintCells)
          : [centerCell];
      const approachCells = this.sortAndUniqueCells(
        approachByCategory.get(info.category) ?? [],
      );
      const approachCell =
        this.pickPrimaryApproachCell(approachCells, centerCell) ??
        approachCells[0] ??
        centerCell;

      towers.push({
        id,
        team,
        maxHp,
        rangeCells: baseRange,
        damagePerShot: damage,
        attackCooldownSeconds: baseCooldown,
        cell: centerCell,
        footprintCells,
        approachCell,
        approachCells,
        isKing,
        laneId,
      });
    }

    return towers;
  }

  private static resolveTowerKind(info: TowerInfo): TowerKind {
    const fromCategory = this.kindFromCategory(info.category);
    if (fromCategory && fromCategory !== info.kind) {
      console.warn(
        `[BattleMapAdapter] Tower kind mismatch at (${info.column},${info.row}) category=${info.category} kind=${info.kind}. Using ${fromCategory}.`,
      );
      return fromCategory;
    }
    return fromCategory ?? info.kind;
  }

  private static kindFromCategory(category: GridCellCategory): TowerKind | null {
    switch (category) {
      case GridCellCategory.TeamATowerKing:
      case GridCellCategory.TeamBTowerKing:
        return TowerKind.King;
      case GridCellCategory.TeamATowerPrincessLeft:
      case GridCellCategory.TeamBTowerPrincessLeft:
        return TowerKind.PrincessLeft;
      case GridCellCategory.TeamATowerPrincessRight:
      case GridCellCategory.TeamBTowerPrincessRight:
        return TowerKind.PrincessRight;
      default:
        return null;
    }
  }

  private static buildTowerId(team: BattleTeam, kind: TowerKind): string {
    if (team === BattleTeam.Player1) {
      if (kind === TowerKind.King) return "p1_king";
      return kind === TowerKind.PrincessLeft ? "p1_tower_0" : "p1_tower_1";
    }

    if (team === BattleTeam.Player2) {
      if (kind === TowerKind.King) return "p2_king";
      return kind === TowerKind.PrincessLeft ? "p2_tower_0" : "p2_tower_1";
    }

    return "neutral_tower";
  }

  private static princessLaneIdFromKind(kind: TowerKind): number {
    return kind === TowerKind.PrincessLeft ? 0 : 1;
  }

  private static toNavTowerKind(t: TowerConfig): NavTowerKind | null {
    if (t.isKing) return "King";
    if (t.laneId === 0) return "PrincessLeft";
    if (t.laneId === 1) return "PrincessRight";
    return null;
  }

  private static toTeamId(team: BattleTeam): BattleTeamId | null {
    if (team === BattleTeam.Player1) return 1;
    if (team === BattleTeam.Player2) return 2;
    return null;
  }

  /**
   * @summary Picks deterministic walkable approach cells for towers.
   * @remarks
   * Approach cells must be walkable and preferably near the tower footprint center.
   */
  private static buildTowerApproachCellsByCategory(
    width: number,
    height: number,
    categories: GridCellCategory[],
    walkable: boolean[],
    towersInfo: AggregatedTowerInfo[],
  ): Map<GridCellCategory, GridCoord[]> {
    const result = new Map<GridCellCategory, GridCoord[]>();
    const inBounds = (x: number, y: number): boolean =>
      x >= 0 && y >= 0 && x < width && y < height;
    const idx = (x: number, y: number): number => y * width + x;

    for (const t of towersInfo) {
      const origin = { x: t.column, y: t.row };
      const candidates: GridCoord[] = [];
      const seen = new Set<string>();

      const pushCandidate = (x: number, y: number): void => {
        if (!inBounds(x, y)) return;
        const i = idx(x, y);
        if (!walkable[i]) return;
        const key = `${x}:${y}`;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({ x, y });
      };

      const footprint = t.footprintCells.length > 0 ? t.footprintCells : [origin];
      for (const cell of footprint) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            pushCandidate(cell.x + dx, cell.y + dy);
          }
        }
      }

      if (candidates.length === 0) {
        // Pathfinding fallback radii - hard-coded since they affect engine
        // behavior, not gameplay balance. Designers wouldn't tune these.
        const radius = t.kind === TowerKind.King
          ? TOWER_DEFAULTS.kingSearchRadius
          : TOWER_DEFAULTS.princessSearchRadius;
        const fallback =
          this.findNearestWalkableAround(width, height, categories, walkable, origin, radius) ??
          this.findNearestWalkableAnywhere(width, height, walkable, origin);
        if (fallback) {
          candidates.push(fallback);
        }
      }

      candidates.sort((a, b) => {
        const da = Math.abs(a.x - origin.x) + Math.abs(a.y - origin.y);
        const db = Math.abs(b.x - origin.x) + Math.abs(b.y - origin.y);
        if (da !== db) return da - db;
        if (a.y !== b.y) return a.y - b.y;
        return a.x - b.x;
      });

      result.set(t.category, this.sortAndUniqueCells(candidates));
    }

    return result;
  }

  private static pickPrimaryApproachCell(
    approachCells: GridCoord[] | undefined,
    origin: GridCoord,
  ): GridCoord | null {
    if (!approachCells || approachCells.length === 0) {
      return null;
    }

    let best = approachCells[0];
    let bestDist = Math.abs(best.x - origin.x) + Math.abs(best.y - origin.y);

    for (let i = 1; i < approachCells.length; i++) {
      const c = approachCells[i];
      const dist = Math.abs(c.x - origin.x) + Math.abs(c.y - origin.y);
      if (dist < bestDist) {
        best = c;
        bestDist = dist;
        continue;
      }
      if (dist === bestDist) {
        if (c.y < best.y || (c.y === best.y && c.x < best.x)) {
          best = c;
        }
      }
    }

    return { x: best.x, y: best.y };
  }

  private static findNearestWalkableAround(
    width: number,
    height: number,
    categories: GridCellCategory[],
    walkable: boolean[],
    origin: GridCoord,
    maxRadius: number,
  ): GridCoord | null {
    const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
    const idx = (x: number, y: number) => y * width + x;

    const prefer = (i: number): number => {
      const cat = categories[i] as GridCellCategory;
      const isGood = cat === GridCellCategory.Neutral || BattleGridRules.mapCategoryToCellKind(cat) === CellKind.Path;
      return isGood ? 0 : 1;
    };

    if (inBounds(origin.x, origin.y)) {
      const i0 = idx(origin.x, origin.y);
      if (walkable[i0]) return { x: origin.x, y: origin.y };
    }

    let best: { x: number; y: number; md: number; pref: number } | null = null;

    const limit = Math.max(0, Math.floor(maxRadius));
    for (let r = 1; r <= limit; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = origin.x + dx;
          const y = origin.y + dy;
          if (!inBounds(x, y)) continue;

          const i = idx(x, y);
          if (!walkable[i]) continue;

          const md = Math.abs(dx) + Math.abs(dy);
          const pref = prefer(i);

          if (!best) best = { x, y, md, pref };
          else if (pref < best.pref) best = { x, y, md, pref };
          else if (pref === best.pref && md < best.md) best = { x, y, md, pref };
          else if (pref === best.pref && md === best.md && y < best.y) best = { x, y, md, pref };
          else if (pref === best.pref && md === best.md && y === best.y && x < best.x) best = { x, y, md, pref };
        }
      }

      const found = best;
      if (found) return { x: found.x, y: found.y };
    }

    return null;
  }

  private static findNearestWalkableAnywhere(
    width: number,
    height: number,
    walkable: boolean[],
    origin: GridCoord,
  ): GridCoord | null {
    const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
    const idx = (x: number, y: number) => y * width + x;

    if (inBounds(origin.x, origin.y) && walkable[idx(origin.x, origin.y)]) {
      return { x: origin.x, y: origin.y };
    }

    const maxRadius = Math.max(width, height);
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = origin.x + dx;
          const y = origin.y + dy;
          if (!inBounds(x, y)) continue;
          if (walkable[idx(x, y)]) return { x, y };
        }
      }
    }

    return null;
  }

  /* =========================
   * Decoding helpers
   * ========================= */

  /**
   * @summary Aggregates multi-cell towers into a single logical tower per category.
   */
  private static buildAggregatedTowerInfos(grid: DecodedGridMap): AggregatedTowerInfo[] {
    const byCategory = new Map<GridCellCategory, TowerInfo[]>();

    for (const info of grid.towers ?? []) {
      const list = byCategory.get(info.category) ?? [];
      list.push(info);
      byCategory.set(info.category, list);
    }

    const aggregated: AggregatedTowerInfo[] = [];

    for (const [category, list] of byCategory.entries()) {
      if (list.length === 0) continue;

      const first = list[0];
      const footprintCells = this.sortAndUniqueCells(
        list.map((t) => ({ x: t.column, y: t.row })),
      );

      const center = this.pickCenterFromFootprint(footprintCells);

      aggregated.push({
        category,
        team: first.team,
        kind: first.kind,
        column: center.x,
        row: center.y,
        footprintCells,
      });
    }

    return aggregated;
  }

  private static pickCenterFromFootprint(cells: GridCoord[]): GridCoord {
    if (cells.length === 0) {
      return { x: 0, y: 0 };
    }

    let sumX = 0;
    let sumY = 0;
    for (const c of cells) {
      sumX += c.x;
      sumY += c.y;
    }

    const cx = sumX / cells.length;
    const cy = sumY / cells.length;

    let best = cells[0];
    let bestDist = (best.x - cx) * (best.x - cx) + (best.y - cy) * (best.y - cy);

    for (let i = 1; i < cells.length; i++) {
      const c = cells[i];
      const dist = (c.x - cx) * (c.x - cx) + (c.y - cy) * (c.y - cy);
      if (dist < bestDist) {
        best = c;
        bestDist = dist;
        continue;
      }
      if (dist === bestDist) {
        if (c.y < best.y || (c.y === best.y && c.x < best.x)) {
          best = c;
        }
      }
    }

    return { x: best.x, y: best.y };
  }

  private static sortAndUniqueCells(cells: GridCoord[]): GridCoord[] {
    const map = new Map<string, GridCoord>();
    for (const c of cells) {
      const x = Math.floor(c.x);
      const y = Math.floor(c.y);
      map.set(`${x}:${y}`, { x, y });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
  }

  /**
   * @summary Maps tower info into BattleTeam deterministically from category.
   */
  private static mapTowerTeam(info: TowerInfo): BattleTeam {
    const cat = info.category;

    if (
      cat === GridCellCategory.TeamATowerPrincessLeft ||
      cat === GridCellCategory.TeamATowerPrincessRight ||
      cat === GridCellCategory.TeamATowerKing
    ) {
      return BattleTeam.Player1;
    }

    if (
      cat === GridCellCategory.TeamBTowerPrincessLeft ||
      cat === GridCellCategory.TeamBTowerPrincessRight ||
      cat === GridCellCategory.TeamBTowerKing
    ) {
      return BattleTeam.Player2;
    }

    return BattleTeam.Neutral;
  }
}
