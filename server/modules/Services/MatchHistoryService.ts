import { Brackets, Repository } from "typeorm";
import { BattleMatch, BattleMatchStatus } from "../../entities/BattleMatch.js";
import { BattleReplay } from "../../entities/BattleReplay.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import {
  MatchHistoryEntryDto,
  MatchHistoryListResultDto,
} from "../DTOs/MatchHistoryDTO.js";

/**
 * @summary Builds the "last N matches" feed shown on the profile screen.
 *
 * Why a dedicated service:
 * - `/player/replays` only returns rows that actually got a replay blob; we
 *   still want to surface matches even when capture failed.
 * - The UI needs enriched fields (opponent name + trophies delta from the
 *   requester's perspective) which the replay table doesn't carry.
 */
export class MatchHistoryService {
  constructor(
    private readonly matchRepo: Repository<BattleMatch>,
    private readonly replayRepo: Repository<BattleReplay>,
    private readonly profileRepo: Repository<PlayerProfile>,
  ) {}

  async getHistory(
    userId: number,
    limit: number,
    offset: number,
  ): Promise<MatchHistoryListResultDto> {
    const clamped = Math.min(50, Math.max(1, Math.floor(limit)));
    const off = Math.max(0, Math.floor(offset));

    const qb = this.matchRepo
      .createQueryBuilder("m")
      .leftJoinAndSelect("m.player1", "p1")
      .leftJoinAndSelect("p1.profile", "p1profile")
      .leftJoinAndSelect("m.player2", "p2")
      .leftJoinAndSelect("p2.profile", "p2profile")
      .where("m.status = :status", { status: BattleMatchStatus.FINISHED })
      .andWhere(
        new Brackets((b) => {
          b.where("p1.id = :uid", { uid: userId }).orWhere("p2.id = :uid", {
            uid: userId,
          });
        }),
      )
      .orderBy("m.endedAt", "DESC")
      .addOrderBy("m.id", "DESC")
      .skip(off)
      .take(clamped);

    const [rows, total] = await qb.getManyAndCount();

    if (rows.length === 0) {
      return { total, limit: clamped, offset: off, matches: [] };
    }

    // Bulk-check replay availability so we don't N+1 the DB.
    const matchIds = rows.map((m) => m.matchId).filter(Boolean);
    const replayRows =
      matchIds.length > 0
        ? await this.replayRepo
            .createQueryBuilder("r")
            .select("r.matchId")
            .where("r.matchId IN (:...ids)", { ids: matchIds })
            .getMany()
        : [];

    const replayMatchIds = new Set(replayRows.map((r) => r.matchId));

    const matches: MatchHistoryEntryDto[] = rows.map((m) =>
      this.toDto(m, userId, replayMatchIds.has(m.matchId)),
    );

    return { total, limit: clamped, offset: off, matches };
  }

  private toDto(
    m: BattleMatch,
    userId: number,
    hasReplay: boolean,
  ): MatchHistoryEntryDto {
    const isLocalPlayer1 = m.player1?.id === userId;

    let opponentName: string;
    let opponentClanName: string | null = null;
    let opponentTrophiesStart: number;
    let trophiesStart: number;
    let trophiesEnd: number;

    if (isLocalPlayer1) {
      trophiesStart = m.player1TrophiesStart ?? 0;
      trophiesEnd = m.player1TrophiesEnd ?? trophiesStart;
      opponentTrophiesStart = m.player2TrophiesStart ?? 0;

      if (m.isBotMatch) {
        opponentName = m.botNickname ?? "Bot";
      } else {
        opponentName = m.player2?.profile?.displayName ?? "Player";
        opponentClanName = m.player2?.profile?.clanName ?? null;
      }
    } else {
      trophiesStart = m.player2TrophiesStart ?? 0;
      trophiesEnd = m.player2TrophiesEnd ?? trophiesStart;
      opponentTrophiesStart = m.player1TrophiesStart ?? 0;

      opponentName = m.player1?.profile?.displayName ?? "Player";
      opponentClanName = m.player1?.profile?.clanName ?? null;
    }

    const isWin = m.winnerUserId === userId;
    const isDraw = m.winnerUserId == null;
    const trophiesDelta = trophiesEnd - trophiesStart;

    const durationSeconds =
      m.startedAt && m.endedAt
        ? Math.max(0, Math.round((m.endedAt.getTime() - m.startedAt.getTime()) / 1000))
        : null;

    return {
      matchId: m.matchId,
      arenaId: m.arenaId,
      modeId: m.modeId,
      isLocalPlayer1,
      opponentName,
      opponentClanName,
      opponentTrophies: opponentTrophiesStart,
      isBotMatch: !!m.isBotMatch,
      isWin,
      isDraw,
      trophiesDelta,
      trophiesAfter: trophiesEnd,
      durationSeconds,
      endedAt: m.endedAt ? m.endedAt.toISOString() : null,
      hasReplay,
    };
  }
}
