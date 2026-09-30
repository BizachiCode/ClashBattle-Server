// src/modules/Factories/ClanWarFactory.ts

import { AppDataSource } from "../../database.js";
import { Clan } from "../../entities/Clan.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { ClanWarRace } from "../../entities/ClanWarRace.js";
import { ClanWarRaceClan } from "../../entities/ClanWarRaceClan.js";
import { ClanWarParticipant } from "../../entities/ClanWarParticipant.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { ProgressionRewardService } from "../Services/ProgressionRewardService.js";
import { ClanWarService } from "../Services/ClanWarService.js";
import { getMatchmakingService } from "./MatchmakingFactory.js";

let instance: ClanWarService | null = null;

/** Lazily creates the ClanWarService singleton. */
export function getClanWarService(): ClanWarService {
  if (!instance) {
    const rewards = new ProgressionRewardService(
      AppDataSource.getRepository(PlayerCurrency),
      AppDataSource.getRepository(PlayerUnit),
      AppDataSource.getRepository(PlayerLootboxLog),
    );

    instance = new ClanWarService(
      AppDataSource.getRepository(ClanWarRace),
      AppDataSource.getRepository(ClanWarRaceClan),
      AppDataSource.getRepository(ClanWarParticipant),
      AppDataSource.getRepository(Clan),
      AppDataSource.getRepository(ClanMember),
      rewards,
      getMatchmakingService(),
    );
  }
  return instance;
}
