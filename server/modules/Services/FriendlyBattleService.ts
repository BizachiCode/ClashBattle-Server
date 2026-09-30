// src/modules/Services/FriendlyBattleService.ts

import {
  CHALLENGE_ACCEPTED,
  CHALLENGE_CANCELLED,
  CHALLENGE_DECLINED,
  CHALLENGE_EXPIRED,
  CHALLENGE_PENDING,
} from "../../entities/FriendlyChallenge.js";
import { FriendSettingsStore, FriendSettingsConfig } from "../Store/FriendSettingsStore.js";
import { FriendErrors, SocialEventKinds } from "../Friends/FriendErrors.js";
import type {
  FriendlyChallengeInfoDTO,
  FriendlyChallengeListResultDTO,
} from "../DTOs/FriendDTO.js";
import type {
  ChallengeRecord,
  FriendRepository,
  FriendlyChallengeRepository,
  FriendlyMatchPort,
  LockRunner,
  PlayerActivityPort,
  PlayerCardRecord,
  SocialNotifier,
} from "../Ports/SocialPorts.js";
import { FriendService } from "./FriendService.js";

/** Accepted challenges stay listed this long so the challenger can pick up the matchId. */
const ACCEPTED_VISIBILITY_MS = 2 * 60_000;
/**
 * Expiry sweeps only touch rows this far past expiresAt. An accept that
 * started just before the deadline (room creation takes a moment) therefore
 * never races the sweep.
 */
export const CHALLENGE_EXPIRY_GRACE_MS = 5_000;

export interface FriendlyBattleDeps {
  challenges: FriendlyChallengeRepository;
  players: FriendRepository;
  friends: FriendService;
  activity: PlayerActivityPort;
  matches: FriendlyMatchPort;
  notifier: SocialNotifier;
  locks: LockRunner;
  settings?: () => FriendSettingsConfig;
  now?: () => number;
  /** Runs `work` once after `delayMs` (default: unref'd setTimeout). */
  schedule?: (delayMs: number, work: () => void) => void;
}

export interface AcceptChallengeResult {
  challenge: FriendlyChallengeInfoDTO;
  matchId: string;
}

/**
 * FriendlyBattleService
 * Friendly battles (no progression): challenge a friend or clanmate, the
 * target accepts, the server creates a "friendly_1v1" match with no queue or
 * ticket, and both clients join the normal battle room.
 *
 * Rules: not yourself, no block either way, friend OR same clan, target online
 * and not busy (queue / battle), one outgoing challenge at a time (a new one
 * cancels the previous), TTL from FriendSettings. Accept re-checks all of it,
 * because the relationship can end between the invite and the answer.
 */
export class FriendlyBattleService {
  private readonly challenges: FriendlyChallengeRepository;
  private readonly players: FriendRepository;
  private readonly friends: FriendService;
  private readonly activity: PlayerActivityPort;
  private readonly matches: FriendlyMatchPort;
  private readonly notifier: SocialNotifier;
  private readonly locks: LockRunner;
  private readonly settings: () => FriendSettingsConfig;
  private readonly now: () => number;
  private readonly schedule: (delayMs: number, work: () => void) => void;

  constructor(deps: FriendlyBattleDeps) {
    this.challenges = deps.challenges;
    this.players = deps.players;
    this.friends = deps.friends;
    this.activity = deps.activity;
    this.matches = deps.matches;
    this.notifier = deps.notifier;
    this.locks = deps.locks;
    this.settings = deps.settings ?? (() => FriendSettingsStore.get());
    this.now = deps.now ?? (() => Date.now());
    this.schedule =
      deps.schedule ??
      ((delayMs, work) => {
        const timer = setTimeout(work, delayMs);
        timer.unref?.();
      });
  }

  // ════════════════════════════════════════════
  //  CHALLENGE LIFECYCLE
  // ════════════════════════════════════════════

