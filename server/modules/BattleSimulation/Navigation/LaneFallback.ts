// src/modules/BattleSimulation/Navigation/LaneFallback.ts

import { BattleTeam, GridCoord, TowerRuntime } from "../Session/BattleTypes.js";

/**
 * @summary Lane of a spawn cell when no lane corridor is painted (the shipped
 * arenas): the SIDE of the cell across the king-to-king axis, relative to the
 * team's own left princess (lane 0). Lane ids are per-team, own perspective,
 * like the painted lanes and the princess tower `laneId`.
 *
 * The arenas lay the two teams along the column axis, so the lanes are split by
 * rows; a portrait arena (teams along rows) is split by columns. Offline
 * mirror: `ResolveLaneId` in `Offline/OfflineBattleSimulator.cs`.
 *
 * Falls back to the lower / upper lane id by column half when a king or the
 * left princess is missing.
 */
export function resolveSideLane(
  cell: GridCoord,
  team: BattleTeam,
  towers: Iterable<TowerRuntime>,
  orderedLaneIds: number[],
  mapWidth: number,
): number | null {
  if (orderedLaneIds.length === 0) return null;
  const first = orderedLaneIds[0];
  const last = orderedLaneIds[orderedLaneIds.length - 1];
  if (orderedLaneIds.length === 1) return first;

  let ownKing: GridCoord | null = null;
  let enemyKing: GridCoord | null = null;
  let ownLeft: GridCoord | null = null;
  for (const tower of towers) {
    if (tower.config.isKing) {
      if (tower.team === team) ownKing = tower.config.cell;
      else enemyKing = tower.config.cell;
    } else if (tower.team === team && tower.config.laneId === 0) {
      ownLeft = tower.config.cell;
    }
  }

  if (!ownKing || !enemyKing || !ownLeft) {
    return cell.x <= (mapWidth - 1) * 0.5 ? first : last;
  }

  // Lateral axis = the one perpendicular to the dominant king-to-king axis.
  const alongX = Math.abs(enemyKing.x - ownKing.x) >= Math.abs(enemyKing.y - ownKing.y);
  const lateral = (c: GridCoord): number => (alongX ? c.y : c.x);
  const mid = (lateral(ownKing) + lateral(enemyKing)) * 0.5;
  const leftSide = Math.sign(lateral(ownLeft) - mid);
  const cellSide = Math.sign(lateral(cell) - mid);
  return cellSide === 0 || leftSide === 0 || cellSide === leftSide ? first : last;
}
