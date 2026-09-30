import { AppDataSource } from "../../database.js";
import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { MatchmakingService } from "../Services/MatchmakingService.js";
import { MatchmakingTicket } from "../../entities/MatchmakingTicket.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { ColyseusBattleRoomGateway } from "../Adapters/ColyseusBattleRoomGateway.js";


export function getMatchmakingService(): MatchmakingService {
  const userRepo = AppDataSource.getRepository(User);
  const profileRepo = AppDataSource.getRepository(PlayerProfile);
  const deckRepo = AppDataSource.getRepository(PlayerDeck);
  const progressRepo = AppDataSource.getRepository(PlayerProgress);
  const ticketRepo = AppDataSource.getRepository(MatchmakingTicket);
  const matchRepo = AppDataSource.getRepository(BattleMatch);
  const battleRoomGateway = new ColyseusBattleRoomGateway();

  return new MatchmakingService(
    userRepo,
    profileRepo,
    deckRepo,
    progressRepo,
    ticketRepo,
    matchRepo,
    battleRoomGateway,
  );
}


