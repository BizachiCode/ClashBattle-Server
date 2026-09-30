import { AppDataSource } from "../../database.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { LootboxOpenService } from "../Services/LootboxOpenService.js";

/**
 * Factory to build a LootboxOpenService with proper repositories.
 */
export function getLootboxOpenService(): LootboxOpenService {
  return new LootboxOpenService(
    AppDataSource.getRepository(PlayerUnit),
    AppDataSource.getRepository(PlayerCurrency),
    AppDataSource.getRepository(PlayerLootboxLog)
  );
}
