// src/modules/Factories/ShopFactory.ts

import { AppDataSource } from "../../database.js";
import { User } from "../../entities/User.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerShopPurchaseLog } from "../../entities/PlayerShopPurchaseLog.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { ShopPurchaseService } from "../Services/ShopPurchaseService.js";
import { DailyShopRotationService } from "../Services/DailyShopRotationService.js";

/**
 * Factory to build a ShopPurchaseService with proper repositories.
 */
export function getShopPurchaseService(): ShopPurchaseService {
  return new ShopPurchaseService(
    AppDataSource.getRepository(User),
    AppDataSource.getRepository(PlayerCurrency),
    AppDataSource.getRepository(PlayerUnit),
    AppDataSource.getRepository(PlayerProgress),
    AppDataSource.getRepository(PlayerShopPurchaseLog),
    AppDataSource.getRepository(PlayerLootboxLog)
  );
}

/**
 * Factory for the daily card shop rotation (GET /player/shop/daily).
 */
export function getDailyShopRotationService(): DailyShopRotationService {
  return new DailyShopRotationService(
    AppDataSource.getRepository(PlayerProgress),
    AppDataSource.getRepository(PlayerProfile),
    AppDataSource.getRepository(PlayerShopPurchaseLog)
  );
}
