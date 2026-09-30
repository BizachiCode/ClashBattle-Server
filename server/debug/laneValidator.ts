/**
 * @summary Lane Validator
 * Loads maps_grid.json, builds lane guidance data, and prints diagnostics.
 */

import path from "path";
import { MapGridStore } from "../modules/Store/MapGridStore.js";
import { BattleMapAdapter } from "../modules/BattleSimulation/Navigation/BattleMapAdapter.js";
import { GridCoord } from "../modules/BattleSimulation/Session/BattleTypes.js";

const DATA_DIR = path.resolve(__dirname, "../../Data");

const countMask = (mask?: boolean[]): number => {
  if (!mask) return 0;
  let count = 0;
  for (const v of mask) if (v) count += 1;
  return count;
};

const minDistanceAtCells = (
  field: Float32Array | undefined,
  cells: GridCoord[] | undefined,
  width: number,
  height: number,
): number => {
  if (!field || !cells || cells.length === 0) return Number.POSITIVE_INFINITY;
  let best = Number.POSITIVE_INFINITY;
  for (const c of cells) {
    if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
    const idx = c.y * width + c.x;
    const v = field[idx];
    if (Number.isFinite(v) && v < best) best = v;
  }
  return best;
};

console.log("[LaneValidator] Loading maps...");
MapGridStore.load(DATA_DIR);

const maps = MapGridStore.getAll();
if (!maps.length) {
  console.warn("[LaneValidator] No maps loaded.");
  process.exit(0);
}

for (const map of maps) {
  const arenaId = map.sceneName ?? "unknown";
  try {
    const { map: battleMap } = BattleMapAdapter.fromDecodedGrid(arenaId, map);
    for (const lane of battleMap.lanes ?? []) {
      const team1Corridor = countMask(lane.team1Corridor);
      const team2Corridor = countMask(lane.team2Corridor);
      const team1EntryCount = lane.team1EntryCells?.length ?? 0;
      const team2EntryCount = lane.team2EntryCells?.length ?? 0;

      const team1PrincessDist = minDistanceAtCells(
        lane.team1DistToPrincess,
        lane.team1EntryCells,
        battleMap.width,
        battleMap.height,
      );
      const team1KingDist = minDistanceAtCells(
        lane.team1DistToKing,
        lane.team1EntryCells,
        battleMap.width,
        battleMap.height,
      );
      const team2PrincessDist = minDistanceAtCells(
        lane.team2DistToPrincess,
        lane.team2EntryCells,
        battleMap.width,
        battleMap.height,
      );
      const team2KingDist = minDistanceAtCells(
        lane.team2DistToKing,
        lane.team2EntryCells,
        battleMap.width,
        battleMap.height,
      );

      const team1Connected = Number.isFinite(team1PrincessDist) && Number.isFinite(team1KingDist);
      const team2Connected = Number.isFinite(team2PrincessDist) && Number.isFinite(team2KingDist);

      const line =
        `[LaneValidator] arena=${arenaId} lane=${lane.laneId} ` +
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
  } catch (error: any) {
    console.warn(
      `[LaneValidator] arena=${arenaId} lane build failed: ${error?.message ?? String(error)}`,
    );
  }
}
