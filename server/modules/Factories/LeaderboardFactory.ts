import { AppDataSource } from "../../database.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { LeaderboardService } from "../Services/LeaderboardService.js";

export function getLeaderboardService(): LeaderboardService {
  return new LeaderboardService(
    AppDataSource.getRepository(PlayerProgress),
    AppDataSource.getRepository(PlayerProfile),
    AppDataSource.getRepository(ClanMember)
  );
}
