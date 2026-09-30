// src/modules/MatchmakingService.ts

import { Repository, In } from "typeorm";
import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import {
  MatchmakingTicket,
  MatchmakingTicketStatus,
} from "../../entities/MatchmakingTicket.js";
import {
  BattleMatch,
  BattleMatchStatus,
} from "../../entities/BattleMatch.js";
import { DataStore } from "../Store/DataStore.js";
import { getDeckRequiredCards } from "../Auth/AccountPolicy.js";
import { playableDeckCards } from "./DeckService.js";
import { BotStore } from "../Store/BotStore.js";
import { BotProfileConfig } from "../DTOs/BotSettingsDTO.js";
import { MatchmakingStatusResult, EnqueueResult } from "../DTOs/MatchmakingDTO.js";
import { matchmakingLoopConfig, scalingConfig } from "../../config.js";
import {
  BattleRoomGateway,
  CreateBattleRoomOptions,
} from "../Ports/BattleRoomGateway.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../Telemetry/ServerTelemetry.js";
import { MatchmakingSettingsStore } from "../Store/MatchmakingSettingsStore.js";
import { withAdvisoryLock } from "../Infra/DistributedLock.js";
import { getPresenceNotifyService } from "./PresenceNotifyService.js";
import {
  matchmakingMatchesCreatedCounter,
  matchmakingQueueDepthGauge,
  matchmakingReservationRevertsCounter,
} from "../Metrics/index.js";
import { CLAN_WAR_MODE_PREFIX, isClanWarModeId } from "../ClanWar/ClanWarModes.js";
import { FRIENDLY_MODE_PREFIX } from "../Friends/FriendlyModes.js";
import {
  selectPairs,
  ticketAgeMs,
  ticketTolerance,
} from "../Matchmaking/PairingSelection.js";

/** Per-tick caps handed to {@link MatchmakingService.runPairingTick}. */
export interface PairingTickLimits {
  maxPairs: number;
  maxBots: number;
}

/** What one pairing tick did (logs/metrics only). */
export interface PairingTickResult {
  queueDepth: number;
  humanMatches: number;
  botMatches: number;
  expiredTickets: number;
}

/**
 * Clan war context stored on a war ticket. The settlement credits fame to
 * this race/clan, never to whatever clan the player is in when it ends.
 */
export interface ClanWarTicketContext {
  raceId: number;
  clanId: number;
}

/** Pair commits in flight at once (each one creates a battle room). */
const PAIR_COMMIT_BATCH_SIZE = 3;

/**
 * Best-effort nudge for the pairing loop. Imported lazily so the loop module
 * (which gets the service through an accessor) never forms an import cycle.
 * A missed wake only means waiting for the next scheduled tick.
 */
function wakePairingLoop(): void {
  void import("./MatchmakingPairingLoop.js")
    .then((mod) => mod.wakeMatchmakingPairingLoop())
    .catch((error) => {
      console.warn("[MatchmakingService] Failed to wake pairing loop", error);
    });
}

/**
 * Mode id prefixes only the server may assign. Settlement dispatches on them
 * (clan war pays fame instead of trophies, friendly pays nothing), so a mode
 * id coming from the client must never start with one of these.
 */
export const RESERVED_MODE_ID_PREFIXES: readonly string[] = [
  CLAN_WAR_MODE_PREFIX,
  FRIENDLY_MODE_PREFIX,
];

