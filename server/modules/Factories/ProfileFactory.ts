// src/modules/Factories/ProfileFactory.ts

import { AppDataSource } from "../../database.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { MonetizationService } from "../Services/MonetizationService.js";
import { ProfileService } from "../Services/ProfileService.js";

let instance: ProfileService | null = null;

/**
 * Lazily creates a singleton ProfileService instance wired with
 * PlayerProfile + PlayerCurrency repositories and MonetizationService.
 */
export function getProfileService(): ProfileService {
  if (!instance) {
    const profileRepo = AppDataSource.getRepository(PlayerProfile);
    const currencyRepo = AppDataSource.getRepository(PlayerCurrency);
    const monetization = new MonetizationService(currencyRepo);
    instance = new ProfileService(profileRepo, monetization);
  }
  return instance;
}
