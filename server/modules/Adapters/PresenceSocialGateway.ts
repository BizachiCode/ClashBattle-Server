import type { DataSource, Repository } from "typeorm";
import { BattleMatch, BattleMatchStatus } from "../../entities/BattleMatch.js";
import {
  MatchmakingTicket,
  MatchmakingTicketStatus,
} from "../../entities/MatchmakingTicket.js";
import { withAdvisoryLock } from "../Infra/DistributedLock.js";
import { FRIENDLY_MODE_PREFIX } from "../Friends/FriendlyModes.js";
import { getPresenceNotifyService } from "../Services/PresenceNotifyService.js";
import type { BattleRoomGateway } from "../Ports/BattleRoomGateway.js";
import type {
  LockRunner,
  PlayerActivityPort,
  SocialNotifier,
} from "../Ports/SocialPorts.js";
import type { SocialEventPayloadDTO } from "../DTOs/FriendDTO.js";

/**
 * A pending/active row older than this is treated as stale (server crash, lost
 * room): no battle lasts that long, and a stale row must never lock a player
 * out of friendly battles.
 */
const LIVE_MATCH_MAX_AGE_MS = 30 * 60_000;
/** A PENDING match without a room yet counts as live only right after creation. */
const PENDING_MATCH_GRACE_MS = 60_000;

interface LiveMatchRow {
  p1: number | null;
  p2: number | null;
  status: string;
  roomId: string | null;
  createdAt: Date | string;
}

/**
 * Live player state for the social features, built on the template's own
 * sources of truth: the presence rooms (online, any node, via remoteRoomCall),
 * battle_matches (in battle) and matchmaking tickets (queued).
 */
export class PresenceSocialGateway implements PlayerActivityPort, SocialNotifier {
  constructor(
    private readonly ticketRepo: Repository<MatchmakingTicket>,
    private readonly matchRepo: Repository<BattleMatch>,
    private readonly rooms: BattleRoomGateway,
  ) {}

  getOnlineUserIds(userIds: number[]): Promise<Set<number>> {
    return getPresenceNotifyService().getOnlineUserIds(userIds);
  }

  async getInBattleUserIds(userIds: number[]): Promise<Set<number>> {
    const ids = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))];
    const result = new Set<number>();
    if (!ids.length) return result;

    for (const row of await this.findLiveMatches(ids)) {
      if (!(await this.isLive(row))) continue;
      const p1 = Number(row.p1) || 0;
      const p2 = Number(row.p2) || 0;
      if (ids.includes(p1)) result.add(p1);
      if (ids.includes(p2)) result.add(p2);
    }
    return result;
  }

  async isBusy(userId: number): Promise<boolean> {
    const queued = await this.ticketRepo
      .createQueryBuilder("t")
      .where("t.userId = :userId", { userId })
      .andWhere("t.status = :status", { status: MatchmakingTicketStatus.QUEUED })
      .getCount();
    if (queued > 0) return true;

    for (const row of await this.findLiveMatches([userId])) {
      if (await this.isLive(row)) return true;
    }
    return false;
  }

  /**
   * The user's friendly match that is still being played (room alive), so a
   * client that restarted can rejoin it like a matchmaking match. Null otherwise.
   */
  async findLiveFriendlyMatchId(userId: number): Promise<string | null> {
    const rows = await this.matchRepo
      .createQueryBuilder("m")
      .select("m.matchId", "matchId")
      .addSelect("m.player1Id", "p1")
      .addSelect("m.player2Id", "p2")
      .addSelect("m.status", "status")
      .addSelect("m.colyseusRoomId", "roomId")
      .addSelect("m.createdAt", "createdAt")
      .where("m.status IN (:...statuses)", {
        statuses: [BattleMatchStatus.PENDING, BattleMatchStatus.ACTIVE],
      })
      .andWhere("m.modeId LIKE :friendly", { friendly: `${FRIENDLY_MODE_PREFIX}%` })
      .andWhere("m.createdAt >= :since", { since: new Date(Date.now() - LIVE_MATCH_MAX_AGE_MS) })
      .andWhere("(m.player1Id = :userId OR m.player2Id = :userId)", { userId })
      .orderBy("m.createdAt", "DESC")
      .limit(1)
      .getRawMany<LiveMatchRow & { matchId: string }>();

    const row = rows[0];
    return row && (await this.isLive(row)) ? row.matchId : null;
  }

  push(userIds: number[], kind: string, payload: Partial<SocialEventPayloadDTO>): void {
    const full: SocialEventPayloadDTO = {
      userId: payload.userId ?? 0,
      displayName: payload.displayName ?? "",
      requestId: payload.requestId ?? 0,
      challengeId: payload.challengeId ?? 0,
      matchId: payload.matchId ?? "",
      status: payload.status ?? "",
    };
    getPresenceNotifyService()
      .pushSocial(userIds, kind, full)
      .catch(() => undefined);
  }

  private findLiveMatches(ids: number[]): Promise<LiveMatchRow[]> {
    return this.matchRepo
      .createQueryBuilder("m")
      .select("m.player1Id", "p1")
      .addSelect("m.player2Id", "p2")
      .addSelect("m.status", "status")
      .addSelect("m.colyseusRoomId", "roomId")
      .addSelect("m.createdAt", "createdAt")
      .where("m.status IN (:...statuses)", {
        statuses: [BattleMatchStatus.PENDING, BattleMatchStatus.ACTIVE],
      })
      .andWhere("m.createdAt >= :since", { since: new Date(Date.now() - LIVE_MATCH_MAX_AGE_MS) })
      .andWhere("(m.player1Id IN (:...ids) OR m.player2Id IN (:...ids))", { ids })
      .getRawMany<LiveMatchRow>();
  }

  /** A row counts while its battle room exists (or right after creation, before the room). */
  private async isLive(row: LiveMatchRow): Promise<boolean> {
    if (row.roomId) return this.rooms.hasBattleRoom(row.roomId).catch(() => true);
    const created = new Date(row.createdAt as string).getTime();
    return Number.isFinite(created) && Date.now() - created < PENDING_MATCH_GRACE_MS;
  }
}

/** LockRunner on top of the template's DistributedLock (Redis, MySQL fallback). */
export class AdvisoryLockRunner implements LockRunner {
  constructor(private readonly dataSource: DataSource) {}

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    return withAdvisoryLock(
      { key, dataSource: this.dataSource, timeoutError: "FRIENDLY_LOCK_TIMEOUT" },
      work,
    );
  }
}
