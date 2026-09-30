// src/modules/Factories/ClanFactory.ts

import { AppDataSource } from "../../database.js";
import { Clan } from "../../entities/Clan.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { ClanJoinRequest } from "../../entities/ClanJoinRequest.js";
import { ClanChatMessage } from "../../entities/ClanChatMessage.js";
import { ClanDonationRequest } from "../../entities/ClanDonationRequest.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { MonetizationService } from "../Services/MonetizationService.js";
import { ClanService } from "../Services/ClanService.js";

let instance: ClanService | null = null;

/**
 * Lazily creates a singleton ClanService instance wired with all
 * required repositories and the MonetizationService.
 */
export function getClanService(): ClanService {
  if (!instance) {
    const clanRepo = AppDataSource.getRepository(Clan);
    const memberRepo = AppDataSource.getRepository(ClanMember);
    const joinRequestRepo = AppDataSource.getRepository(ClanJoinRequest);
    const chatRepo = AppDataSource.getRepository(ClanChatMessage);
    const donationRepo = AppDataSource.getRepository(ClanDonationRequest);
    const profileRepo = AppDataSource.getRepository(PlayerProfile);
    const progressRepo = AppDataSource.getRepository(PlayerProgress);
    const unitRepo = AppDataSource.getRepository(PlayerUnit);
    const currencyRepo = AppDataSource.getRepository(PlayerCurrency);
    const monetization = new MonetizationService(currencyRepo);

    instance = new ClanService(
      clanRepo,
      memberRepo,
      joinRequestRepo,
      chatRepo,
      donationRepo,
      profileRepo,
      progressRepo,
      unitRepo,
      monetization
    );
  }
  return instance;
}
