// src/modules/Services/GmService.ts
//
// Game Master (GM) tooling. Read/write operations operators run from the
// /admin/gm panel: search players, grant currency / unit copies, set
// trophies, ban/unban, view recent matches, kick from active room, broadcast
// system messages. Every write goes through this service so the audit trail
// and clamping rules live in one place.

import { DataSource, FindOptionsWhere, ILike } from "typeorm";
import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { getPresenceNotifyService } from "./PresenceNotifyService.js";

export interface GmPlayerSearchHit {
  userId: number;
  email: string;
  nickname: string;
  displayName: string;
  level: number;
  trophies: number;
  bestTrophies: number;
  isBanned: boolean;
  bannedUntil: string | null;
  banReason: string | null;
  isGuest: boolean;
  createdAt: string;
}

export interface GmPlayerDetail extends GmPlayerSearchHit {
  exp: number;
  clanName: string | null;
  clanTag: string | null;
  wins: number;
  losses: number;
  winStreak: number;
  bestWinStreak: number;
  threeCrownWins: number;
  currencies: Array<{ currencyId: string; amount: number }>;
  units: Array<{ unitId: string; level: number; copies: number }>;
  recentMatches: Array<{
    matchId: string;
    arenaId: string;
    modeId: string;
    isBotMatch: boolean;
    isWin: boolean;
    isDraw: boolean;
    trophiesDelta: number;
    endedAt: string | null;
  }>;
}

export interface GmGrantResult {
  userId: number;
  currencyId?: string;
  unitId?: string;
  delta: number;
  newAmount: number;
}

export interface GmBanResult {
  userId: number;
  isBanned: boolean;
  bannedUntil: string | null;
  banReason: string | null;
}

export interface GmTrophyResult {
  userId: number;
  trophies: number;
  bestTrophies: number;
}

const MAX_SEARCH_HITS = 25;
const MAX_RECENT_MATCHES = 10;

export class GmService {
  constructor(private readonly db: DataSource) {}

  // -----------------------------------------------------------------------
  // Search & details
  // -----------------------------------------------------------------------

  /**
   * @summary Find players by email, nickname or numeric user id.
   * @returns Up to {@link MAX_SEARCH_HITS} matches (most recent first).
   */
  async searchPlayers(rawQuery: string): Promise<GmPlayerSearchHit[]> {
    const query = (rawQuery ?? "").trim();
    if (query.length === 0) return [];

    const userRepo = this.db.getRepository(User);
    const profileRepo = this.db.getRepository(PlayerProfile);

    const where: FindOptionsWhere<User>[] = [];
    const asNumber = Number(query);
    if (Number.isInteger(asNumber) && asNumber > 0) {
      where.push({ id: asNumber });
    }
    where.push({ email: ILike(`%${query}%`) });

    const users = await userRepo.find({
      where,
      take: MAX_SEARCH_HITS,
      order: { createdAt: "DESC" },
    });

    // Nickname / display name search runs through the profile table because
    // it carries those columns.
    if (users.length < MAX_SEARCH_HITS && query.length >= 2) {
      const profiles = await profileRepo.find({
        where: [
          { nickname: ILike(`%${query}%`) },
          { displayName: ILike(`%${query}%`) },
        ],
        relations: ["user"],
        take: MAX_SEARCH_HITS - users.length,
      });
      for (const p of profiles) {
        if (!p.user) continue;
        if (users.some((u) => u.id === p.user.id)) continue;
        users.push(p.user);
      }
    }

    if (users.length === 0) return [];

    const userIds = users.map((u) => u.id);
    const profiles = await profileRepo.find({
      where: userIds.map((id) => ({ user: { id } as any })),
      relations: ["user"],
    });
    const progressRepo = this.db.getRepository(PlayerProgress);
    const progressList = await progressRepo.find({
      where: userIds.map((id) => ({ user: { id } as any })),
      relations: ["user"],
    });

    const profileByUserId = new Map<number, PlayerProfile>();
    for (const p of profiles) if (p.user) profileByUserId.set(p.user.id, p);
    const progressByUserId = new Map<number, PlayerProgress>();
    for (const pr of progressList) if (pr.user) progressByUserId.set(pr.user.id, pr);

    return users.map((user) => {
      const profile = profileByUserId.get(user.id);
      const progress = progressByUserId.get(user.id);
      return {
        userId: user.id,
        email: user.email,
        nickname: profile?.nickname ?? "",
        displayName: profile?.displayName ?? "",
        level: profile?.level ?? 1,
        trophies: progress?.trophies ?? 0,
        bestTrophies: progress?.bestTrophies ?? 0,
        isBanned: !!user.isBanned,
        bannedUntil: user.bannedUntil ? user.bannedUntil.toISOString() : null,
        banReason: user.banReason ?? null,
        isGuest: !!user.isGuest,
        createdAt: user.createdAt.toISOString(),
      };
    });
  }

