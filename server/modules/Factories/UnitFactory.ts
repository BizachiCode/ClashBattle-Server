import { AppDataSource } from "../../database.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { UnitService } from "../Services/UnitService.js";

export function getUnitService(): UnitService {
  return new UnitService(
    AppDataSource.getRepository(PlayerUnit),
    AppDataSource.getRepository(PlayerCurrency)
  );
}