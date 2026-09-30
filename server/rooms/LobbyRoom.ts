import { Room, Client } from "colyseus";
import { AppDataSource } from "../database.js";
import { AuthService } from "../modules/Services/AuthService.js";
import { User } from "../entities/User.js";
import { PlayerProfile } from "../entities/PlayerProfile.js";
import { PlayerCurrency } from "../entities/PlayerCurrency.js";
import { PlayerUnit } from "../entities/PlayerUnit.js";
import { PlayerDeck } from "../entities/PlayerDeck.js";
import { PlayerProgress } from "../entities/PlayerProgress.js";
import { ClanMember } from "../entities/ClanMember.js";

interface ClientAuthData {
  id: number;
  email: string;
}

declare module "colyseus" {
  interface Client {
    authData?: ClientAuthData;
  }
}

export class LobbyRoom extends Room {
  private authService!: AuthService;

   async onCreate(options: any) {
    const userRepo = AppDataSource.getRepository(User);
    const profileRepo = AppDataSource.getRepository(PlayerProfile);
    const currencyRepo = AppDataSource.getRepository(PlayerCurrency);
    const unitRepo = AppDataSource.getRepository(PlayerUnit);
    const deckRepo = AppDataSource.getRepository(PlayerDeck);
    const progressRepo = AppDataSource.getRepository(PlayerProgress);
    const clanMemberRepo = AppDataSource.getRepository(ClanMember);

    this.authService = new AuthService(
      userRepo,
      profileRepo,
      currencyRepo,
      unitRepo,
      deckRepo,
      progressRepo,
      clanMemberRepo
    );
  }

   async onAuth(client: Client, options: any) {
    const token = options?.token as string | undefined;
    const payload = this.authService.verifyToken(token);

    if (!payload) {
      throw new Error("Unauthorized");
    }

    client.authData = payload;
    return true;
  }

  onJoin(client: Client) {
    console.log(`Client joined LobbyRoom: ${client.sessionId}`, client.authData);
  }

  onLeave(client: Client) {
    console.log(`Client left LobbyRoom: ${client.sessionId}`);
  }
}
