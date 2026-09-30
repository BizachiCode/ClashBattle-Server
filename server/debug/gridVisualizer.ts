/**
 * @summary Grid Visualizer Generator
 * Renders decoded maps from MapGridStore into an HTML template.
 *
 * @remarks
 * - Always exports manual lane corridors (laneMaskA/laneMaskB).
 * - Attempts to export server lane paths via BattleMapAdapter.
 * - If lane path build fails, it still renders the grid and manual lanes and
 *   injects the error message into the HTML (no crash).
 */

import fs from "fs";
import path from "path";
import { MapGridStore } from "../modules/Store/MapGridStore.js";
import { GridCellCategory, DecodedGridMap, TowerInfo, TowerKind } from "../modules/DTOs/MapGridDTO.js";
import { BattleMapAdapter } from "../modules/BattleSimulation/Navigation/BattleMapAdapter.js";
import { BattleTeam, GridCoord, LanePathConfig } from "../modules/BattleSimulation/Session/BattleTypes.js";

const DATA_DIR = path.resolve(__dirname, "../../Data");
const TEMPLATE_FILE = path.resolve(__dirname, "template.html");
const OUTPUT_FILE = path.resolve(DATA_DIR, "generated/grid_maps_view.html");

console.log("[GridVisualizer] Loading maps...");
MapGridStore.load(DATA_DIR);

let maps = MapGridStore.getAll();

function removeDuplicates(list: DecodedGridMap[]): DecodedGridMap[] {
  const unique = new Map<string, DecodedGridMap>();
  for (const m of list) unique.set(m.sceneName, m);
  return Array.from(unique.values());
}

maps = removeDuplicates(maps);

if (maps.length === 0) {
  console.error("[GridVisualizer] No maps loaded!");
  process.exit(1);
}

function catToCss(cat: GridCellCategory): string {
  switch (cat) {
    case GridCellCategory.TeamABase: return "cat-a-base";
    case GridCellCategory.TeamBBase: return "cat-b-base";
    case GridCellCategory.Neutral: return "cat-neutral";
    case GridCellCategory.Blocked: return "cat-blocked";
    case GridCellCategory.UnlockForTeamA_Left: return "cat-unlock-a-l";
    case GridCellCategory.UnlockForTeamA_Right: return "cat-unlock-a-r";
    case GridCellCategory.UnlockForTeamB_Left: return "cat-unlock-b-l";
    case GridCellCategory.UnlockForTeamB_Right: return "cat-unlock-b-r";
    case GridCellCategory.TeamATowerPrincessLeft:
    case GridCellCategory.TeamATowerPrincessRight: return "cat-a-tower-p";
    case GridCellCategory.TeamATowerKing: return "cat-a-tower-k";
    case GridCellCategory.TeamBTowerPrincessLeft:
    case GridCellCategory.TeamBTowerPrincessRight: return "cat-b-tower-p";
    case GridCellCategory.TeamBTowerKing: return "cat-b-tower-k";
    default: return "cat-none";
  }
}

/**
 * @summary Builds per-lane corridor cells from a lane mask (bitset).
 */
function buildManualLaneCells(
  laneMask: Uint16Array,
  columns: number,
  rows: number,
  manualLaneCount: number,
): GridCoord[][] {
  const totalCells = columns * rows;
  const laneCount = Math.max(1, Math.min(16, Math.floor(manualLaneCount)));

  const out: GridCoord[][] = Array.from(
    { length: laneCount },
    (): GridCoord[] => []
  );

  for (let i = 0; i < totalCells; i++) {
    const mask = laneMask[i] ?? 0;
    if (!mask) continue;

    const y = Math.floor(i / columns);
    const x = i % columns;

    for (let laneId = 0; laneId < laneCount; laneId++) {
      const bit = (1 << laneId) & 0xffff;
      if ((mask & bit) !== 0) {
        out[laneId].push({ x, y });
      }
    }
  }

  return out;
}

/**
 * @summary Aggregates multi-cell towers into a single anchor per category.
 */
