import { AppDataSource } from "../../database.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { PlayerShopPurchaseLog } from "../../entities/PlayerShopPurchaseLog.js";
import { TelemetryEvent } from "../../entities/TelemetryEvent.js";
import { User } from "../../entities/User.js";
import { EconomyInsightsService } from "../Services/EconomyInsightsService.js";
import { MatchQualityInsightsService } from "../Services/MatchQualityInsightsService.js";
import { RetentionInsightsService } from "../Services/RetentionInsightsService.js";

export function getEconomyInsightsService(): EconomyInsightsService {
  return new EconomyInsightsService(
    AppDataSource.getRepository(PlayerShopPurchaseLog),
    AppDataSource.getRepository(PlayerLootboxLog),
  );
}

export function getMatchQualityInsightsService(): MatchQualityInsightsService {
  return new MatchQualityInsightsService(
    AppDataSource.getRepository(BattleMatch),
    AppDataSource.getRepository(TelemetryEvent),
  );
}

export function getRetentionInsightsService(): RetentionInsightsService {
  return new RetentionInsightsService(
    AppDataSource.getRepository(User),
    AppDataSource.getRepository(TelemetryEvent),
  );
}
