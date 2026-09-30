import { AppDataSource } from "../../database.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { User } from "../../entities/User.js";
import { BotBattleLoadTestService } from "../Services/BotBattleLoadTestService.js";

let instance: BotBattleLoadTestService | null = null;

export function getBotBattleLoadTestService(): BotBattleLoadTestService {
  if (!instance) {
    instance = new BotBattleLoadTestService(
      AppDataSource.getRepository(User),
      AppDataSource.getRepository(PlayerProfile),
      AppDataSource.getRepository(PlayerProgress),
      AppDataSource.getRepository(PlayerDeck),
      AppDataSource.getRepository(PlayerUnit),
      AppDataSource.getRepository(BattleMatch),
    );
  }

  return instance;
}