  async createChallenge(challengerId: number, targetId: number): Promise<FriendlyChallengeInfoDTO> {
    if (!isValidId(targetId)) throw new Error(FriendErrors.PlayerNotFound);
    if (targetId === challengerId) throw new Error(FriendErrors.CannotChallengeSelf);
    if (!(await this.players.userExists(targetId))) throw new Error(FriendErrors.PlayerNotFound);

    await this.friends.assertCanChallenge(challengerId, targetId);

    // Serialized per challenger so two quick taps can't leave two open challenges.
    return this.locks.run(`friendly:challenger:${challengerId}`, async () => {
      await this.expireStaleFor(challengerId);
      await this.expireStaleFor(targetId);

      // An open challenge between the pair (either direction) is returned as is.
      const existing = await this.challenges.findPendingBetween(challengerId, targetId);
      if (existing) return this.toDto(existing, challengerId);

      if (await this.activity.isBusy(challengerId)) throw new Error(FriendErrors.AlreadyInMatch);
      if (!(await this.matches.hasCompleteDeck(challengerId))) throw new Error(FriendErrors.DeckIncomplete);

      const online = await this.activity.getOnlineUserIds([targetId]);
      if (!online.has(targetId)) throw new Error(FriendErrors.TargetOffline);
      if (await this.activity.isBusy(targetId)) throw new Error(FriendErrors.TargetBusy);

      // One outgoing challenge at a time: the new one replaces the previous.
      for (const previous of await this.challenges.listPendingByChallenger(challengerId)) {
        if (await this.challenges.transitionFromPending(previous.id, CHALLENGE_CANCELLED)) {
          this.notifier.push([previous.targetId], SocialEventKinds.FriendlyCancelled, {
            userId: challengerId,
            challengeId: previous.id,
          });
        }
      }

      const ttlMs = this.settings().challengeTtlSeconds * 1000;
      const row = await this.challenges.insert(challengerId, targetId, new Date(this.now() + ttlMs));
      this.schedule(ttlMs + CHALLENGE_EXPIRY_GRACE_MS + 250, () => {
        this.expireOne(row.id).catch(() => undefined);
      });

      this.notifier.push([targetId], SocialEventKinds.FriendlyChallenge, {
        userId: challengerId,
        displayName: await this.friends.nameOf(challengerId),
        challengeId: row.id,
      });

      return this.toDto(row, challengerId);
    });
  }