function aggregateTowersForAnchors(towers: TowerInfo[]): { team: string; kind: string; x: number; y: number }[] {
  const byCat = new Map<number, TowerInfo[]>();
  for (const t of towers) {
    const list = byCat.get(t.category) ?? [];
    list.push(t);
    byCat.set(t.category, list);
  }

  const anchors: { team: string; kind: string; x: number; y: number }[] = [];

  for (const list of byCat.values()) {
    if (list.length === 0) continue;

    let minX = list[0].column, maxX = list[0].column;
    let minY = list[0].row, maxY = list[0].row;

    for (const t of list) {
      if (t.column < minX) minX = t.column;
      if (t.column > maxX) maxX = t.column;
      if (t.row < minY) minY = t.row;
      if (t.row > maxY) maxY = t.row;
    }

    const cx = Math.round((minX + maxX) / 2);
    const cy = Math.round((minY + maxY) / 2);

    const first = list[0];
    const teamLabel =
      first.team === "TeamA" ? "Team1" :
      first.team === "TeamB" ? "Team2" : "Neutral";

    const kindLabel =
      first.kind === TowerKind.King ? "King" : "Princess";

    anchors.push({ team: teamLabel, kind: kindLabel, x: cx, y: cy });
  }

  return anchors;
}

function countMask(mask?: boolean[]): number {
  if (!mask) return 0;
  let count = 0;
  for (const v of mask) if (v) count += 1;
  return count;
}

function minDistanceAtCells(
  field: Float32Array | undefined,
  cells: GridCoord[] | undefined,
  width: number,
  height: number,
): number {
  if (!field || !cells || cells.length === 0) return Number.POSITIVE_INFINITY;
  let best = Number.POSITIVE_INFINITY;
  for (const c of cells) {
    if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
    const idx = c.y * width + c.x;
    const v = field[idx];
    if (Number.isFinite(v) && v < best) best = v;
  }
  return best;
}

