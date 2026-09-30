import { AppDataSource } from "../../database.js";
import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { AuthService } from "../Services/AuthService.js";

export function getAuthService(): AuthService {
  return new AuthService(
    AppDataSource.getRepository(User),
    AppDataSource.getRepository(PlayerProfile),
    AppDataSource.getRepository(PlayerCurrency),
    AppDataSource.getRepository(PlayerUnit),
    AppDataSource.getRepository(PlayerDeck),
    AppDataSource.getRepository(PlayerProgress),
    AppDataSource.getRepository(ClanMember),
  );
  
}
