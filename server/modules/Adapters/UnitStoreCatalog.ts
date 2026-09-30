import { UnitCatalog } from "../Ports/UnitCatalog.js";
import { UnitStore } from "../Store/UnitStore.js";

export class UnitStoreCatalog implements UnitCatalog {
  findById(unitId: string) {
    return UnitStore.findById(unitId);
  }

  getBattleStats(unitId: string, level: number) {
    return UnitStore.getBattleStats(unitId, level);
  }
}
