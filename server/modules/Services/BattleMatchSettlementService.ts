import { In, Repository } from "typeorm";
import { BattleSession } from "../BattleSimulation/Session/BattleSession.js";
import { BattleResult, BattleTeam } from "../BattleSimulation/Session/BattleTypes.js";
import { BattleMatch, BattleMatchStatus } from "../../entities/BattleMatch.js";
import {
  MatchmakingTicket,
  MatchmakingTicketStatus,
} from "../../entities/MatchmakingTicket.js";
import { ProgressService } from "./ProgressService.js";
import {
  BattlePassAwardPersistenceResult,
  BattlePassProgressService,
} from "./BattlePassProgressService.js";
import { ChestSlotProgressService } from "./ChestSlotProgressService.js";
import {
  VictoryGoldAwardPersistenceResult,
  VictoryGoldProgressService,
} from "./VictoryGoldProgressService.js";
import { getClanService } from "../Factories/ClanFactory.js";
import { getClanWarService } from "../Factories/ClanWarFactory.js";
import { ClanWarBattleSettlementDTO } from "../DTOs/ClanWarDTO.js";
import { isClanWarModeId } from "../ClanWar/ClanWarModes.js";
import { isFriendlyModeId } from "../Friends/FriendlyModes.js";
import type { ClanWarTicketContext } from "./MatchmakingService.js";

/** Called with the human players of a match once it is closed (any outcome). */
export type BattleEndedListener = (userIds: number[]) => void;

/**
 * Default listener: friends of both players see them leave the battle. Loaded
 * lazily so this service (and its tests) never pull the social module in at
 * import time.
 */
const notifyFriendsBattleEnded: BattleEndedListener = (userIds) => {
  void import("../Factories/FriendFactory.js")
    .then((mod) => mod.getFriendStatusService().onBattleEnded(userIds))
    .catch(() => undefined);
};

export interface BattleMatchPlayerSettlementSummary {
  userId: number;
  battlePass: BattlePassAwardPersistenceResult | null;
  victoryGold: VictoryGoldAwardPersistenceResult | null;
  chestSlotAwardedChestId: string;
  /** Present only for clan war matches. */
  clanWar?: ClanWarBattleSettlementDTO | null;
}

export interface BattleMatchSettlementSummary {
  players: BattleMatchPlayerSettlementSummary[];
}

export class BattleMatchSettlementService {
  constructor(
    private readonly matchRepo: Repository<BattleMatch>,
    private readonly ticketRepo: Repository<MatchmakingTicket>,
    private readonly progressService: ProgressService,
    private readonly battlePassProgressService: BattlePassProgressService,
    private readonly chestSlotProgressService: ChestSlotProgressService,
    private readonly victoryGoldProgressService: VictoryGoldProgressService,
    private readonly onBattleEnded: BattleEndedListener = notifyFriendsBattleEnded,
  ) {}

  async finalizeFromSimulation(
    match: BattleMatch,
    session: BattleSession,
    result: BattleResult,
  ): Promise<BattleMatchSettlementSummary> {
    let summary: BattleMatchSettlementSummary = { players: [] };

    if (match.status === BattleMatchStatus.ACTIVE) {
      match.status = BattleMatchStatus.FINISHED;
      match.endedAt = new Date();

      if (result.winnerTeam === BattleTeam.Player1) {
        match.winnerUserId = match.player1.id;
      } else if (result.winnerTeam === BattleTeam.Player2 && match.player2) {
        match.winnerUserId = match.player2.id;
      } else {
        match.winnerUserId = null;
      }

      // Friendly battles pay nothing at all. Clan war battles pay war fame and
      // consume a war deck instead of trophies / battle pass / chest / victory gold.
      const friendly = isFriendlyModeId(match.modeId);
      summary = friendly
        ? this.applyFriendlySettlement(match)
        : isClanWarModeId(match.modeId)
          ? await this.applyClanWarSettlement(match)
          : await this.applyTrophiesFromResult(match, session, result);
      await this.matchRepo.save(match);
      if (!friendly) this.refreshClanScores(summary.players.map((p) => p.userId));
    }

    await this.releaseMatchmakingTickets(match);
    this.notifyBattleEnded(match);
    return summary;
  }