  /** Open challenges in both directions + recently accepted ones (with their matchId). */
  async getChallenges(userId: number): Promise<FriendlyChallengeListResultDTO> {
    await this.expireStaleFor(userId);

    const nowMs = this.now();
    const rows = (await this.challenges.listVisibleFor(userId, new Date(nowMs - ACCEPTED_VISIBILITY_MS)))
      .filter((row) =>
        row.status === CHALLENGE_PENDING ? row.expiresAt.getTime() > nowMs : row.status === CHALLENGE_ACCEPTED,
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const cards = await this.players.getCards(rows.map((row) => otherSide(row, userId)));
    return { challenges: rows.map((row) => this.toDtoWith(row, userId, cards)) };
  }

  /** Target accepts: creates the match and hands the matchId to both sides. */
  async acceptChallenge(userId: number, challengeId: number): Promise<AcceptChallengeResult> {
    if (!isValidId(challengeId)) throw new Error(FriendErrors.ChallengeNotFound);

    return this.locks.run(`friendly:challenge:${challengeId}`, async () => {
      const row = await this.challenges.findById(challengeId);
      if (!row || row.targetId !== userId) throw new Error(FriendErrors.ChallengeNotFound);

      // Double tap / retry after a lost response: same match again.
      if (row.status === CHALLENGE_ACCEPTED && row.matchId) {
        return { challenge: await this.toDto(row, userId), matchId: row.matchId };
      }
      if (row.status === CHALLENGE_EXPIRED) throw new Error(FriendErrors.ChallengeExpired);
      if (row.status !== CHALLENGE_PENDING) throw new Error(FriendErrors.ChallengeNotFound);
      if (row.expiresAt.getTime() <= this.now()) {
        await this.expireRow(row);
        throw new Error(FriendErrors.ChallengeExpired);
      }

      // Revalidate everything: unfriend, block or clan leave may have happened meanwhile.
      await this.friends.assertCanChallenge(row.challengerId, userId);
      if (!(await this.matches.hasCompleteDeck(userId))) throw new Error(FriendErrors.DeckIncomplete);
      const online = await this.activity.getOnlineUserIds([row.challengerId]);
      if (!online.has(row.challengerId)) throw new Error(FriendErrors.TargetOffline);

      // Busy checks for both players run again inside, under their matchmaking locks.
      const { matchId } = await this.matches.createFriendlyMatch(row.challengerId, userId);

      if (!(await this.challenges.transitionFromPending(row.id, CHALLENGE_ACCEPTED, matchId))) {
        throw new Error(FriendErrors.ChallengeNotFound);
      }
      row.status = CHALLENGE_ACCEPTED;
      row.matchId = matchId;
      row.respondedAt = new Date(this.now());

      this.notifier.push([row.challengerId], SocialEventKinds.FriendlyAccepted, {
        userId,
        displayName: await this.friends.nameOf(userId),
        challengeId: row.id,
        matchId,
      });

      return { challenge: await this.toDto(row, userId), matchId };
    });
  }

  async declineChallenge(userId: number, challengeId: number): Promise<void> {
    await this.answerAsOneSide(userId, challengeId, "target", CHALLENGE_DECLINED, SocialEventKinds.FriendlyDeclined);
  }

  async cancelChallenge(userId: number, challengeId: number): Promise<void> {
    await this.answerAsOneSide(userId, challengeId, "challenger", CHALLENGE_CANCELLED, SocialEventKinds.FriendlyCancelled);
  }

  /**
   * The match of an accepted challenge, for either player (normally the
   * challenger after the "friendly_accepted" push or a poll).
   */
  async getAcceptedMatchId(userId: number, challengeId: number): Promise<string> {
    const row = isValidId(challengeId) ? await this.challenges.findById(challengeId) : null;
    if (!row || (row.challengerId !== userId && row.targetId !== userId))
      throw new Error(FriendErrors.ChallengeNotFound);

    if (row.status === CHALLENGE_ACCEPTED && row.matchId) return row.matchId;
    if (row.status === CHALLENGE_EXPIRED) throw new Error(FriendErrors.ChallengeExpired);
    if (row.status === CHALLENGE_PENDING) {
      if (row.expiresAt.getTime() <= this.now()) throw new Error(FriendErrors.ChallengeExpired);
      throw new Error(FriendErrors.ChallengeNotAccepted);
    }
    throw new Error(FriendErrors.ChallengeNotFound);
  }

  /** Called on block: open challenges between the two players are dropped. */
  async dropChallengesBetween(userId: number, otherId: number): Promise<void> {
    const row = await this.challenges.findPendingBetween(userId, otherId);
    if (!row || !(await this.challenges.transitionFromPending(row.id, CHALLENGE_CANCELLED))) return;

    const other = otherSide(row, userId);
    const kind = row.targetId === other ? SocialEventKinds.FriendlyCancelled : SocialEventKinds.FriendlyDeclined;
    this.notifier.push([other], kind, { userId, challengeId: row.id });
  }

  // ════════════════════════════════════════════
  //  EXPIRY
  // ════════════════════════════════════════════

  /** Lazy expiry of the user's overdue challenges (both sides are told). */
  async expireStaleFor(userId: number): Promise<void> {
    const cutoff = new Date(this.now() - CHALLENGE_EXPIRY_GRACE_MS);
    for (const row of await this.challenges.listExpiredPendingFor(userId, cutoff)) {
      await this.expireRow(row);
    }
  }

  /** Timer path: expires one challenge once its TTL (plus grace) is over. */
  async expireOne(challengeId: number): Promise<void> {
    const row = await this.challenges.findById(challengeId);
    if (!row || row.status !== CHALLENGE_PENDING) return;
    if (row.expiresAt.getTime() > this.now() - CHALLENGE_EXPIRY_GRACE_MS) return;
    await this.expireRow(row);
  }

  private async expireRow(row: ChallengeRecord): Promise<void> {
    if (!(await this.challenges.transitionFromPending(row.id, CHALLENGE_EXPIRED))) return;
    row.status = CHALLENGE_EXPIRED;
    this.notifier.push([row.challengerId], SocialEventKinds.FriendlyExpired, {
      userId: row.targetId,
      challengeId: row.id,
    });
    this.notifier.push([row.targetId], SocialEventKinds.FriendlyExpired, {
      userId: row.challengerId,
      challengeId: row.id,
    });
  }

  // ════════════════════════════════════════════
  //  HELPERS
  // ════════════════════════════════════════════

  private async answerAsOneSide(
    userId: number,
    challengeId: number,
    side: "target" | "challenger",
    status: string,
    kind: string,
  ): Promise<void> {
    if (!isValidId(challengeId)) throw new Error(FriendErrors.ChallengeNotFound);

    await this.locks.run(`friendly:challenge:${challengeId}`, async () => {
      const row = await this.challenges.findById(challengeId);
      const owner = row ? (side === "target" ? row.targetId : row.challengerId) : 0;
      if (!row || owner !== userId) throw new Error(FriendErrors.ChallengeNotFound);
      if (row.status === CHALLENGE_EXPIRED) throw new Error(FriendErrors.ChallengeExpired);
      if (row.status !== CHALLENGE_PENDING) throw new Error(FriendErrors.ChallengeNotFound);
      if (!(await this.challenges.transitionFromPending(row.id, status))) throw new Error(FriendErrors.ChallengeNotFound);

      const other = side === "target" ? row.challengerId : row.targetId;
      this.notifier.push([other], kind, { userId, challengeId: row.id });
    });
  }

  private async toDto(row: ChallengeRecord, viewerId: number): Promise<FriendlyChallengeInfoDTO> {
    const cards = await this.players.getCards([otherSide(row, viewerId)]);
    return this.toDtoWith(row, viewerId, cards);
  }

  private toDtoWith(
    row: ChallengeRecord,
    viewerId: number,
    cards: Map<number, PlayerCardRecord>,
  ): FriendlyChallengeInfoDTO {
    const outgoing = row.challengerId === viewerId;
    const otherId = outgoing ? row.targetId : row.challengerId;
    const card = cards.get(otherId);
    return {
      challengeId: row.id,
      direction: outgoing ? "outgoing" : "incoming",
      otherUserId: otherId,
      otherName: card?.displayName ?? "Player",
      otherTrophies: card?.trophies ?? 0,
      otherClanName: card?.clanName ?? "",
      status: row.status,
      matchId: row.matchId ?? "",
      expiresAtMs: row.expiresAt.getTime(),
      nowMs: this.now(),
    };
  }
}

function otherSide(row: ChallengeRecord, userId: number): number {
  return row.challengerId === userId ? row.targetId : row.challengerId;
}

function isValidId(id: number): boolean {
  return Number.isInteger(id) && id > 0;
}
