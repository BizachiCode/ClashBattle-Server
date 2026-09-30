// src/modules/Factories/FriendFactory.ts

import { AppDataSource } from "../../database.js";
import { Friendship } from "../../entities/Friendship.js";
import { BlockedUser } from "../../entities/BlockedUser.js";
import { FriendlyChallenge } from "../../entities/FriendlyChallenge.js";
import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { MatchmakingTicket } from "../../entities/MatchmakingTicket.js";
import { TypeOrmFriendRepository } from "../Adapters/TypeOrmFriendRepository.js";
import { TypeOrmFriendlyChallengeRepository } from "../Adapters/TypeOrmFriendlyChallengeRepository.js";
import { AdvisoryLockRunner, PresenceSocialGateway } from "../Adapters/PresenceSocialGateway.js";
import { ColyseusBattleRoomGateway } from "../Adapters/ColyseusBattleRoomGateway.js";
import { FriendService } from "../Services/FriendService.js";
import { FriendStatusService } from "../Services/FriendStatusService.js";
import { FriendlyBattleService } from "../Services/FriendlyBattleService.js";
import { FriendlyMatchService } from "../Services/FriendlyMatchService.js";

interface FriendModule {
  friends: FriendService;
  status: FriendStatusService;
  friendly: FriendlyBattleService;
  gateway: PresenceSocialGateway;
}

let instance: FriendModule | null = null;

/** Lazily wires the whole friends module (one instance per process). */
function getModule(): FriendModule {
  if (instance) return instance;

  const players = new TypeOrmFriendRepository(
    AppDataSource.getRepository(Friendship),
    AppDataSource.getRepository(BlockedUser),
    AppDataSource.getRepository(User),
    AppDataSource.getRepository(PlayerProfile),
    AppDataSource.getRepository(ClanMember),
  );
  const matchRepo = AppDataSource.getRepository(BattleMatch);
  const roomGateway = new ColyseusBattleRoomGateway();
  const gateway = new PresenceSocialGateway(
    AppDataSource.getRepository(MatchmakingTicket),
    matchRepo,
    roomGateway,
  );

  const status = new FriendStatusService(players, gateway, gateway);
  const friends = new FriendService(players, status, gateway);
  const friendly = new FriendlyBattleService({
    challenges: new TypeOrmFriendlyChallengeRepository(AppDataSource.getRepository(FriendlyChallenge)),
    players,
    friends,
    activity: gateway,
    matches: new FriendlyMatchService(
      AppDataSource.getRepository(User),
      AppDataSource.getRepository(PlayerDeck),
      matchRepo,
      roomGateway,
      gateway,
    ),
    notifier: gateway,
    locks: new AdvisoryLockRunner(AppDataSource),
  });

  instance = { friends, status, friendly, gateway };
  return instance;
}

export function getFriendService(): FriendService {
  return getModule().friends;
}

export function getFriendStatusService(): FriendStatusService {
  return getModule().status;
}

export function getFriendlyBattleService(): FriendlyBattleService {
  return getModule().friendly;
}

/** matchId of the user's friendly battle still in progress (rejoin after a restart), or null. */
export function findLiveFriendlyMatchId(userId: number): Promise<string | null> {
  return getModule().gateway.findLiveFriendlyMatchId(userId);
}