  /**
   * @summary Full GM-facing dump of one player: identity, progression,
   * currencies, units, and the last {@link MAX_RECENT_MATCHES} matches.
   */
  async getPlayerDetail(userId: number): Promise<GmPlayerDetail | null> {
    const user = await this.db.getRepository(User).findOne({ where: { id: userId } });
    if (!user) return null;

    const profile = await this.db.getRepository(PlayerProfile).findOne({
      where: { user: { id: userId } as any },
    });
    const progress = await this.db.getRepository(PlayerProgress).findOne({
      where: { user: { id: userId } as any },
    });
    const currencies = await this.db.getRepository(PlayerCurrency).find({
      where: { user: { id: userId } as any },
    });
    const units = await this.db.getRepository(PlayerUnit).find({
      where: { user: { id: userId } as any },
      order: { level: "DESC", copies: "DESC" },
    });
    const recentMatches = await this.db.getRepository(BattleMatch).find({
      where: [
        { player1: { id: userId } as any },
        { player2: { id: userId } as any },
      ],
      order: { endedAt: "DESC" },
      take: MAX_RECENT_MATCHES,
      relations: ["player1", "player2"],
    });

    return {
      userId: user.id,
      email: user.email,
      nickname: profile?.nickname ?? "",
      displayName: profile?.displayName ?? "",
      level: profile?.level ?? 1,
      exp: profile?.exp ?? 0,
      clanName: profile?.clanName ?? null,
      clanTag: profile?.clanTag ?? null,
      trophies: progress?.trophies ?? 0,
      bestTrophies: progress?.bestTrophies ?? 0,
      wins: progress?.wins ?? 0,
      losses: progress?.losses ?? 0,
      winStreak: progress?.winStreak ?? 0,
      bestWinStreak: progress?.bestWinStreak ?? 0,
      threeCrownWins: progress?.threeCrownWins ?? 0,
      isBanned: !!user.isBanned,
      bannedUntil: user.bannedUntil ? user.bannedUntil.toISOString() : null,
      banReason: user.banReason ?? null,
      isGuest: !!user.isGuest,
      createdAt: user.createdAt.toISOString(),
      currencies: currencies.map((c) => ({
        currencyId: c.currencyId,
        amount: Number(c.amount ?? 0),
      })),
      units: units.map((u) => ({
        unitId: u.unitId,
        level: u.level,
        copies: u.copies,
      })),
      recentMatches: recentMatches.map((m) => {
        const isP1 = m.player1?.id === userId;
        const start = isP1 ? m.player1TrophiesStart : m.player2TrophiesStart;
        const end = isP1 ? m.player1TrophiesEnd : m.player2TrophiesEnd;
        return {
          matchId: m.matchId,
          arenaId: m.arenaId ?? "",
          modeId: m.modeId ?? "",
          isBotMatch: !!m.isBotMatch,
          isWin: m.winnerUserId === userId,
          isDraw: m.winnerUserId == null,
          trophiesDelta:
            typeof start === "number" && typeof end === "number"
              ? end - start
              : 0,
          endedAt: m.endedAt ? m.endedAt.toISOString() : null,
        };
      }),
    };
  }

  // -----------------------------------------------------------------------
  // Grants
  // -----------------------------------------------------------------------

