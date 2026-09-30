import { In, Repository } from "typeorm";
import {
  Friendship,
  FRIENDSHIP_ACCEPTED,
  FRIENDSHIP_PENDING,
  friendshipPairKey,
} from "../../entities/Friendship.js";
import { BlockedUser } from "../../entities/BlockedUser.js";
import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { ClanMember } from "../../entities/ClanMember.js";
import type {
  BlockRecord,
  FriendEdgeRecord,
  FriendRepository,
  PlayerCardRecord,
} from "../Ports/SocialPorts.js";

/** Load-test accounts never show up in social search (same rule as the leaderboard). */
const BOT_EMAIL_PATTERN = "%@stress.local";

/** MySQL / MariaDB duplicate key error. */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { code?: string; errno?: number } | null;
  return e?.code === "ER_DUP_ENTRY" || e?.errno === 1062;
}

function toEdge(row: Friendship): FriendEdgeRecord {
  return {
    id: row.id,
    requesterId: row.requesterId,
    addresseeId: row.addresseeId,
    status: row.status,
    createdAt: row.createdAt ?? new Date(),
  };
}

function toBlock(row: BlockedUser): BlockRecord {
  return { blockerId: row.blockerId, blockedId: row.blockedId, createdAt: row.createdAt ?? new Date() };
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

function validIds(ids: number[]): number[] {
  return [...new Set((ids ?? []).filter((id) => Number.isInteger(id) && id > 0))];
}

export class TypeOrmFriendRepository implements FriendRepository {
  constructor(
    private readonly friendshipRepo: Repository<Friendship>,
    private readonly blockRepo: Repository<BlockedUser>,
    private readonly userRepo: Repository<User>,
    private readonly profileRepo: Repository<PlayerProfile>,
    private readonly memberRepo: Repository<ClanMember>,
  ) {}

  // ---------------- edges ----------------

  async findEdgeBetween(a: number, b: number): Promise<FriendEdgeRecord | null> {
    const row = await this.friendshipRepo.findOne({ where: { pairKey: friendshipPairKey(a, b) } });
    return row ? toEdge(row) : null;
  }

  async findEdgeById(id: number): Promise<FriendEdgeRecord | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = await this.friendshipRepo.findOne({ where: { id } });
    return row ? toEdge(row) : null;
  }

  async listEdgesOf(userId: number, status: string): Promise<FriendEdgeRecord[]> {
    const rows = await this.friendshipRepo.find({
      where: [
        { requesterId: userId, status },
        { addresseeId: userId, status },
      ],
    });
    return rows.map(toEdge);
  }

  async listEdgesBetween(userId: number, otherIds: number[]): Promise<FriendEdgeRecord[]> {
    const keys = validIds(otherIds).map((id) => friendshipPairKey(userId, id));
    if (!keys.length) return [];
    const rows = await this.friendshipRepo.find({ where: { pairKey: In(keys) } });
    return rows.map(toEdge);
  }

  countAccepted(userId: number): Promise<number> {
    return this.friendshipRepo.count({
      where: [
        { requesterId: userId, status: FRIENDSHIP_ACCEPTED },
        { addresseeId: userId, status: FRIENDSHIP_ACCEPTED },
      ],
    });
  }

  countPendingOutgoing(userId: number): Promise<number> {
    return this.friendshipRepo.count({ where: { requesterId: userId, status: FRIENDSHIP_PENDING } });
  }

  async insertPendingEdge(requesterId: number, addresseeId: number): Promise<FriendEdgeRecord | null> {
    try {
      const row = await this.friendshipRepo.save(
        this.friendshipRepo.create({
          requesterId,
          addresseeId,
          pairKey: friendshipPairKey(requesterId, addresseeId),
          status: FRIENDSHIP_PENDING,
          respondedAt: null,
        }),
      );
      return toEdge(row);
    } catch (err) {
      if (isDuplicateKey(err)) return null;
      throw err;
    }
  }

  async acceptPendingEdge(id: number): Promise<boolean> {
    const result = await this.friendshipRepo
      .createQueryBuilder()
      .update(Friendship)
      .set({ status: FRIENDSHIP_ACCEPTED, respondedAt: new Date() })
      .where("id = :id", { id })
      .andWhere("status = :pending", { pending: FRIENDSHIP_PENDING })
      .execute();
    return (result.affected ?? 0) > 0;
  }

  async deleteEdge(id: number, expectedStatus?: string): Promise<boolean> {
    const qb = this.friendshipRepo.createQueryBuilder().delete().from(Friendship).where("id = :id", { id });
    if (expectedStatus) qb.andWhere("status = :status", { status: expectedStatus });
    const result = await qb.execute();
    return (result.affected ?? 0) > 0;
  }

  // ---------------- blocks ----------------

  async hasBlock(blockerId: number, blockedId: number): Promise<boolean> {
    return (await this.blockRepo.count({ where: { blockerId, blockedId } })) > 0;
  }

  async listBlocksBy(blockerId: number): Promise<BlockRecord[]> {
    const rows = await this.blockRepo.find({ where: { blockerId }, order: { createdAt: "DESC" } });
    return rows.map(toBlock);
  }

  async listBlocksBetween(userId: number, otherIds: number[]): Promise<BlockRecord[]> {
    const ids = validIds(otherIds);
    if (!ids.length) return [];
    const rows = await this.blockRepo.find({
      where: [
        { blockerId: userId, blockedId: In(ids) },
        { blockerId: In(ids), blockedId: userId },
      ],
    });
    return rows.map(toBlock);
  }

  async insertBlock(blockerId: number, blockedId: number): Promise<void> {
    try {
      await this.blockRepo.save(this.blockRepo.create({ blockerId, blockedId }));
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
    }
  }

  async deleteBlock(blockerId: number, blockedId: number): Promise<boolean> {
    const result = await this.blockRepo.delete({ blockerId, blockedId });
    return (result.affected ?? 0) > 0;
  }

  // ---------------- players ----------------

  async userExists(userId: number): Promise<boolean> {
    if (!Number.isInteger(userId) || userId <= 0) return false;
    return (await this.userRepo.count({ where: { id: userId } })) > 0;
  }

  async getCards(userIds: number[]): Promise<Map<number, PlayerCardRecord>> {
    const ids = validIds(userIds);
    const cards = new Map<number, PlayerCardRecord>();
    if (!ids.length) return cards;

    const [profiles, clans] = await Promise.all([
      this.profileRepo
        .createQueryBuilder("p")
        .innerJoin("p.user", "u")
        .leftJoin("u.progress", "pp")
        .select("u.id", "userId")
        .addSelect("p.displayName", "displayName")
        .addSelect("p.nickname", "nickname")
        .addSelect("p.level", "level")
        .addSelect("p.lastSeenAt", "lastSeenAt")
        .addSelect("pp.trophies", "trophies")
        .where("u.id IN (:...ids)", { ids })
        .getRawMany(),
      this.loadClans(ids),
    ]);

    for (const row of profiles) {
      const userId = Number(row.userId);
      if (!Number.isInteger(userId) || userId <= 0) continue;
      const clan = clans.get(userId);
      cards.set(userId, {
        userId,
        displayName: String(row.displayName || row.nickname || "Player"),
        level: Math.max(1, Number(row.level) || 1),
        trophies: Math.max(0, Number(row.trophies) || 0),
        clanId: clan?.clanId ?? 0,
        clanName: clan?.clanName ?? "",
        clanBadgeId: clan?.badgeId ?? "",
        lastSeenAt: toDate(row.lastSeenAt),
      });
    }
    return cards;
  }

  async searchByNamePrefix(prefix: string, excludeUserId: number, limit: number): Promise<PlayerCardRecord[]> {
    const clean = String(prefix ?? "").trim();
    if (!clean) return [];

    // Escaped LIKE prefix: '%', '_' and '\' in the query match literally.
    const pattern = clean.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    const rows = await this.profileRepo
      .createQueryBuilder("p")
      .innerJoin("p.user", "u")
      .leftJoin("u.progress", "pp")
      .select("u.id", "userId")
      .where("(p.displayName LIKE :pattern OR p.nickname LIKE :pattern)", { pattern })
      .andWhere("u.id != :self", { self: excludeUserId })
      .andWhere("u.email NOT LIKE :botPattern", { botPattern: BOT_EMAIL_PATTERN })
      .orderBy("pp.trophies", "DESC")
      .addOrderBy("u.id", "ASC")
      .limit(Math.max(1, Math.min(50, Math.floor(limit))))
      .getRawMany();

    const ids = rows.map((r) => Number(r.userId)).filter((id) => Number.isInteger(id) && id > 0);
    const cards = await this.getCards(ids);
    return ids.map((id) => cards.get(id)).filter((c): c is PlayerCardRecord => !!c);
  }

  async getClanIds(userIds: number[]): Promise<Map<number, number>> {
    const clans = await this.loadClans(validIds(userIds));
    const result = new Map<number, number>();
    for (const [userId, clan] of clans) result.set(userId, clan.clanId);
    return result;
  }

  async touchLastSeen(userId: number, at: Date): Promise<void> {
    // Query-builder UPDATE without listeners: lastSeenAt is bookkeeping and must
    // not wake the presence profile subscriber.
    await this.profileRepo
      .createQueryBuilder()
      .update(PlayerProfile)
      .set({ lastSeenAt: at })
      .where("userId = :userId", { userId })
      .callListeners(false)
      .execute();
  }

  private async loadClans(
    ids: number[],
  ): Promise<Map<number, { clanId: number; clanName: string; badgeId: string }>> {
    const result = new Map<number, { clanId: number; clanName: string; badgeId: string }>();
    if (!ids.length) return result;

    const rows = await this.memberRepo
      .createQueryBuilder("m")
      .innerJoin("m.user", "u")
      .innerJoin("m.clan", "c")
      .select("u.id", "userId")
      .addSelect("c.id", "clanId")
      .addSelect("c.name", "clanName")
      .addSelect("c.badgeId", "badgeId")
      .where("u.id IN (:...ids)", { ids })
      .getRawMany();

    for (const row of rows) {
      const userId = Number(row.userId);
      if (!Number.isInteger(userId)) continue;
      result.set(userId, {
        clanId: Number(row.clanId) || 0,
        clanName: String(row.clanName ?? ""),
        badgeId: String(row.badgeId ?? ""),
      });
    }
    return result;
  }
}
