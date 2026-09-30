/* =========================================================
 * BattleGridRules.ts
 * @summary
 * Shared grid rules for battle simulation:
 * - Walkability (movement)
 * - High-level cell kind mapping
 * - Placement rules (mirrors Unity PlacementGrid.CanTeamPlaceAt)
 * ========================================================= */

import { GridCellCategory } from "../../DTOs/MapGridDTO.js";
import { BattleTeam, CellKind, TowerUnlockState } from "../Session/BattleTypes.js";

/**
 * @summary Helpers for interpreting Unity-exported grid categories on the server.
 */
export class BattleGridRules {
  /**
   * @summary Returns true if the category can be walked on.
   */
  static isWalkableCategory(category: GridCellCategory): boolean {
    switch (category) {
      case GridCellCategory.Blocked:
      case GridCellCategory.None:
      case GridCellCategory.TeamATowerPrincessLeft:
      case GridCellCategory.TeamATowerPrincessRight:
      case GridCellCategory.TeamATowerKing:
      case GridCellCategory.TeamBTowerPrincessLeft:
      case GridCellCategory.TeamBTowerPrincessRight:
      case GridCellCategory.TeamBTowerKing:
        return false;
      default:
        return true;
    }
  }

  /**
   * @summary Maps raw grid categories to the simulation's high-level CellKind.
   */
  static mapCategoryToCellKind(category: GridCellCategory): CellKind {
    switch (category) {
      case GridCellCategory.Blocked:
        return CellKind.NoDeploy;

      case GridCellCategory.TeamATowerPrincessLeft:
      case GridCellCategory.TeamATowerPrincessRight:
      case GridCellCategory.TeamATowerKing:
      case GridCellCategory.TeamBTowerPrincessLeft:
      case GridCellCategory.TeamBTowerPrincessRight:
      case GridCellCategory.TeamBTowerKing:
        return CellKind.TowerBase;

      default:
        return CellKind.Path;
    }
  }

  /**
   * @summary Placement rules mirrored from Unity PlacementGrid.CanTeamPlaceAt.
   */
  static canTeamPlaceAt(
    category: GridCellCategory,
    team: BattleTeam,
    towerState: TowerUnlockState,
  ): boolean {
    switch (category) {
      case GridCellCategory.None:
      case GridCellCategory.Blocked:
      case GridCellCategory.Neutral:
      case GridCellCategory.TeamATowerPrincessLeft:
      case GridCellCategory.TeamATowerPrincessRight:
      case GridCellCategory.TeamATowerKing:
      case GridCellCategory.TeamBTowerPrincessLeft:
      case GridCellCategory.TeamBTowerPrincessRight:
      case GridCellCategory.TeamBTowerKing:
        return false;

      case GridCellCategory.TeamABase:
        return team === BattleTeam.Player1;

      case GridCellCategory.TeamBBase:
        return team === BattleTeam.Player2;

      case GridCellCategory.UnlockForTeamA_Left:
        if (team === BattleTeam.Player1) return true;
        return towerState.teamALeftDestroyed;

      case GridCellCategory.UnlockForTeamA_Right:
        if (team === BattleTeam.Player1) return true;
        return towerState.teamARightDestroyed;

      case GridCellCategory.UnlockForTeamB_Left:
        if (team === BattleTeam.Player2) return true;
        return towerState.teamBLeftDestroyed;

      case GridCellCategory.UnlockForTeamB_Right:
        if (team === BattleTeam.Player2) return true;
        return towerState.teamBRightDestroyed;

      default:
        return false;
    }
  }
}