  /**
   * @summary Adds (or subtracts) currency. The new total is clamped at 0.
   */
  async grantCurrency(
    userId: number,
    currencyId: string,
    delta: number,
  ): Promise<GmGrantResult> {
    const cleanCurrency = (currencyId ?? "").trim();
    if (!cleanCurrency) throw new Error("INVALID_CURRENCY");
    if (!Number.isFinite(delta) || !Number.isInteger(delta)) {
      throw new Error("DELTA_MUST_BE_INTEGER");
    }

    const repo = this.db.getRepository(PlayerCurrency);
    let row = await repo.findOne({
      where: { user: { id: userId } as any, currencyId: cleanCurrency },
    });
    const userExists = await this.db
      .getRepository(User)
      .findOne({ where: { id: userId }, select: ["id"] });
    if (!userExists) throw new Error("USER_NOT_FOUND");

    if (!row) {
      row = repo.create({
        user: userExists,
        currencyId: cleanCurrency,
        amount: "0",
      });
    }

    const current = Number(row.amount ?? 0);
    const next = Math.max(0, current + delta);
    row.amount = String(next);
    await repo.save(row);

    await getPresenceNotifyService().pushCurrency(userId, cleanCurrency, next);

    return {
      userId,
      currencyId: cleanCurrency,
      delta: next - current,
      newAmount: next,
    };
  }

  /**
   * @summary Adds unit copies. Copies cannot go below 0.
   */
  async grantUnitCopies(
    userId: number,
    unitId: string,
    delta: number,
  ): Promise<GmGrantResult> {
    const cleanUnit = (unitId ?? "").trim();
    if (!cleanUnit) throw new Error("INVALID_UNIT");
    if (!Number.isFinite(delta) || !Number.isInteger(delta)) {
      throw new Error("DELTA_MUST_BE_INTEGER");
    }

    const repo = this.db.getRepository(PlayerUnit);
    const userExists = await this.db
      .getRepository(User)
      .findOne({ where: { id: userId }, select: ["id"] });
    if (!userExists) throw new Error("USER_NOT_FOUND");

    let row = await repo.findOne({
      where: { user: { id: userId } as any, unitId: cleanUnit },
    });

    if (!row) {
      row = repo.create({
        user: userExists,
        unitId: cleanUnit,
        level: 1,
        copies: 0,
      });
    }

    const current = row.copies ?? 0;
    const next = Math.max(0, current + delta);
    row.copies = next;
    await repo.save(row);

    await getPresenceNotifyService().pushUnit(userId, {
      unitId: cleanUnit,
      level: row.level,
      copies: next,
    });

    return {
      userId,
      unitId: cleanUnit,
      delta: next - current,
      newAmount: next,
    };
  }

  /**
   * @summary Overrides a unit's level (clamped at 1).
   */
  async setUnitLevel(
    userId: number,
    unitId: string,
    level: number,
  ): Promise<GmGrantResult> {
    const cleanUnit = (unitId ?? "").trim();
    if (!cleanUnit) throw new Error("INVALID_UNIT");
    const safeLevel = Math.max(1, Math.floor(level));

    const repo = this.db.getRepository(PlayerUnit);
    const userExists = await this.db
      .getRepository(User)
      .findOne({ where: { id: userId }, select: ["id"] });
    if (!userExists) throw new Error("USER_NOT_FOUND");

    let row = await repo.findOne({
      where: { user: { id: userId } as any, unitId: cleanUnit },
    });

    if (!row) {
      row = repo.create({
        user: userExists,
        unitId: cleanUnit,
        level: safeLevel,
        copies: 0,
      });
    } else {
      row.level = safeLevel;
    }
    await repo.save(row);

    await getPresenceNotifyService().pushUnit(userId, {
      unitId: cleanUnit,
      level: safeLevel,
      copies: row.copies,
    });

    return {
      userId,
      unitId: cleanUnit,
      delta: 0,
      newAmount: safeLevel,
    };
  }

  // -----------------------------------------------------------------------
  // Progress
  // -----------------------------------------------------------------------

