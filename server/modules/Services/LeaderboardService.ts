import { In, Repository, SelectQueryBuilder } from "typeorm";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { ClanMember } from "../../entities/ClanMember.js";
import {
  PlayerLeaderboardEntryDTO,
  PlayerLeaderboardResultDTO,
} from "../DTOs/LeaderboardDTO.js";

export class LeaderboardService {
  constructor(
    private progressRepo: Repository<PlayerProgress>,
    private profileRepo: Repository<PlayerProfile>,
    private memberRepo: Repository<ClanMember>
  ) {}

  async getPlayerLeaderboard(
    page = 0,
    limit = 20,
    viewerUserId = 0
  ): Promise<PlayerLeaderboardResultDTO> {
    limit = Math.min(50, Math.max(1, limit));
    page = Math.max(0, page);

    const offset = page * limit;

    // Join PlayerProgress -> User -> PlayerProfile, loading both relations.
    // pp.id is the last tie-breaker so pages never overlap or skip players.
    const [rows, totalCount] = await this.rankedQuery()
      .orderBy("pp.trophies", "DESC")
      .addOrderBy("pp.bestTrophies", "DESC")
      .addOrderBy("pp.id", "ASC")
      .skip(offset)
      .take(limit)
      .getManyAndCount();

    const players = rows.map((row, i) => this.mapEntry(row, offset + i + 1));
    const me = viewerUserId > 0 ? await this.getViewerEntry(viewerUserId) : null;

    await this.applyClans(me ? [...players, me] : players);
    return { players, totalCount, me };
  }

  /** Players that appear on the board (bots from the load test are hidden). */
  private rankedQuery(): SelectQueryBuilder<PlayerProgress> {
    return this.progressRepo
      .createQueryBuilder("pp")
      .innerJoinAndSelect("pp.user", "u")
      .innerJoinAndSelect("u.profile", "prof")
      .where("(pp.trophies > 0 OR pp.wins > 0)")
      .andWhere("u.email NOT LIKE :botPattern", { botPattern: "%@stress.local" });
  }

  /**
   * The viewer's own row with their global rank (same order as the board).
   * rank 0 = not ranked yet (no trophies and no wins).
   */
  private async getViewerEntry(userId: number): Promise<PlayerLeaderboardEntryDTO | null> {
    const row = await this.progressRepo.findOne({
      where: { user: { id: userId } },
      relations: ["user", "user.profile"],
    });
    if (!row) return null;

    const ranked = (row.trophies ?? 0) > 0 || (row.wins ?? 0) > 0;
    if (!ranked) return this.mapEntry(row, 0);

    const ahead = await this.rankedQuery()
      .andWhere(
        "(pp.trophies > :t OR (pp.trophies = :t AND pp.bestTrophies > :b) OR (pp.trophies = :t AND pp.bestTrophies = :b AND pp.id < :id))",
        { t: row.trophies ?? 0, b: row.bestTrophies ?? 0, id: row.id }
      )
      .getCount();
    return this.mapEntry(row, ahead + 1);
  }

  private mapEntry(row: PlayerProgress, rank: number): PlayerLeaderboardEntryDTO {
    const profile = row.user?.profile;
    return {
      rank,
      userId: row.user?.id ?? 0,
      nickname: profile?.displayName ?? profile?.nickname ?? "Unknown",
      level: profile?.level ?? 1,
      trophies: row.trophies ?? 0,
      bestTrophies: row.bestTrophies ?? 0,
      wins: row.wins ?? 0,
      clanName: null,
      clanTag: null,
      clanBadgeId: null,
    };
  }

  /** Clan name/tag/badge from the live membership (one query for the page). */
  private async applyClans(entries: PlayerLeaderboardEntryDTO[]): Promise<void> {
    const ids = [...new Set(entries.map((e) => e.userId))].filter((id) => id > 0);
    if (ids.length === 0) return;

    const members = await this.memberRepo.find({
      where: { user: { id: In(ids) } },
      relations: ["user", "clan"],
    });
    const byUser = new Map<number, ClanMember>();
    for (const m of members) if (m.user?.id && m.clan) byUser.set(m.user.id, m);

    for (const e of entries) {
      const clan = byUser.get(e.userId)?.clan;
      e.clanName = clan?.name ?? null;
      e.clanTag = clan?.tag ?? null;
      e.clanBadgeId = clan?.badgeId ?? null;
    }
  }
}
