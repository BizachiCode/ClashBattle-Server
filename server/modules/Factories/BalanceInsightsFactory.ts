import { AppDataSource } from "../../database.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { BalanceInsightsService } from "../Services/BalanceInsightsService.js";

export function getBalanceInsightsService(): BalanceInsightsService {
  const matchRepo = AppDataSource.getRepository(BattleMatch);
  return new BalanceInsightsService(matchRepo);
}
