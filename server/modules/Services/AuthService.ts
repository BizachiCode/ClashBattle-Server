import { z } from "zod";
import bcrypt from "bcryptjs";
import { Repository } from "typeorm";

import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { ClanMember } from "../../entities/ClanMember.js";

import { GameConfigStore } from "../Store/DataStore.js";
import { getEmojiLoadoutService } from "../Factories/EmojiLoadoutFactory.js";

import {
  toAuthProfileDTO,
  toAuthCurrencyDTO,
  toAuthUnitDTO,
  toAuthDeckStateDTO
} from "../Mappers/AuthDTOMapper.js";

import {
  AuthResult,
  AuthClanSnapshotResult,
} from "../DTOs/AuthDTO.js";

import { getMaxDecks, validatePassword } from "../Auth/AccountPolicy.js";
import { applySeasonRollover, currentTrophyRoadSeasonId } from "./TrophyRoadSeason.js";
import {
  AccessTokenPayload,
  passwordVersion,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from "../Auth/SessionTokens.js";

const emailSchema = z.string().email();

/**
 * Throws the password policy error code (PASSWORD_TOO_SHORT, ...) for a NEW
 * password. Login never runs this: a policy change must not lock out accounts
 * created under the previous rules.
 */
function assertNewPassword(password: string): void {
  const error = validatePassword(password);
  if (error) throw new Error(error);
}

/**
 * Thrown by the auth flow when a banned account tries to authenticate.
 * Carries the operator-facing reason and the lift-time ISO string (or
 * <c>null</c> for permanent bans) so the routes can surface them to the
 * client; the Unity ban screen renders both fields verbatim.
 */
export class BannedAccountError extends Error {
  constructor(
    public readonly banReason: string,
    public readonly bannedUntilIso: string | null,
  ) {
    super("ACCOUNT_BANNED");
    this.name = "BannedAccountError";
  }
}

export class AuthService {
  constructor(
    private userRepo: Repository<User>,
    private profileRepo: Repository<PlayerProfile>,
    private currencyRepo: Repository<PlayerCurrency>,
    private unitRepo: Repository<PlayerUnit>,
    private deckRepo: Repository<PlayerDeck>,
    private progressRepo: Repository<PlayerProgress>,
    private clanMemberRepo: Repository<ClanMember>
  ) {}

  // ----------------------------------------------------
  // Bootstrap
  // ----------------------------------------------------
  async bootstrapFromUser(user: User): Promise<AuthResult> {
    // A user banned AFTER their JWT was issued must not be allowed to
    // resurrect their session via bootstrap/refresh. The client treats
    // ACCOUNT_BANNED as a terminal error and shows the ban screen.
    this.assertNotBanned(user);

    const profile = await this.ensureProfile(user);
    await this.ensureInitialState(user);

    const token = this.signToken(user.id, user.email);
    return await this.buildResult(token, user, profile);
  }

  async bootstrapByUserId(userId: number): Promise<AuthResult> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new Error("USER_NOT_FOUND");
    return this.bootstrapFromUser(user);
  }

  /**
   * Exchanges a refresh token (kept on the device instead of the password)
   * for a fresh access + refresh token pair and the full bootstrap payload.
   * Fails with INVALID_REFRESH_TOKEN when the token is expired, forged, of the
   * wrong type, or was issued before the account's password changed (for
   * example a guest that later linked an email). Bans are enforced here too.
   */
  async refreshSession(refreshToken: string): Promise<AuthResult> {
    const payload = verifyRefreshToken(refreshToken);
    if (!payload) throw new Error("INVALID_REFRESH_TOKEN");

    const user = await this.userRepo.findOne({ where: { id: payload.id } });
    if (!user) throw new Error("INVALID_REFRESH_TOKEN");
    if (passwordVersion(user.passwordHash) !== payload.pwv) throw new Error("INVALID_REFRESH_TOKEN");

    return this.bootstrapFromUser(user);
  }

  // ----------------------------------------------------
  // Register / Login
  // ----------------------------------------------------
  async registerWithEmail(email: string, password: string): Promise<AuthResult> {
    if (!emailSchema.safeParse(email).success) throw new Error("INVALID_EMAIL");
    assertNewPassword(password);

    const existing = await this.userRepo.findOne({ where: { email } });
    if (existing) throw new Error("EMAIL_ALREADY_IN_USE");

    const passwordHash = await bcrypt.hash(password, 10);

    const user = this.userRepo.create({
      email,
      passwordHash,
      isGuest: false,
      isBanned: false,
      bannedUntil: null,
      banReason: null,
    });
    await this.userRepo.save(user);

    const profile = await this.ensureProfile(user);
    await this.ensureInitialState(user);

    const token = this.signToken(user.id, user.email);
    return await this.buildResult(token, user, profile);
  }

  /**
   * Upgrades a GUEST account to an email/password login in place: same user id,
   * so every bit of progress is kept. Returns a fresh AuthResult (new token).
   */
  async linkEmailToGuest(userId: number, email: string, password: string): Promise<AuthResult> {
    if (!emailSchema.safeParse(email).success) throw new Error("INVALID_EMAIL");
    assertNewPassword(password);

    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new Error("USER_NOT_FOUND");
    if (!user.isGuest) throw new Error("ALREADY_LINKED");
    this.assertNotBanned(user);

    const existing = await this.userRepo.findOne({ where: { email } });
    if (existing && existing.id !== userId) throw new Error("EMAIL_ALREADY_IN_USE");

    user.email = email;
    user.passwordHash = await bcrypt.hash(password, 10);
    user.isGuest = false;
    // The device id was the guest's only credential; drop it so /auth/guest
    // can no longer re-hydrate this (now registered) account.
    user.guestDeviceId = null;
    await this.userRepo.save(user);

    const profile = await this.ensureProfile(user);
    await this.ensureInitialState(user);

    const token = this.signToken(user.id, user.email);
    return await this.buildResult(token, user, profile);
  }

  async loginWithEmail(email: string, password: string): Promise<AuthResult> {
    if (!emailSchema.safeParse(email).success) throw new Error("INVALID_CREDENTIALS");
    if (typeof password !== "string" || password.length === 0) throw new Error("INVALID_CREDENTIALS");

    const user = await this.userRepo.findOne({
      where: { email },
      relations: ["profile"],
    });

    if (!user) throw new Error("INVALID_CREDENTIALS");
    this.assertNotBanned(user);

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) throw new Error("INVALID_CREDENTIALS");

    const profile = await this.ensureProfile(user);
    await this.ensureInitialState(user);

    const token = this.signToken(user.id, user.email);
    return await this.buildResult(token, user, profile);
  }

  async loginAsGuest(deviceId?: string | null): Promise<AuthResult> {
    const cleanDeviceId =
      typeof deviceId === "string" && deviceId.trim().length > 0
        ? deviceId.trim().slice(0, 64)
        : null;

    // Reuse the existing guest account for this device when possible. We
    // only re-hydrate guests - a `deviceId` collision against a registered
    // account is ignored on purpose so abandoned device ids can't take
    // over real accounts (shouldn't happen because the column is unique,
    // but we double-check the isGuest flag).
    if (cleanDeviceId) {
      const existing = await this.userRepo.findOne({
        where: { guestDeviceId: cleanDeviceId },
      });
      if (existing && existing.isGuest) {
        this.assertNotBanned(existing);
        const profile = await this.ensureProfile(existing);
        await this.ensureInitialState(existing);
        const token = this.signToken(existing.id, existing.email);
        return await this.buildResult(token, existing, profile);
      }
    }

    const guestEmail = `guest_${Date.now()}_${Math.floor(Math.random() * 999999)}@guest.local`;

    const user = this.userRepo.create({
      email: guestEmail,
      passwordHash: "",
      isGuest: true,
      guestDeviceId: cleanDeviceId,
      isBanned: false,
      bannedUntil: null,
      banReason: null,
    });
    await this.userRepo.save(user);

    const profile = await this.ensureProfile(user);
    await this.ensureInitialState(user);

    const token = this.signToken(user.id, user.email);
    return await this.buildResult(token, user, profile);
  }

  // ----------------------------------------------------
  // Token
  // ----------------------------------------------------
  /** Verifies an ACCESS token (refresh tokens are rejected). */
  verifyToken(token: string | undefined | null): AccessTokenPayload | null {
    return verifyAccessToken(token);
  }

  private signToken(userId: number, email: string): string {
    return signAccessToken(userId, email);
  }

  // ----------------------------------------------------
  // Profile & Initial State
  // ----------------------------------------------------
  private async ensureProfile(user: User): Promise<PlayerProfile> {
    let profile = await this.profileRepo.findOne({
      where: { user: { id: user.id } },
    });

    if (!profile) {
      const nickname = this.generateNickname();

      profile = this.profileRepo.create({
        user,
        nickname,
        displayName: nickname,
        level: 1,
        exp: 0,
        clanName: null,
        clanTag: null,
      });

      await this.profileRepo.save(profile);
    }

    return profile;
  }

  private async ensureInitialState(user: User): Promise<void> {
    const gameConfig = GameConfigStore.tryGet();
    if (!gameConfig) {
      console.warn("[AuthService] GameConfig not loaded; skipping bootstrap.");
      return;
    }

    await this.ensureInitialCurrencies(user, gameConfig);
    await this.ensureInitialUnits(user, gameConfig);
    await this.ensureInitialDecks(user, gameConfig);
    await this.ensureInitialProgress(user);
  }

  // -------------------- Initial Currencies --------------------
  private async ensureInitialCurrencies(user: User, cfg: any): Promise<void> {
    const count = await this.currencyRepo.count({ where: { user: { id: user.id } } });
    if (count > 0 || !cfg.currenciesInitial) return;

    const entries: PlayerCurrency[] = [];
    for (const c of cfg.currenciesInitial) {
      if (!c.currencyId) continue;
      entries.push(this.currencyRepo.create({
        user,
        currencyId: c.currencyId,
        amount: String(Math.max(0, c.initialAmount)),
      }));
    }

    if (entries.length > 0) {
      await this.currencyRepo.save(entries);
    }
  }

  // -------------------- Initial Units --------------------
  private async ensureInitialUnits(user: User, cfg: any): Promise<void> {
    const count = await this.unitRepo.count({ where: { user: { id: user.id } } });
    if (count > 0 || !cfg.initialCards) return;

    const entries: PlayerUnit[] = [];
    for (const card of cfg.initialCards) {
      if (!card.unitId) continue;
      entries.push(this.unitRepo.create({
        user,
        unitId: card.unitId,
        level: Math.max(1, card.level),
        copies: Math.max(0, card.ownedCopies),
      }));
    }

    if (entries.length > 0) {
      await this.unitRepo.save(entries);
    }
  }

  // -------------------- Initial Decks --------------------
  private async ensureInitialDecks(user: User, cfg: any): Promise<void> {
    const maxDecks = getMaxDecks();
    const existing = await this.deckRepo.find({ where: { user: { id: user.id } } });
    if (existing.length > 0) {
      // AccountSettings.maxDecks was raised after this account was created:
      // add the missing empty deck slots. Extra decks from a lowered value are
      // kept (never delete player data); the client only shows maxDecks decks.
      const taken = new Set(existing.map((d) => d.index));
      const missing: PlayerDeck[] = [];
      for (let i = 0; i < maxDecks; i++) {
        if (taken.has(i)) continue;
        missing.push(this.deckRepo.create({
          user,
          index: i,
          name: `Deck ${i + 1}`,
          cardIds: [],
          isActive: false,
        }));
      }
      if (missing.length > 0) await this.deckRepo.save(missing);
      return;
    }

    const deckCardIds: string[] = [];

    if (cfg.initialDeckUnitIds?.length > 0) {
      for (const id of cfg.initialDeckUnitIds) {
        if (!id) continue;
        if (!deckCardIds.includes(id)) {
          deckCardIds.push(id);
          if (cfg.deckRequiredCards > 0 && deckCardIds.length >= cfg.deckRequiredCards) break;
        }
      }
    }

    const decksToSave: PlayerDeck[] = [];

    decksToSave.push(this.deckRepo.create({
      user,
      index: 0,
      name: "Deck 1",
      cardIds: deckCardIds,
      isActive: true,
    }));

    for (let i = 1; i < maxDecks; i++) {
      decksToSave.push(this.deckRepo.create({
        user,
        index: i,
        name: `Deck ${i + 1}`,
        cardIds: [],
        isActive: false,
      }));
    }

    if (decksToSave.length > 0) {
      await this.deckRepo.save(decksToSave);
    }
  }

  // -------------------- Initial Progress --------------------
  private async ensureInitialProgress(user: User): Promise<void> {
    let progress = await this.progressRepo.findOne({
      where: { user: { id: user.id } },
    });

    if (!progress) {
      progress = this.progressRepo.create({
        user,
        trophies: 0,
        bestTrophies: 0,
        wins: 0,
        losses: 0,
        threeCrownWins: 0,
        winStreak: 0,
        bestWinStreak: 0,
      });

      await this.progressRepo.save(progress);
    } else if (applySeasonRollover(progress, currentTrophyRoadSeasonId())) {
      // New season since the last session: the season trophy reset is applied
      // before the bootstrap payload reads the trophies.
      await this.progressRepo.save(progress);
    }
  }

  // ----------------------------------------------------
  // Helpers
  // ----------------------------------------------------
  private generateNickname(): string {
    return `Player-${Math.floor(100000 + Math.random() * 900000)}`;
  }

  /**
   * A ban is active while isBanned is set and bannedUntil is either null
   * (permanent) or in the future. Same rule as PresenceRoom and BattleRoom.
   */
  static isBanActive(user: Pick<User, "isBanned" | "bannedUntil">, nowMs: number = Date.now()): boolean {
    if (!user.isBanned) return false;
    return !user.bannedUntil || user.bannedUntil.getTime() > nowMs;
  }

  private assertNotBanned(user: User): void {
    if (!AuthService.isBanActive(user)) return;
    throw new BannedAccountError(
      user.banReason ?? "Banned",
      user.bannedUntil ? user.bannedUntil.toISOString() : null,
    );
  }

  // ----------------------------------------------------
  // Result Builder (Uses Mappers)
  // ----------------------------------------------------
  private async buildResult(
    token: string,
    user: User,
    profile: PlayerProfile
  ): Promise<AuthResult> {

    const progress = await this.progressRepo.findOne({
      where: { user: { id: user.id } },
    });

    const currencies = await this.currencyRepo.find({
      where: { user: { id: user.id } },
    });

    const units = await this.unitRepo.find({
      where: { user: { id: user.id } },
    });

    const decks = await this.deckRepo.find({
      where: { user: { id: user.id } },
      order: { index: "ASC" },
    });

    const clanMember = await this.clanMemberRepo.findOne({
      where: { user: { id: user.id } },
      relations: ["clan"],
    });

    const clanSnapshot = this.buildClanSnapshot(clanMember, progress);

    const emojiLoadout = await getEmojiLoadoutService().getLoadout(user.id);

    return {
      token,
      refreshToken: signRefreshToken(user.id, user.passwordHash),
      userId: user.id,
      profile: toAuthProfileDTO(profile, progress),
      clan: clanSnapshot,
      currencies: toAuthCurrencyDTO(currencies),
      units: toAuthUnitDTO(units),
      deckState: toAuthDeckStateDTO(decks),
      emojiLoadout: { emojiIds: emojiLoadout.emojiIds },
    };
  }

  private buildClanSnapshot(
    member: ClanMember | null,
    progress: PlayerProgress | null
  ): AuthClanSnapshotResult | null {
    if (!member?.clan) {
      return null;
    }

    return {
      clanId: member.clan.id,
      clanTag: member.clan.tag ?? "",
      clanName: member.clan.name ?? "",
      badgeId: member.clan.badgeId ?? "",
      totalScore: Number(member.clan.totalScore ?? 0),
      myRole: this.mapClanRoleToInt(member.role),
      myTrophies: Number(progress?.trophies ?? 0),
    };
  }

  private mapClanRoleToInt(role: string): number {
    switch (String(role ?? "").toLowerCase()) {
      case "leader":
        return 3;
      case "co_leader":
        return 2;
      case "elder":
        return 1;
      default:
        return 0;
    }
  }
}
