import { AppDataSource } from "../../database.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { BattleReplay } from "../../entities/BattleReplay.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { MatchHistoryService } from "../Services/MatchHistoryService.js";

export function getMatchHistoryService(): MatchHistoryService {
  return new MatchHistoryService(
    AppDataSource.getRepository(BattleMatch),
    AppDataSource.getRepository(BattleReplay),
    AppDataSource.getRepository(PlayerProfile),
  );
}