  /**
   * @summary Sets a player's current trophy total. {@link bestTrophies}
   * tracks the all-time peak so it only goes up.
   */
  async setTrophies(userId: number, trophies: number): Promise<GmTrophyResult> {
    const safe = Math.max(0, Math.floor(trophies));
    const repo = this.db.getRepository(PlayerProgress);

    const userExists = await this.db
      .getRepository(User)
      .findOne({ where: { id: userId }, select: ["id"] });
    if (!userExists) throw new Error("USER_NOT_FOUND");

    let row = await repo.findOne({
      where: { user: { id: userId } as any },
    });
    if (!row) {
      row = repo.create({ user: userExists });
    }
    row.trophies = safe;
    if (safe > (row.bestTrophies ?? 0)) row.bestTrophies = safe;
    await repo.save(row);

    await getPresenceNotifyService().pushProfile(userId, { trophies: safe });

    return { userId, trophies: row.trophies, bestTrophies: row.bestTrophies };
  }

  // -----------------------------------------------------------------------
  // Moderation
  // -----------------------------------------------------------------------

  /**
   * @summary Bans a user permanently (`untilIso = null`) or for a specific
   * window. Writes the row, then asks the presence layer to kick the live
   * session so the player sees the ban screen immediately. Tokens still
   * in their pocket will hit the ACCOUNT_BANNED gate in
   * {@link AuthService.bootstrapFromUser} on the next call.
   */
  async banUser(
    userId: number,
    reason: string,
    untilIso: string | null,
  ): Promise<GmBanResult> {
    const repo = this.db.getRepository(User);
    const user = await repo.findOne({ where: { id: userId } });
    if (!user) throw new Error("USER_NOT_FOUND");

    user.isBanned = true;
    user.banReason = (reason ?? "").trim() || "Banned by GM";
    user.bannedUntil = untilIso ? new Date(untilIso) : null;
    await repo.save(user);

    const result: GmBanResult = {
      userId: user.id,
      isBanned: true,
      bannedUntil: user.bannedUntil ? user.bannedUntil.toISOString() : null,
      banReason: user.banReason,
    };

    // Fire-and-forget: an offline player has no socket to close, which is
    // fine - they get the ban gate on next login. Awaiting would just
    // delay the HTTP response for no user-visible benefit.
    getPresenceNotifyService()
      .kickBanned(userId, result.banReason ?? "Banned", result.bannedUntil)
      .catch((err) =>
        console.warn(
          `[GmService] kickBanned dispatch failed user=${userId}:`,
          err?.message ?? err,
        ),
      );

    return result;
  }

  async unbanUser(userId: number): Promise<GmBanResult> {
    const repo = this.db.getRepository(User);
    const user = await repo.findOne({ where: { id: userId } });
    if (!user) throw new Error("USER_NOT_FOUND");

    user.isBanned = false;
    user.bannedUntil = null;
    user.banReason = null;
    await repo.save(user);

    return {
      userId: user.id,
      isBanned: false,
      bannedUntil: null,
      banReason: null,
    };
  }

  /**
   * @summary Marks a user as banned and immediately tells the realtime
   * presence layer to drop their connections (handled by the caller; this
   * service only updates the DB state).
   */
  async kickUser(userId: number, reason: string): Promise<GmBanResult> {
    // Kick is implemented as a 60-second ban so the live presence room
    // tears down active sessions cleanly. Operator can re-extend if needed.
    const until = new Date(Date.now() + 60 * 1000);
    return this.banUser(userId, reason || "Kicked by GM", until.toISOString());
  }

  // -----------------------------------------------------------------------
  // Nickname rename
  // -----------------------------------------------------------------------

  async setNickname(userId: number, nickname: string): Promise<void> {
    const cleaned = (nickname ?? "").trim();
    if (cleaned.length < 2) throw new Error("NICKNAME_TOO_SHORT");
    if (cleaned.length > 32) throw new Error("NICKNAME_TOO_LONG");

    const repo = this.db.getRepository(PlayerProfile);
    const profile = await repo.findOne({
      where: { user: { id: userId } as any },
      relations: ["user"],
    });
    if (!profile) throw new Error("PROFILE_NOT_FOUND");

    profile.nickname = cleaned;
    profile.displayName = cleaned;
    await repo.save(profile);

    await getPresenceNotifyService().pushProfile(userId, { displayName: cleaned });
  }
}