const renderedMaps = maps.map((m, index) => {
  const arenaId = m.sceneName || `debug_arena_${index}`;

  const manualLaneCount = Math.max(1, Math.min(16, Math.floor(m.manualLaneCount ?? 1)));
  const manualLanesA = buildManualLaneCells(m.laneMaskA, m.columns, m.rows, manualLaneCount);
  const manualLanesB = buildManualLaneCells(m.laneMaskB, m.columns, m.rows, manualLaneCount);

  const towerIndexSet = new Set<number>();
  for (const t of m.towers) towerIndexSet.add(t.row * m.columns + t.column);

  const cells = Array.from(m.cells).map((cat, i) => {
    const y = Math.floor(i / m.columns);
    const x = i % m.columns;
    return {
      x,
      y,
      type: GridCellCategory[cat],
      css: catToCss(cat as GridCellCategory),
      isTower: towerIndexSet.has(i),
    };
  });

  let lanes: LanePathConfig[] = [];
  let laneBuildError: string | null = null;

  let laneDistanceFields: Record<number, number[]> = {};
  let objectiveDistanceByTeam: Record<string, any> = {};
  let primaryObjectiveDistance: Record<string, number[]> = {};
  let objectiveAnchors: { team: string; kind: string; x: number; y: number }[] =
    aggregateTowersForAnchors(m.towers);

  try {
    const { map: battleMap, towers } = BattleMapAdapter.fromDecodedGrid(arenaId, m);
    lanes = battleMap.lanes ?? [];

    if (battleMap.laneDistanceFields) {
      for (const [laneId, field] of Object.entries(battleMap.laneDistanceFields)) {
        laneDistanceFields[Number(laneId)] = Array.from(field);
      }
    }

    if (battleMap.objectiveDistanceByTeam) {
      for (const [teamKey, fields] of Object.entries(battleMap.objectiveDistanceByTeam)) {
        objectiveDistanceByTeam[teamKey] = {
          princessLeft: Array.from(fields.princessLeft),
          princessRight: Array.from(fields.princessRight),
          king: Array.from(fields.king),
        };

        const left = objectiveDistanceByTeam[teamKey].princessLeft;
        const right = objectiveDistanceByTeam[teamKey].princessRight;
        if (left && right && left.length === right.length) {
          primaryObjectiveDistance[teamKey] = left.map((v: number, i: number) =>
            Math.min(
              Number.isFinite(v) ? v : Number.POSITIVE_INFINITY,
              Number.isFinite(right[i]) ? right[i] : Number.POSITIVE_INFINITY,
            ),
          );
        }
      }
    }

    objectiveAnchors = towers
      .filter((t) => t.team !== BattleTeam.Neutral)
      .map((t) => ({
        team: t.team === BattleTeam.Player1 ? "Team1" : "Team2",
        kind: t.isKing ? "King" : "Princess",
        x: t.cell.x,
        y: t.cell.y,
      }));

    console.log(
      `[GridVisualizer] Map '${m.sceneName}' -> towers=${m.towers.length}, manualLaneCount=${manualLaneCount}, lanes(paths)=${lanes.length}`,
    );

    for (const lane of lanes) {
      const team1Corridor = countMask(lane.team1Corridor);
      const team2Corridor = countMask(lane.team2Corridor);
      const team1EntryCount = lane.team1EntryCells?.length ?? 0;
      const team2EntryCount = lane.team2EntryCells?.length ?? 0;
      const team1PrincessDist = minDistanceAtCells(
        lane.team1DistToPrincess,
        lane.team1EntryCells,
        m.columns,
        m.rows,
      );
      const team1KingDist = minDistanceAtCells(
        lane.team1DistToKing,
        lane.team1EntryCells,
        m.columns,
        m.rows,
      );
      const team2PrincessDist = minDistanceAtCells(
        lane.team2DistToPrincess,
        lane.team2EntryCells,
        m.columns,
        m.rows,
      );
      const team2KingDist = minDistanceAtCells(
        lane.team2DistToKing,
        lane.team2EntryCells,
        m.columns,
        m.rows,
      );
      const team1Connected = Number.isFinite(team1PrincessDist) && Number.isFinite(team1KingDist);
      const team2Connected = Number.isFinite(team2PrincessDist) && Number.isFinite(team2KingDist);

      const line =
        `[GridVisualizer] arena=${m.sceneName} lane=${lane.laneId} ` +
        `t1Corridor=${team1Corridor} t2Corridor=${team2Corridor} ` +
        `t1Entries=${team1EntryCount} t2Entries=${team2EntryCount} ` +
        `t1PrincessDist=${team1PrincessDist} t1KingDist=${team1KingDist} ` +
        `t2PrincessDist=${team2PrincessDist} t2KingDist=${team2KingDist}`;

      if (!team1Connected || !team2Connected) {
        console.warn(`${line} connected=false`);
      } else {
        console.log(`${line} connected=true`);
      }
    }
  } catch (e: any) {
    laneBuildError = e?.message ? String(e.message) : String(e);
    console.warn(`[GridVisualizer] Map '${m.sceneName}' lane build failed: ${laneBuildError}`);
    console.log(
      `[GridVisualizer] Map '${m.sceneName}' -> towers=${m.towers.length}, manualLaneCount=${manualLaneCount}, lanes(paths)=FAILED`,
    );
  }

  return {
    sceneName: m.sceneName,
    columns: m.columns,
    rows: m.rows,
    cells,

    manualLaneCount,
    manualLanesA,
    manualLanesB,
    laneMaskA: Array.from(m.laneMaskA),
    laneMaskB: Array.from(m.laneMaskB),

    lanes: lanes.map((l) => ({
      laneId: l.laneId,
      team1Path: l.team1Path,
      team2Path: l.team2Path,
      team1PrincessCell: l.team1PrincessCell,
      team2PrincessCell: l.team2PrincessCell,
      team1PrincessTowerId: l.team1PrincessTowerId,
      team2PrincessTowerId: l.team2PrincessTowerId,
    })),

    laneBuildError,
    laneDistanceFields,
    objectiveDistanceByTeam,
    primaryObjectiveDistance,
    objectiveAnchors,
  };
});

console.log("[GridVisualizer] Writing HTML output...");

const template = fs.readFileSync(TEMPLATE_FILE, "utf8");
const finalHtml = template.replace(
  "const MAPS_PLACEHOLDER = null;",
  "const MAPS_PLACEHOLDER = " + JSON.stringify(renderedMaps) + ";",
);

fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
fs.writeFileSync(OUTPUT_FILE, finalHtml, "utf8");

console.log("[GridVisualizer] Generated:", OUTPUT_FILE);

