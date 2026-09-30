import { AppDataSource } from "../../database.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { TrophyRoadProgressService } from "../Services/TrophyRoadProgressService.js";

export function getTrophyRoadProgressService(): TrophyRoadProgressService {
  return new TrophyRoadProgressService(
    AppDataSource.getRepository(PlayerProgress),
    AppDataSource.getRepository(PlayerCurrency),
    AppDataSource.getRepository(PlayerUnit),
    AppDataSource.getRepository(PlayerLootboxLog),
  );
}