  async finalizeAsDraw(match: BattleMatch): Promise<void> {
    if (match.status === BattleMatchStatus.ACTIVE) {
      match.status = BattleMatchStatus.FINISHED;
      match.endedAt = new Date();
      match.winnerUserId = null;
      if (isFriendlyModeId(match.modeId)) this.keepStartTrophies(match);
      await this.matchRepo.save(match);
    }

    await this.releaseMatchmakingTickets(match);
    this.notifyBattleEnded(match);
  }

  async finalizeAsCancelled(match: BattleMatch): Promise<void> {
    if (
      match.status === BattleMatchStatus.ACTIVE ||
      match.status === BattleMatchStatus.PENDING
    ) {
      match.status = BattleMatchStatus.CANCELLED;
      match.endedAt = new Date();
      match.winnerUserId = null;
      await this.matchRepo.save(match);
    }

    await this.releaseMatchmakingTickets(match);
    this.notifyBattleEnded(match);
  }

  /**
   * Friendly battle: ZERO progression. No trophies, wins/losses, battle pass,
   * chest slot, victory gold, trophy road or clan score; the match row (and
   * its replay) stay, with trophiesEnd = trophiesStart so history shows 0.
   */
  private applyFriendlySettlement(match: BattleMatch): BattleMatchSettlementSummary {
    this.keepStartTrophies(match);
    const humans = [match.player1, match.player2].filter(
      (p): p is NonNullable<typeof p> => !!p && typeof p.id === "number",
    );
    return {
      players: humans.map((user) => ({
        userId: user.id,
        battlePass: null,
        victoryGold: null,
        chestSlotAwardedChestId: "",
      })),
    };
  }

  private keepStartTrophies(match: BattleMatch): void {
    match.player1TrophiesEnd = match.player1TrophiesStart ?? 0;
    match.player2TrophiesEnd = match.player2TrophiesStart ?? 0;
  }

  private notifyBattleEnded(match: BattleMatch): void {
    const userIds = [match.player1?.id, match.player2?.id].filter(
      (id): id is number => typeof id === "number" && id > 0,
    );
    if (!userIds.length) return;
    try {
      this.onBattleEnded(userIds);
    } catch {
      /* best effort */
    }
  }

  private async applyTrophiesFromResult(
    match: BattleMatch,
    session: BattleSession,
    result: BattleResult,
  ): Promise<BattleMatchSettlementSummary> {
    if (!match.player1) {
      return { players: [] };
    }

    const trophyOutcome = session.getTrophyOutcome(result);
    const players: BattleMatchPlayerSettlementSummary[] = [];

    const p1Id = match.player1.id;
    const p1Before = await this.progressService.get(p1Id);
    const p1Final = Math.max(0, p1Before.trophies + trophyOutcome.player1Delta);
    const p1Progress = await this.progressService.registerBattleResult(p1Id, {
      isWin: trophyOutcome.winnerTeam === BattleTeam.Player1,
      isThreeCrownWin:
        trophyOutcome.winnerTeam === BattleTeam.Player1 &&
        trophyOutcome.player1ThreeCrownWin,
      resultingTrophies: p1Final,
      isDraw: trophyOutcome.winnerTeam === null,
    });
    const p1BattlePass =
      await this.battlePassProgressService.registerMatchReward(
        p1Id,
        match.matchId,
        {
          isWin: trophyOutcome.winnerTeam === BattleTeam.Player1,
          isThreeCrownWin:
            trophyOutcome.winnerTeam === BattleTeam.Player1 &&
            trophyOutcome.player1ThreeCrownWin,
        },
      );
    const p1ChestSlot =
      await this.chestSlotProgressService.registerMatchReward(
        p1Id,
        match.matchId,
        {
          isWin: trophyOutcome.winnerTeam === BattleTeam.Player1,
        },
      );
    const p1VictoryGold =
      await this.victoryGoldProgressService.registerMatchReward(
        p1Id,
        match.matchId,
        {
          isWin: trophyOutcome.winnerTeam === BattleTeam.Player1,
          arenaId: match.arenaId,
        },
      );

    players.push({
      userId: p1Id,
      battlePass: p1BattlePass,
      victoryGold: p1VictoryGold,
      chestSlotAwardedChestId: p1ChestSlot.awardedChestId,
    });

    match.player1TrophiesEnd = p1Progress.trophies;

    if (match.player2) {
      const p2Id = match.player2.id;
      const p2Before = await this.progressService.get(p2Id);
      const p2Final = Math.max(
        0,
        p2Before.trophies + trophyOutcome.player2Delta,
      );
      const p2Progress = await this.progressService.registerBattleResult(p2Id, {
        isWin: trophyOutcome.winnerTeam === BattleTeam.Player2,
        isThreeCrownWin:
          trophyOutcome.winnerTeam === BattleTeam.Player2 &&
          trophyOutcome.player2ThreeCrownWin,
        resultingTrophies: p2Final,
        isDraw: trophyOutcome.winnerTeam === null,
      });
      const p2BattlePass =
        await this.battlePassProgressService.registerMatchReward(
          p2Id,
          match.matchId,
          {
            isWin: trophyOutcome.winnerTeam === BattleTeam.Player2,
            isThreeCrownWin:
              trophyOutcome.winnerTeam === BattleTeam.Player2 &&
              trophyOutcome.player2ThreeCrownWin,
          },
        );
      const p2ChestSlot =
        await this.chestSlotProgressService.registerMatchReward(
          p2Id,
          match.matchId,
          {
            isWin: trophyOutcome.winnerTeam === BattleTeam.Player2,
          },
        );
      const p2VictoryGold =
        await this.victoryGoldProgressService.registerMatchReward(
          p2Id,
          match.matchId,
          {
            isWin: trophyOutcome.winnerTeam === BattleTeam.Player2,
            arenaId: match.arenaId,
          },
        );

      players.push({
        userId: p2Id,
        battlePass: p2BattlePass,
        victoryGold: p2VictoryGold,
        chestSlotAwardedChestId: p2ChestSlot.awardedChestId,
      });

      match.player2TrophiesEnd = p2Progress.trophies;
      return { players };
    }

    match.player2TrophiesEnd = Math.max(
      0,
      (match.player2TrophiesStart ?? 0) + trophyOutcome.player2Delta,
    );

    return { players };
  }

