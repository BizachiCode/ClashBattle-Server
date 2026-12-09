// src/modules/BattleSimulation/Navigation/DeployAnywherePlacement.ts

import { GridCellCategory } from "../../DTOs/MapGridDTO.js";
import type { UnitDefinition } from "../../DTOs/UnitConfigDTO.js";
import type { BattleMapConfig, GridCoord } from "../Session/BattleTypes.js";
import { BattleGridRules } from "./BattleGridRules.js";

/**
 * @summary "Deploy anywhere" placement rule (units.json `deployAnywhere`,
 * troops only): the card may land on ANY walkable cell of the arena, the
 * enemy side and the bridges included, whatever the team and the tower
 * unlock state. Towers, the river, blocked and unpainted cells stay illegal.
 *
 * Used by BattleSession.playCard / isCardPlacementLegal instead of the team
 * side rule, and by the multi-spawn formation for the extra bodies. Client
 * mirror: DeployAnywhereRule.cs (offline simulator + drag ghost).
 */
export class DeployAnywherePlacement {
  /** True when the card ignores the team side rule. */
  static appliesTo(def: UnitDefinition | null | undefined): boolean {
    return !!def && def.archetype === "Troop" && def.deployAnywhere === true;
  }

  /** True when `cell` is inside the map and its painted category is walkable. */
  static canDeployAt(map: BattleMapConfig, cell: GridCoord): boolean {
    const { width, height } = map;
    if (cell.x < 0 || cell.y < 0 || cell.x >= width || cell.y >= height) return false;
    const category = map.categories[cell.y * width + cell.x] as GridCellCategory | undefined;
    if (category === undefined || category === GridCellCategory.None) return false;
    return BattleGridRules.isWalkableCategory(category);
  }
}