export function isReservedModeId(modeId: string): boolean {
  const normalized = modeId.trim().toLowerCase();
  return RESERVED_MODE_ID_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export class MatchmakingService {
  constructor(
    private readonly userRepo: Repository<User>,
    private readonly profileRepo: Repository<PlayerProfile>,
    private readonly deckRepo: Repository<PlayerDeck>,
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly ticketRepo: Repository<MatchmakingTicket>,
    private readonly matchRepo: Repository<BattleMatch>,
    private readonly battleRoomGateway: BattleRoomGateway,
  ) {}

  /**
   * Enqueues a player for matchmaking. Reuses an existing QUEUED/MATCHED ticket.
   *
   * `forceRequestedModeId` keeps the mode id verbatim instead of resolving it
   * against gameplay_settings (clan war uses it). Pairing groups by exact
   * modeId, so a forced "clan_war_*" ticket only pairs with the same mode.
   *
   * With the pairing loop enabled this only creates the ticket and wakes the
   * loop; with it disabled the match is still attempted inline.
   */
  async enqueue(
    userId: number,
    requestedModeId?: string,
    preferredRegionRaw?: string,
    forceRequestedModeId = false,
    clanWarContext: ClanWarTicketContext | null = null,
  ): Promise<EnqueueResult> {
    return this.withUserMatchmakingLock(userId, async () => {
      const forcedModeId = (requestedModeId ?? "").trim();
      const modeId =
        forceRequestedModeId && forcedModeId.length > 0
          ? forcedModeId
          : this.resolveRequestedModeId(requestedModeId);
      const preferredRegion = this.normalizePreferredRegion(preferredRegionRaw);
      const warContext = isClanWarModeId(modeId) ? clanWarContext : null;

      const existing = await this.ticketRepo.findOne({
        where: {
          user: { id: userId },
          status: In([
            MatchmakingTicketStatus.QUEUED,
            MatchmakingTicketStatus.MATCHED,
          ]),
        },
        relations: ["user", "match"],
        order: { createdAt: "DESC" },
      });

      if (existing) {
        if (
          existing.status === MatchmakingTicketStatus.QUEUED &&
          (existing.modeId !== modeId ||
            !this.hasSameWarContext(existing, warContext))
        ) {
          // Guarded: the loop may have reserved it since the read above.
          const replaced = await this.ticketRepo
            .createQueryBuilder()
            .update(MatchmakingTicket)
            .set({ status: MatchmakingTicketStatus.CANCELLED })
            .where("id = :id", { id: existing.id })
            .andWhere("status = :s", { s: MatchmakingTicketStatus.QUEUED })
            .execute();
          if ((replaced.affected ?? 0) > 0) {
            existing.status = MatchmakingTicketStatus.CANCELLED;
          } else {
            const fresh = await this.ticketRepo.findOne({
              where: { id: existing.id },
              relations: ["user", "match"],
            });
            if (fresh) {
              existing.status = fresh.status;
              existing.match = fresh.match;
            }
          }
        }

        if (existing.status === MatchmakingTicketStatus.QUEUED) {
          // A surviving ticket (panel re-opened, cancel that never arrived)
          // still has to be paired right away.
          if (matchmakingLoopConfig.enabled) {
            wakePairingLoop();
            return { ticket: existing };
          }
          const rematch = await this.tryMatchTicket(existing, preferredRegion);
          return { ticket: existing, match: rematch ?? undefined };
        }

        if (existing.status === MatchmakingTicketStatus.MATCHED) {
          const validMatch = await this.validateMatchedTicket(existing);
          if (validMatch) {
            existing.match = validMatch;
            return { ticket: existing, match: validMatch };
          }
        }
      }

      const user = await this.userRepo.findOne({
        where: { id: userId },
        relations: ["profile", "decks", "progress"],
      });

      if (!user || !user.profile) {
        throw new Error("USER_NOT_FOUND_OR_NO_PROFILE");
      }

      const progress = user.progress ?? null;
      if (!progress) {
        throw new Error("PROGRESS_NOT_FOUND");
      }

      const arena = DataStore.resolveArenaForTrophies(progress.trophies);
      if (!arena) {
        throw new Error("ARENA_NOT_FOUND_FOR_TROPHIES");
      }

      const decks = user.decks ?? [];
      const activeDeck = decks.find((d) => d.isActive);
      // Decks are positional ("" = empty slot); only real cards go to battle,
      // and a deck with empty slots can't queue.
      const deckCardIds = playableDeckCards(activeDeck?.cardIds);
      const requiredCards = getDeckRequiredCards();
      if (deckCardIds.length < requiredCards) {
        throw new Error("DECK_INCOMPLETE");
      }

      const ticket = this.ticketRepo.create({
        user,
        arenaId: arena.arenaId,
        modeId,
        trophies: progress.trophies,
        playerLevel: user.profile.level,
        clanTag: user.profile.clanTag,
        activeDeckIndex: activeDeck?.index ?? null,
        deckCardIds,
        preferredRegion,
        clanWarRaceId: warContext?.raceId ?? null,
        clanWarClanId: warContext?.clanId ?? null,
        status: MatchmakingTicketStatus.QUEUED,
      });

      await this.ticketRepo.save(ticket);

      if (matchmakingLoopConfig.enabled) {
        wakePairingLoop();
        return { ticket };
      }

      const match = await this.tryMatchTicket(ticket, preferredRegion);
      return { ticket, match: match ?? undefined };
    });
  }

  /**
   * Returns matchmaking status for a user.
   *
   * With the pairing loop enabled this is read-only: pairing, bot fallback and
   * queue expiry all happen in the loop. With it disabled every poll of a
   * queued ticket still attempts a match (the old behaviour).
   */
  async getStatusByUserId(
    userId: number,
    preferredRegionRaw?: string,
  ): Promise<MatchmakingStatusResult> {
    const ticket = await this.ticketRepo.findOne({
      where: {
        user: { id: userId },
        status: In([
          MatchmakingTicketStatus.QUEUED,
          MatchmakingTicketStatus.MATCHED,
        ]),
      },
      relations: ["match", "user"],
      order: { createdAt: "DESC" },
    });

    if (!ticket) {
      return { ticket: null, match: null };
    }

    let match: BattleMatch | null =
      ticket.status === MatchmakingTicketStatus.MATCHED
        ? await this.validateMatchedTicket(ticket)
        : ticket.match ?? null;

    if (ticket.status === MatchmakingTicketStatus.MATCHED && !match) {
      return { ticket: null, match: null };
    }

    if (
      !matchmakingLoopConfig.enabled &&
      !match &&
      ticket.status === MatchmakingTicketStatus.QUEUED
    ) {
      const preferredRegion =
        this.normalizePreferredRegion(preferredRegionRaw) ?? ticket.preferredRegion;
      const queuedMs = ticketAgeMs(ticket, Date.now());

      if (queuedMs >= MatchmakingSettingsStore.getMaxQueueTimeMs()) {
        const cancelled = await this.ticketRepo
          .createQueryBuilder()
          .update(MatchmakingTicket)
          .set({ status: MatchmakingTicketStatus.CANCELLED })
          .where("id = :id", { id: ticket.id })
          .andWhere("status = :s", { s: MatchmakingTicketStatus.QUEUED })
          .execute();
        if ((cancelled.affected ?? 0) > 0) {
          return { ticket: null, match: null };
        }
        return { ticket, match: null };
      }

      match = await this.tryMatchTicket(ticket, preferredRegion);

      if (
        !match &&
        MatchmakingSettingsStore.isBotFallbackAllowed() &&
        queuedMs >= MatchmakingSettingsStore.getBotTimeoutMs()
      ) {
        match = await this.createBotMatchForTicket(ticket, preferredRegion);
      }
    }

    return { ticket, match };
  }

  private async validateMatchedTicket(
    ticket: MatchmakingTicket
  ): Promise<BattleMatch | null> {
    const match = ticket.match ?? null;
    if (!match) {
      await this.invalidateTicket(ticket, "MATCHED_WITHOUT_MATCH");
      return null;
    }

    const isActiveLifecycle =
      match.status === BattleMatchStatus.PENDING ||
      match.status === BattleMatchStatus.ACTIVE;

    if (!isActiveLifecycle) {
      await this.invalidateTicket(ticket, `MATCH_STATUS_${match.status}`);
      return null;
    }

    if (match.status === BattleMatchStatus.ACTIVE) {
      const hasRoom = await this.hasBattleRoomListing(match.colyseusRoomId);
      if (!hasRoom) {
        await this.invalidateTicket(ticket, "ACTIVE_MATCH_ROOM_MISSING");
        return null;
      }
    }

    return match;
  }

  private async hasBattleRoomListing(roomId: string | null): Promise<boolean> {
    if (!roomId) {
      return false;
    }

    try {
      return await this.battleRoomGateway.hasBattleRoom(roomId);
    } catch (error) {
      // Fail open on driver errors to avoid false cancellations.
      console.warn(
        `[MatchmakingService] room lookup failed while validating roomId=${roomId}`,
        error
      );
      return true;
    }
  }

  private async invalidateTicket(
    ticket: MatchmakingTicket,
    reason: string
  ): Promise<void> {
    const match = ticket.match ?? null;
    if (
      match &&
      (match.status === BattleMatchStatus.PENDING ||
        match.status === BattleMatchStatus.ACTIVE)
    ) {
      match.status = BattleMatchStatus.CANCELLED;
      match.endedAt = match.endedAt ?? new Date();
      match.winnerUserId = null;
      await this.matchRepo.save(match);
    }

    await this.ticketRepo
      .createQueryBuilder()
      .update(MatchmakingTicket)
      .set({ status: MatchmakingTicketStatus.CANCELLED, match: null })
      .where("id = :id", { id: ticket.id })
      .andWhere("status = :s", { s: MatchmakingTicketStatus.MATCHED })
      .execute();
    ticket.status = MatchmakingTicketStatus.CANCELLED;
    ticket.match = null;

    console.warn(
      `[MatchmakingService] Invalidated ticket id=${ticket.id} userId=${ticket.user?.id ?? "unknown"} reason=${reason}`
    );
  }

  /**
   * Cancels the user's queued ticket. Guarded UPDATE (QUEUED -> CANCELLED): the
   * pairing loop reserves tickets in the background, and a blind save here
   * could stomp a ticket it just paired into a live match.
   */
  async cancelForUser(userId: number): Promise<boolean> {
    return this.withUserMatchmakingLock(userId, async () => {
      const result = await this.ticketRepo
        .createQueryBuilder()
        .update(MatchmakingTicket)
        .set({ status: MatchmakingTicketStatus.CANCELLED })
        .where("userId = :userId", { userId })
        .andWhere("status = :status", { status: MatchmakingTicketStatus.QUEUED })
        .execute();

      return (result.affected ?? 0) > 0;
    });
  }

  /**
   * Finds a human opponent for one ticket (used only with the pairing loop
   * disabled). The commit lives in {@link commitPairedTickets}.
   */
  private async tryMatchTicket(
    ticket: MatchmakingTicket,
    preferredRegion: string | null,
  ): Promise<BattleMatch | null> {
    const effectiveTolerance = ticketTolerance(ticket, {
      nowMs: Date.now(),
      baseTolerance: MatchmakingSettingsStore.getTrophyTolerance(),
      expansionPerSecond: MatchmakingSettingsStore.getTrophyToleranceExpansionPerSecond(),
    });

    const isTrophyMode = MatchmakingSettingsStore.isTrophyDifferenceMode();

    const qb = this.ticketRepo
      .createQueryBuilder("t")
      .leftJoinAndSelect("t.user", "user")
      .leftJoinAndSelect("user.profile", "profile")
      .where("t.status = :status", { status: MatchmakingTicketStatus.QUEUED })
      .andWhere("t.modeId = :modeId", { modeId: ticket.modeId })
      .andWhere("t.id != :id", { id: ticket.id })
      // Range instead of ABS(...) so the (status, trophies) index is usable.
      .andWhere("t.trophies BETWEEN :trophiesLo AND :trophiesHi", {
        trophiesLo: ticket.trophies - effectiveTolerance,
        trophiesHi: ticket.trophies + effectiveTolerance,
      });

    // SameArena: both players must share the same arenaId.
    // TrophyDifference: match across arenas, resolved later.
    if (!isTrophyMode) {
      qb.andWhere("t.arenaId = :arenaId", { arenaId: ticket.arenaId });
    }

    // Clan war: never pair two members of the same clan.
    if (isClanWarModeId(ticket.modeId) && ticket.clanWarClanId != null) {
      qb.andWhere("(t.clanWarClanId IS NULL OR t.clanWarClanId != :warClanId)", {
        warClanId: ticket.clanWarClanId,
      });
    }

    qb.orderBy("t.createdAt", "ASC").limit(1);

    const opponent = await qb.getOne();
    if (!opponent) {
      return null;
    }

    return this.commitPairedTickets(ticket, opponent, preferredRegion);
  }

  /**
   * Commits a chosen pair of queued tickets into a live match: reserve
   * opponent -> reserve self -> match row -> battle room -> guarded link,
   * with a revert at every step. Shared by the loop and the inline path so
   * the guards exist exactly once.
   */
  private async commitPairedTickets(
    ticket: MatchmakingTicket,
    opponent: MatchmakingTicket,
    preferredRegion: string | null,
  ): Promise<BattleMatch | null> {
    const isTrophyMode = MatchmakingSettingsStore.isTrophyDifferenceMode();

    const reserveOpponent = await this.ticketRepo
      .createQueryBuilder()
      .update(MatchmakingTicket)
      .set({ status: MatchmakingTicketStatus.MATCHED })
      .where("id = :id", { id: opponent.id })
      .andWhere("status = :status", { status: MatchmakingTicketStatus.QUEUED })
      .execute();

    if (!reserveOpponent.affected || reserveOpponent.affected <= 0) {
      return null;
    }

    const reserveCurrent = await this.ticketRepo
      .createQueryBuilder()
      .update(MatchmakingTicket)
      .set({ status: MatchmakingTicketStatus.MATCHED })
      .where("id = :id", { id: ticket.id })
      .andWhere("status = :status", { status: MatchmakingTicketStatus.QUEUED })
      .execute();

    if (!reserveCurrent.affected || reserveCurrent.affected <= 0) {
      // Our own ticket moved on (cancelled or paired elsewhere). Release the
      // opponent only while it is still merely reserved: a blind revert could
      // pull it out of a match another path already linked.
      await this.ticketRepo
        .createQueryBuilder()
        .update(MatchmakingTicket)
        .set({ status: MatchmakingTicketStatus.QUEUED })
        .where("id = :id", { id: opponent.id })
        .andWhere("status = :s", { s: MatchmakingTicketStatus.MATCHED })
        .andWhere("matchId IS NULL")
        .execute();
      matchmakingReservationRevertsCounter.inc();
      return null;
    }

    // TrophyDifference mode: use the higher-trophy player's arena.
    const resolvedArenaId = isTrophyMode && opponent.trophies > ticket.trophies
      ? opponent.arenaId
      : ticket.arenaId;

    const matchId = this.generateMatchId();
    const shuffledPlayer1Deck = this.shuffleDeckCardIds(ticket.deckCardIds);
    const shuffledPlayer2Deck = this.shuffleDeckCardIds(opponent.deckCardIds);

    let match = this.matchRepo.create({
      matchId,
      arenaId: resolvedArenaId,
      modeId: ticket.modeId,
      status: BattleMatchStatus.PENDING,
      isBotMatch: false,
      player1: ticket.user,
      player2: opponent.user,
      player1TrophiesStart: ticket.trophies,
      player2TrophiesStart: opponent.trophies,
      player1DeckIndex: ticket.activeDeckIndex,
      player2DeckIndex: opponent.activeDeckIndex,
      player1DeckCardIds: shuffledPlayer1Deck,
      player2DeckCardIds: shuffledPlayer2Deck,
    });

    ticket.status = MatchmakingTicketStatus.MATCHED;
    opponent.status = MatchmakingTicketStatus.MATCHED;

    try {
      match = await this.matchRepo.save(match);

      await this.createBattleRoomForMatch(match, {
        player1Id: ticket.user.id,
        player2Id: opponent.user.id,
        preferredRegion,
      });
    } catch {
      if (match?.id) {
        match.status = BattleMatchStatus.CANCELLED;
        match.endedAt = new Date();
        match.winnerUserId = null;
        await this.matchRepo.save(match);
      }

      // Back to the queue, guarded so a row another path committed is left alone.
      await this.ticketRepo
        .createQueryBuilder()
        .update(MatchmakingTicket)
        .set({ status: MatchmakingTicketStatus.QUEUED })
        .where("id IN (:...ids)", { ids: [ticket.id, opponent.id] })
        .andWhere("status = :s", { s: MatchmakingTicketStatus.MATCHED })
        .andWhere("matchId IS NULL")
        .execute();

      ticket.status = MatchmakingTicketStatus.QUEUED;
      ticket.match = null;
      opponent.status = MatchmakingTicketStatus.QUEUED;
      opponent.match = null;

      matchmakingReservationRevertsCounter.inc();
      return null;
    }

    // Link both tickets in one guarded UPDATE. Fewer than 2 rows means another
    // path reverted one of them in the gap: cancel the half-formed match and
    // re-queue both instead of leaving a player alone in a room.
    const linked = await this.ticketRepo
      .createQueryBuilder()
      .update(MatchmakingTicket)
      .set({ match: { id: match.id } as any })
      .where("id IN (:...ids)", { ids: [ticket.id, opponent.id] })
      .andWhere("status = :s", { s: MatchmakingTicketStatus.MATCHED })
      .andWhere("matchId IS NULL")
      .execute();

    if ((linked.affected ?? 0) < 2) {
      match.status = BattleMatchStatus.CANCELLED;
      match.endedAt = new Date();
      match.winnerUserId = null;
      await this.matchRepo.save(match);

      await this.ticketRepo
        .createQueryBuilder()
        .update(MatchmakingTicket)
        .set({ status: MatchmakingTicketStatus.QUEUED, match: null })
        .where("id IN (:...ids)", { ids: [ticket.id, opponent.id] })
        .andWhere("matchId = :mid", { mid: match.id })
        .execute();
      matchmakingReservationRevertsCounter.inc();
      return null;
    }

    ticket.match = match;
    opponent.match = match;
    matchmakingMatchesCreatedCounter.inc({ type: "human" });

    this.notifyMatchFound(ticket.user.id, match);
    this.notifyMatchFound(opponent.user.id, match);

    trackServerTelemetryEvent({
      eventName: TelemetryEventName.MatchmakingMatched,
      category: TelemetryEventCategory.Matchmaking,
      severity: "info",
      userId: ticket.user.id,
      matchId: match.matchId,
      payload: {
        modeId: match.modeId,
        arenaId: match.arenaId,
        isBotMatch: false,
      },
    });

    trackServerTelemetryEvent({
      eventName: TelemetryEventName.MatchmakingMatched,
      category: TelemetryEventCategory.Matchmaking,
      severity: "info",
      userId: opponent.user.id,
      matchId: match.matchId,
      payload: {
        modeId: match.modeId,
        arenaId: match.arenaId,
        isBotMatch: false,
      },
    });

    return match;
  }

  /**
   * Creates a bot match for the given ticket when no human opponent is found.
   */
  private async createBotMatchForTicket(
    ticket: MatchmakingTicket,
    preferredRegion: string | null,
  ): Promise<BattleMatch | null> {
    const botProfile: BotProfileConfig | null =
      BotStore.pickBotForArenaAndTrophies(ticket.arenaId, ticket.trophies);

    if (!botProfile) {
      console.warn(
        `[MatchmakingService] No bot profile for arena=${ticket.arenaId} trophies=${ticket.trophies}`
      );
      return null;
    }

    const matchId = this.generateMatchId();
    const botDeckCardIds = this.shuffleDeckCardIds(
      botProfile.deck.map(
        (d: { unitId: string; level: number }) => d.unitId
      )
    );
    const shuffledPlayerDeck = this.shuffleDeckCardIds(ticket.deckCardIds);

    const match = this.matchRepo.create({
      matchId,
      arenaId: ticket.arenaId,
      modeId: ticket.modeId,
      status: BattleMatchStatus.PENDING,
      isBotMatch: true,
      player1: ticket.user,
      player2: null,
      player1TrophiesStart: ticket.trophies,
      player2TrophiesStart: ticket.trophies,
      player1DeckIndex: ticket.activeDeckIndex,
      player2DeckIndex: null,
      player1DeckCardIds: shuffledPlayerDeck,
      player2DeckCardIds: botDeckCardIds,
      botNickname: botProfile.nickname,
      botPersonality: botProfile.personality,
      botDeck: botProfile.deck,
    });

    await this.matchRepo.save(match);

    try {
      await this.createBattleRoomForMatch(match, {
        player1Id: ticket.user.id,
        botNickname: botProfile.nickname,
        botPersonality: botProfile.personality,
        botDeck: botProfile.deck,
        preferredRegion,
      });
    } catch {
      // The ticket was never reserved, so it simply stays QUEUED.
      match.status = BattleMatchStatus.CANCELLED;
      match.endedAt = new Date();
      match.winnerUserId = null;
      await this.matchRepo.save(match);
      return null;
    }

    // Guarded (still QUEUED): a cancel or a human pair may have moved the
    // ticket while the room was being created.
    const reserveTicket = await this.ticketRepo
      .createQueryBuilder()
      .update(MatchmakingTicket)
      .set({ status: MatchmakingTicketStatus.MATCHED, match: { id: match.id } as any })
      .where("id = :id", { id: ticket.id })
      .andWhere("status = :s", { s: MatchmakingTicketStatus.QUEUED })
      .execute();

    if (!reserveTicket.affected || reserveTicket.affected <= 0) {
      // Nobody will join this room; the orphan reaper disposes it.
      match.status = BattleMatchStatus.CANCELLED;
      match.endedAt = new Date();
      match.winnerUserId = null;
      await this.matchRepo.save(match);
      matchmakingReservationRevertsCounter.inc();
      return null;
    }

    ticket.status = MatchmakingTicketStatus.MATCHED;
    ticket.match = match;

    matchmakingMatchesCreatedCounter.inc({ type: "bot" });
    this.notifyMatchFound(ticket.user.id, match);

    trackServerTelemetryEvent({
      eventName: TelemetryEventName.MatchmakingMatched,
      category: TelemetryEventCategory.Matchmaking,
      severity: "info",
      userId: ticket.user.id,
      matchId: match.matchId,
      payload: {
        modeId: match.modeId,
        arenaId: match.arenaId,
        isBotMatch: true,
        botNickname: botProfile.nickname,
      },
    });

    return match;
  }

  /**
   * Fire-and-forget "match_found" push over the presence room. The client
   * only uses it to poll /matchmaking/status right away; the status route
   * stays the authority, so a lost or duplicated push is harmless.
   */
  private notifyMatchFound(userId: number, match: BattleMatch): void {
    getPresenceNotifyService()
      .pushMatchFound(userId, match.matchId, match.colyseusRoomId ?? "")
      .catch((error) => {
        console.warn(
          `[MatchmakingService] match_found push failed userId=${userId} matchId=${match.matchId}`,
          error,
        );
      });
  }

  /**
   * @summary One pass of the central pairing loop: pair, bot fallback, expire.
   *
   * The caller holds the cluster-wide tick lock. Every commit still goes
   * through the guarded reserve/link sequence, so a concurrent enqueue or
   * cancel loses cleanly instead of stranding a player.
   */
  async runPairingTick(limits: PairingTickLimits): Promise<PairingTickResult> {
    const result: PairingTickResult = {
      queueDepth: 0,
      humanMatches: 0,
      botMatches: 0,
      expiredTickets: 0,
    };

    // One ordered read of the whole queue; `user` is the only relation the
    // commit needs (it becomes match.player1/player2).
    const tickets = await this.ticketRepo.find({
      where: { status: MatchmakingTicketStatus.QUEUED },
      relations: ["user"],
      order: { createdAt: "ASC" },
    });

    result.queueDepth = tickets.length;
    matchmakingQueueDepthGauge.set(tickets.length);
    if (tickets.length === 0) {
      return result;
    }

    const now = Date.now();
    const pairs = selectPairs(tickets, {
      nowMs: now,
      baseTolerance: MatchmakingSettingsStore.getTrophyTolerance(),
      expansionPerSecond: MatchmakingSettingsStore.getTrophyToleranceExpansionPerSecond(),
      sameArenaOnly: !MatchmakingSettingsStore.isTrophyDifferenceMode(),
      maxPairs: limits.maxPairs,
    });

    const takenIds = new Set<number>();
    for (const [a, b] of pairs) {
      takenIds.add(a.id);
      takenIds.add(b.id);
    }

    // Small batches: each commit creates a battle room through a remote call.
    for (let i = 0; i < pairs.length; i += PAIR_COMMIT_BATCH_SIZE) {
      const batch = pairs.slice(i, i + PAIR_COMMIT_BATCH_SIZE);
      const committed = await Promise.all(
        batch.map(([a, b]) =>
          this.commitPairedTickets(
            a,
            b,
            a.preferredRegion ?? b.preferredRegion ?? null,
          ).catch((error) => {
            console.warn(
              `[MatchmakingService] Pair commit failed ticketIds=${a.id},${b.id}`,
              error,
            );
            return null;
          }),
        ),
      );
      result.humanMatches += committed.filter((match) => !!match).length;
    }

    // Tickets tried this tick are skipped by the fallback paths; a failed
    // commit already put them back in the queue for the next tick.
    const unpaired = tickets.filter((ticket) => !takenIds.has(ticket.id));
    const botMatchedIds = new Set<number>();

    const maxBots = Math.max(0, Math.floor(limits.maxBots));
    if (MatchmakingSettingsStore.isBotFallbackAllowed() && maxBots > 0) {
      const botTimeoutMs = MatchmakingSettingsStore.getBotTimeoutMs();
      for (const ticket of unpaired) {
        if (botMatchedIds.size >= maxBots) break;
        if (ticketAgeMs(ticket, now) < botTimeoutMs) continue;

        const match = await this.createBotMatchForTicket(
          ticket,
          ticket.preferredRegion ?? null,
        ).catch((error) => {
          console.warn(
            `[MatchmakingService] Bot fallback failed ticketId=${ticket.id}`,
            error,
          );
          return null;
        });

        if (match) {
          botMatchedIds.add(ticket.id);
        }
      }
      result.botMatches = botMatchedIds.size;
    }

    // The loop owns queue expiry, so a client that stopped polling is released too.
    const maxQueueMs = MatchmakingSettingsStore.getMaxQueueTimeMs();
    const expiredIds = unpaired
      .filter(
        (ticket) =>
          !botMatchedIds.has(ticket.id) && ticketAgeMs(ticket, now) >= maxQueueMs,
      )
      .map((ticket) => ticket.id);

    if (expiredIds.length > 0) {
      const cancelled = await this.ticketRepo
        .createQueryBuilder()
        .update(MatchmakingTicket)
        .set({ status: MatchmakingTicketStatus.CANCELLED, match: null })
        .where("id IN (:...ids)", { ids: expiredIds })
        .andWhere("status = :s", { s: MatchmakingTicketStatus.QUEUED })
        .execute();
      result.expiredTickets = cancelled.affected ?? 0;
    }

    return result;
  }

  private hasSameWarContext(
    ticket: MatchmakingTicket,
    context: ClanWarTicketContext | null,
  ): boolean {
    return (
      (ticket.clanWarRaceId ?? null) === (context?.raceId ?? null) &&
      (ticket.clanWarClanId ?? null) === (context?.clanId ?? null)
    );
  }

  private shuffleDeckCardIds(cardIds: string[] | null | undefined): string[] {
    const shuffled = Array.isArray(cardIds) ? [...cardIds] : [];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  /**
   * Generates a human-readable match id (kept separate from Colyseus roomId).
   */
  private generateMatchId(): string {
    return (
      "M_" +
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).substring(2, 8)
    );
  }

  /**
   * Safely fetches a match for a user by matchId, enforcing access.
   */
  async getMatchForUserByMatchId(
    userId: number,
    matchId: string
  ): Promise<BattleMatch | null> {
    const match = await this.matchRepo.findOne({
      where: { matchId },
      relations: [
        "player1",
        "player1.profile",
        "player1.progress",
        "player2",
        "player2.profile",
        "player2.progress",
      ],
    });

    if (!match) {
      return null;
    }

    const isPlayer1 = match.player1 && match.player1.id === userId;
    const isPlayer2 = match.player2 && match.player2.id === userId;

    if (!isPlayer1 && !isPlayer2) {
      throw new Error("MATCH_ACCESS_DENIED");
    }

    return match;
  }

  /**
   * Creates the Colyseus "battle" room for a match. BattleRoom.onCreate marks
   * the match ACTIVE and persists colyseusRoomId; the id is also copied onto
   * the in-memory entity here (no extra save) so the match_found push and the
   * DTOs can expose it right away.
   */
  private async createBattleRoomForMatch(
    match: BattleMatch,
    roomOptions: any
  ): Promise<string> {
    try {
      const preferredRegion = this.normalizePreferredRegion(
        roomOptions?.preferredRegion,
      );
      const battleRoomOptions: CreateBattleRoomOptions = {
        matchId: match.matchId,
        arenaId: match.arenaId,
        modeId: match.modeId,
        isBotMatch: match.isBotMatch,
        region: preferredRegion ?? scalingConfig.region,
        preferredRegion: preferredRegion ?? scalingConfig.region,
        ...roomOptions,
      };
      const room = await this.battleRoomGateway.createBattleRoom(
        battleRoomOptions,
      );

      match.colyseusRoomId = room.roomId;

      console.log(
        `[MatchmakingService] Battle room created: matchId=${match.matchId} roomId=${room.roomId} arenaId=${match.arenaId}`
      );

      return room.roomId;
    } catch (error) {
      console.error(
        `[MatchmakingService] Failed to create battle room for matchId=${match.matchId}`,
        error
      );
      throw error;
    }
  }

  private normalizePreferredRegion(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const normalized = raw.trim().toLowerCase();
    if (!normalized) return null;
    return normalized.slice(0, 32);
  }

  /**
   * Resolves a client-requested (untrusted) mode id against gameplay_settings.
   * Reserved prefixes are ignored first: otherwise a tampered client could
   * queue as "clan_war_1v1" and farm war fame off ladder players (and the
   * empty-modes branch below returns the requested id verbatim). Clan war
   * itself passes forceRequestedModeId and never reaches this.
   */
  private resolveRequestedModeId(requestedModeId?: string): string {
    const rawRequested = (requestedModeId ?? "").trim();
    const requested = isReservedModeId(rawRequested) ? "" : rawRequested;
    if (rawRequested.length > 0 && requested.length === 0) {
      console.warn(
        `[MatchmakingService] Ignored reserved modeId="${rawRequested}", using the default mode`,
      );
    }

    const gameplay = DataStore.getGameplaySettings();
    const fallback =
      (gameplay?.defaultModeId ?? gameplay?.selectedModeId ?? "classic_1v1").trim() ||
      "classic_1v1";

    const modes = gameplay?.modes ?? [];
    if (modes.length === 0) {
      return requested.length > 0 ? requested : fallback;
    }

    if (requested.length > 0) {
      const match = modes.find((m) => m.modeId === requested);
      if (match) return match.modeId;
    }

    const fallbackMode = modes.find((m) => m.modeId === fallback);
    if (fallbackMode) return fallbackMode.modeId;

    return modes[0].modeId;
  }

  /**
   * Per-user critical section around enqueue/cancel. Redis lock when enabled,
   * pinned-connection MySQL GET_LOCK otherwise (see DistributedLock).
   */
  private async withUserMatchmakingLock<T>(
    userId: number,
    work: () => Promise<T>,
  ): Promise<T> {
    return withAdvisoryLock(
      {
        key: `matchmaking:user:${userId}`,
        dataSource: this.ticketRepo.manager.connection,
        timeoutError: "MATCHMAKING_LOCK_TIMEOUT",
      },
      work,
    );
  }
}