  /**
   * Clan war result. The race/clan each player fights for was stored on their
   * matchmaking ticket at queue time, so it is read here, before the tickets
   * are released. A failure is logged and never blocks closing the match.
   */
  private async applyClanWarSettlement(
    match: BattleMatch,
  ): Promise<BattleMatchSettlementSummary> {
    const humans = [match.player1, match.player2].filter(
      (p): p is NonNullable<typeof p> => !!p && typeof p.id === "number",
    );

    let warResults: ClanWarBattleSettlementDTO[] = [];
    try {
      const tickets = await this.ticketRepo.find({
        where: {
          status: MatchmakingTicketStatus.MATCHED,
          match: { id: match.id },
        },
        relations: ["user"],
      });

      const contexts = new Map<number, ClanWarTicketContext>();
      for (const ticket of tickets) {
        if (
          ticket.user &&
          ticket.clanWarRaceId != null &&
          ticket.clanWarClanId != null
        ) {
          contexts.set(ticket.user.id, {
            raceId: ticket.clanWarRaceId,
            clanId: ticket.clanWarClanId,
          });
        }
      }

      warResults = await getClanWarService().registerWarBattleResult(
        match,
        match.winnerUserId ?? null,
        contexts,
      );
    } catch (error) {
      console.warn(
        `[BattleMatchSettlementService] clan war settlement failed for match=${match.matchId}`,
        error,
      );
    }

    return {
      players: humans.map((user) => ({
        userId: user.id,
        battlePass: null,
        victoryGold: null,
        chestSlotAwardedChestId: "",
        clanWar: warResults.find((r) => r.userId === user.id) ?? null,
      })),
    };
  }

  /** Clan score = sum of member trophies; refreshed after trophies change (fire-and-forget). */
  private refreshClanScores(userIds: number[]): void {
    for (const userId of userIds) {
      getClanService()
        .refreshClanScoreForUser(userId)
        .catch((err) => console.warn("[Settlement] clan score refresh failed", err));
    }
  }

  private async releaseMatchmakingTickets(match: BattleMatch): Promise<void> {
    const userIds = [match.player1?.id, match.player2?.id].filter(
      (id): id is number => typeof id === "number",
    );
    if (userIds.length === 0) return;

    const tickets = await this.ticketRepo.find({
      where: {
        status: MatchmakingTicketStatus.MATCHED,
        match: { id: match.id },
        user: { id: In(userIds) },
      },
      relations: ["match", "user"],
    });

    if (tickets.length === 0) return;

    for (const ticket of tickets) {
      ticket.status = MatchmakingTicketStatus.CANCELLED;
      ticket.match = null;
    }

    await this.ticketRepo.save(tickets);
  }
}
