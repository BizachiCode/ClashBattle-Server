// src/modules/Services/FriendlyMatchService.ts

import { Repository } from "typeorm";
import { User } from "../../entities/User.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { BattleMatch, BattleMatchStatus } from "../../entities/BattleMatch.js";
import { DataStore } from "../Store/DataStore.js";
import { getDeckRequiredCards } from "../Auth/AccountPolicy.js";
import { playableDeckCards } from "./DeckService.js";
import { scalingConfig } from "../../config.js";
import { withAdvisoryLock } from "../Infra/DistributedLock.js";
import { BattleRoomGateway } from "../Ports/BattleRoomGateway.js";
import type { FriendlyMatchPort, PlayerActivityPort } from "../Ports/SocialPorts.js";
import { FriendErrors } from "../Friends/FriendErrors.js";
import { FRIENDLY_MODE_ID } from "../Friends/FriendlyModes.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../Telemetry/ServerTelemetry.js";

/**
 * Creates friendly matches: no queue and no ticket, straight to a BattleMatch
 * row + battle room, like a paired matchmaking match. Both players are locked
 * with the SAME per-user keys matchmaking uses (always lowest id first, so two
 * crossing accepts can't deadlock), which also keeps a parallel enqueue from
 * putting either player into a second match.
 */
export class FriendlyMatchService implements FriendlyMatchPort {
  constructor(
    private readonly userRepo: Repository<User>,
    private readonly deckRepo: Repository<PlayerDeck>,
    private readonly matchRepo: Repository<BattleMatch>,
    private readonly gateway: BattleRoomGateway,
    private readonly activity: PlayerActivityPort,
  ) {}

  async hasCompleteDeck(userId: number): Promise<boolean> {
    const deck = await this.deckRepo.findOne({ where: { user: { id: userId }, isActive: true } });
    return playableDeckCards(deck?.cardIds).length >= requiredDeckCards();
  }

  async createFriendlyMatch(challengerId: number, accepterId: number): Promise<{ matchId: string }> {
    const [first, second] = [challengerId, accepterId].sort((a, b) => a - b);
    return this.withUserLock(first, () =>
      this.withUserLock(second, () => this.createLocked(challengerId, accepterId)),
    );
  }

  private async createLocked(challengerId: number, accepterId: number): Promise<{ matchId: string }> {
    if (await this.activity.isBusy(accepterId)) throw new Error(FriendErrors.AlreadyInMatch);
    if (await this.activity.isBusy(challengerId)) throw new Error(FriendErrors.TargetBusy);

    const [challenger, accepter] = await Promise.all(
      [challengerId, accepterId].map((id) =>
        this.userRepo.findOne({ where: { id }, relations: ["profile", "decks", "progress"] }),
      ),
    );
    if (!challenger?.profile || !accepter?.profile) throw new Error(FriendErrors.PlayerNotFound);

    const challengerDeck = (challenger.decks ?? []).find((d) => d.isActive);
    const accepterDeck = (accepter.decks ?? []).find((d) => d.isActive);
    const challengerCards = playableDeckCards(challengerDeck?.cardIds);
    const accepterCards = playableDeckCards(accepterDeck?.cardIds);
    const required = requiredDeckCards();
    if (accepterCards.length < required) throw new Error(FriendErrors.DeckIncomplete);
    // The challenger emptied a slot after challenging: they can't play right now.
    if (challengerCards.length < required) throw new Error(FriendErrors.TargetBusy);

    const challengerTrophies = challenger.progress?.trophies ?? 0;
    const accepterTrophies = accepter.progress?.trophies ?? 0;

    // Played on the arena of the player with more trophies (cosmetic only).
    const arena = DataStore.resolveArenaForTrophies(Math.max(challengerTrophies, accepterTrophies));
    if (!arena) throw new Error("ARENA_NOT_FOUND_FOR_TROPHIES");

    let match = this.matchRepo.create({
      matchId: generateMatchId(),
      arenaId: arena.arenaId,
      modeId: FRIENDLY_MODE_ID,
      status: BattleMatchStatus.PENDING,
      isBotMatch: false,
      player1: challenger,
      player2: accepter,
      player1TrophiesStart: challengerTrophies,
      player2TrophiesStart: accepterTrophies,
      player1DeckIndex: challengerDeck?.index ?? null,
      player2DeckIndex: accepterDeck?.index ?? null,
      player1DeckCardIds: shuffle(challengerCards),
      player2DeckCardIds: shuffle(accepterCards),
    });
    match = await this.matchRepo.save(match);

    try {
      const room = await this.gateway.createBattleRoom({
        matchId: match.matchId,
        arenaId: match.arenaId,
        modeId: match.modeId,
        isBotMatch: false,
        region: scalingConfig.region,
        preferredRegion: scalingConfig.region,
        player1Id: challenger.id,
        player2Id: accepter.id,
      });
      match.colyseusRoomId = room.roomId;
    } catch (error) {
      console.error(`[FriendlyMatch] battle room creation failed for match=${match.matchId}`, error);
      match.status = BattleMatchStatus.CANCELLED;
      match.endedAt = new Date();
      match.winnerUserId = null;
      await this.matchRepo.save(match).catch(() => undefined);
      throw new Error("FRIENDLY_MATCH_CREATE_FAILED");
    }

    for (const userId of [challenger.id, accepter.id]) {
      trackServerTelemetryEvent({
        eventName: TelemetryEventName.MatchmakingMatched,
        category: TelemetryEventCategory.Matchmaking,
        severity: "info",
        userId,
        matchId: match.matchId,
        payload: { modeId: match.modeId, arenaId: match.arenaId, isBotMatch: false, isFriendly: true },
      });
    }

    console.log(
      `[FriendlyMatch] match=${match.matchId} room=${match.colyseusRoomId} p1=${challenger.id} p2=${accepter.id} arena=${match.arenaId}`,
    );
    return { matchId: match.matchId };
  }

  private withUserLock<T>(userId: number, work: () => Promise<T>): Promise<T> {
    return withAdvisoryLock(
      {
        key: `matchmaking:user:${userId}`,
        dataSource: this.matchRepo.manager.connection,
        timeoutError: "MATCHMAKING_LOCK_TIMEOUT",
      },
      work,
    );
  }
}

function requiredDeckCards(): number {
  return getDeckRequiredCards();
}

function generateMatchId(): string {
  return "M_" + Date.now().toString(36) + "_" + Math.random().toString(36).substring(2, 8);
}

function shuffle(cardIds: string[]): string[] {
  const out = [...cardIds];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
