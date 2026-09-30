import { AppDataSource } from "../../database.js";
import { User } from "../../entities/User.js";
import { PlayerIAPPurchase } from "../../entities/PlayerIAPPurchase.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { IAPValidationService } from "../Services/IAPValidationService.js";

/**
 * Factory to build an IAPValidationService with proper repositories.
 */
export function getIAPValidationService(): IAPValidationService {
  return new IAPValidationService(
    AppDataSource.getRepository(User),
    AppDataSource.getRepository(PlayerIAPPurchase),
    AppDataSource.getRepository(PlayerCurrency),
    AppDataSource.getRepository(PlayerUnit),
    AppDataSource.getRepository(PlayerLootboxLog),
  );
}
