import { UnitBattleStatsConfig, UnitDefinition } from "../DTOs/UnitConfigDTO.js";

export interface UnitCatalog {
  findById(unitId: string): UnitDefinition | undefined;
  getBattleStats(
    unitId: string,
    level: number,
  ): UnitBattleStatsConfig | undefined;
}
