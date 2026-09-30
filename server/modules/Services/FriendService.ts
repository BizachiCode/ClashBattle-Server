// src/modules/Services/FriendService.ts

import { FRIENDSHIP_ACCEPTED, FRIENDSHIP_PENDING } from "../../entities/Friendship.js";
import { FriendSettingsStore, FriendSettingsConfig } from "../Store/FriendSettingsStore.js";
import { FriendErrors, SocialEventKinds } from "../Friends/FriendErrors.js";
import {
  looksLikePlayerTag,
  playerTagFromUserId,
  userIdFromPlayerTag,
} from "../Friends/PlayerTag.js";
import type {
  BlockedListResultDTO,
  FriendInfoDTO,
  FriendListResultDTO,
  FriendRelationship,
  FriendRequestInfoDTO,
  FriendRequestListResultDTO,
  FriendRequestSendResultDTO,
  FriendSearchEntryDTO,
  FriendSearchResultDTO,
} from "../DTOs/FriendDTO.js";
import type {
  FriendEdgeRecord,
  FriendRepository,
  PlayerCardRecord,
  SocialNotifier,
} from "../Ports/SocialPorts.js";
import { FriendStatusService } from "./FriendStatusService.js";

/** Search needs at least this many characters (name prefix). */
export const SEARCH_MIN_CHARS = 2;
const SEARCH_MAX_CHARS = 32;
const SEARCH_MAX_RESULTS = 50;

/**
 * FriendService
 * Friends list, friend requests, player search and block list.
 *
 * A Friendship row is directed (requester -> addressee) but every lookup is
 * bidirectional. Adding someone who already asked you is an instant accept.
 * Blocking removes the friendship / pending requests in both directions and
 * every refusal caused by a block uses a generic code, so nobody can find out
 * who blocked whom.
 */
export class FriendService {
  constructor(
    private readonly repo: FriendRepository,
    private readonly status: FriendStatusService,
    private readonly notifier: SocialNotifier,
    private readonly settings: () => FriendSettingsConfig = () => FriendSettingsStore.get(),
  ) {}

  // ════════════════════════════════════════════
  //  LISTS
  // ════════════════════════════════════════════

  async getFriends(userId: number): Promise<FriendListResultDTO> {
    const edges = await this.repo.listEdgesOf(userId, FRIENDSHIP_ACCEPTED);
    const otherIds = edges.map((e) => otherOf(e, userId));
    if (!otherIds.length) return { friends: [] };

    const [cards, statuses] = await Promise.all([
      this.repo.getCards(otherIds),
      this.status.resolveStatuses(otherIds),
    ]);

    const friends: FriendInfoDTO[] = [];
    for (const id of otherIds) {
      const card = cards.get(id);
      if (!card) continue;
      friends.push({
        userId: id,
        displayName: card.displayName,
        level: card.level,
        trophies: card.trophies,
        clanName: card.clanName,
        clanBadgeId: card.clanBadgeId,
        status: statuses.get(id) ?? "offline",
        lastSeenMs: card.lastSeenAt ? card.lastSeenAt.getTime() : 0,
      });
    }

    // Online (and in battle) first by trophies, then offline by last seen.
    friends.sort((a, b) => {
      const aOn = a.status !== "offline";
      const bOn = b.status !== "offline";
      if (aOn !== bOn) return aOn ? -1 : 1;
      if (aOn) return b.trophies - a.trophies;
      return b.lastSeenMs - a.lastSeenMs;
    });

    return { friends };
  }

  async getRequests(userId: number): Promise<FriendRequestListResultDTO> {
    const edges = await this.repo.listEdgesOf(userId, FRIENDSHIP_PENDING);
    if (!edges.length) return { requests: [] };

    const cards = await this.repo.getCards(edges.map((e) => otherOf(e, userId)));
    const requests: FriendRequestInfoDTO[] = [];
    for (const edge of edges) {
      const otherId = otherOf(edge, userId);
      const card = cards.get(otherId);
      if (!card) continue;
      requests.push({
        requestId: edge.id,
        userId: otherId,
        displayName: card.displayName,
        level: card.level,
        trophies: card.trophies,
        clanName: card.clanName,
        clanBadgeId: card.clanBadgeId,
        direction: edge.addresseeId === userId ? "incoming" : "outgoing",
        createdAtMs: edge.createdAt.getTime(),
      });
    }

    requests.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return { requests };
  }

  async getBlocked(userId: number): Promise<BlockedListResultDTO> {
    const blocks = await this.repo.listBlocksBy(userId);
    if (!blocks.length) return { blocked: [] };

    const cards = await this.repo.getCards(blocks.map((b) => b.blockedId));
    const blocked = blocks
      .map((b) => ({
        userId: b.blockedId,
        displayName: cards.get(b.blockedId)?.displayName ?? "Player",
        createdAtMs: b.createdAt.getTime(),
      }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);

    return { blocked };
  }

  // ════════════════════════════════════════════
  //  SEARCH
  // ════════════════════════════════════════════

  /**
   * Exact player tag ("#K7Q2MZP", '#' optional) and/or display name prefix.
   * The tag hit comes first; the local player is never listed.
   */
  async searchPlayers(userId: number, query: string, limit = 20): Promise<FriendSearchResultDTO> {
    const raw = String(query ?? "").trim().slice(0, SEARCH_MAX_CHARS);
    const text = raw.replace(/^#/, "").trim();
    if (text.length < SEARCH_MIN_CHARS) throw new Error(FriendErrors.QueryTooShort);

    const take = Math.min(SEARCH_MAX_RESULTS, Math.max(1, Math.floor(Number(limit) || 20)));
    const found: PlayerCardRecord[] = [];

    const tagUserId = userIdFromPlayerTag(text);
    if (tagUserId && tagUserId !== userId) {
      const cards = await this.repo.getCards([tagUserId]);
      const card = cards.get(tagUserId);
      if (card) found.push(card);
    }

    // A '#' query is a tag lookup only; anything else is also a name prefix.
    if (!looksLikePlayerTag(raw)) {
      const byName = await this.repo.searchByNamePrefix(text, userId, take);
      for (const card of byName) {
        if (found.length >= take) break;
        if (!found.some((c) => c.userId === card.userId)) found.push(card);
      }
    }

    if (!found.length) return { players: [] };

    const relationships = await this.resolveRelationships(userId, found.map((c) => c.userId));
    const players: FriendSearchEntryDTO[] = found.map((card) => ({
      userId: card.userId,
      displayName: card.displayName,
      playerTag: playerTagFromUserId(card.userId),
      level: card.level,
      trophies: card.trophies,
      clanName: card.clanName,
      clanBadgeId: card.clanBadgeId,
      relationship: relationships.get(card.userId) ?? "none",
    }));

    return { players };
  }

  /**
   * Relationship toward each id. "blocked" only when WE blocked them: a player
   * who blocked us shows as "none" (adding them fails with a generic code).
   */
  private async resolveRelationships(
    userId: number,
    otherIds: number[],
  ): Promise<Map<number, FriendRelationship>> {
    const result = new Map<number, FriendRelationship>();
    const ids = otherIds.filter((id) => id !== userId);
    for (const id of otherIds) if (id === userId) result.set(id, "self");
    if (!ids.length) return result;

    const [edges, blocks] = await Promise.all([
      this.repo.listEdgesBetween(userId, ids),
      this.repo.listBlocksBetween(userId, ids),
    ]);

    for (const edge of edges) {
      const otherId = otherOf(edge, userId);
      if (edge.status === FRIENDSHIP_ACCEPTED) result.set(otherId, "friend");
      else result.set(otherId, edge.requesterId === userId ? "pending_outgoing" : "pending_incoming");
    }
    for (const block of blocks) {
      if (block.blockerId === userId) result.set(block.blockedId, "blocked");
    }
    return result;
  }

  // ════════════════════════════════════════════
  //  REQUESTS
  // ════════════════════════════════════════════

  async sendRequest(userId: number, targetUserId: number): Promise<FriendRequestSendResultDTO> {
    if (!isValidId(targetUserId)) throw new Error(FriendErrors.PlayerNotFound);
    if (targetUserId === userId) throw new Error(FriendErrors.CannotAddSelf);
    if (!(await this.repo.userExists(targetUserId))) throw new Error(FriendErrors.PlayerNotFound);
    if (await this.isBlockedEitherWay(userId, targetUserId)) throw new Error(FriendErrors.CannotAddPlayer);

    const existing = await this.repo.findEdgeBetween(userId, targetUserId);
    if (existing) return this.resolveExistingEdge(userId, targetUserId, existing);

    const limits = this.settings();
    if ((await this.repo.countAccepted(userId)) >= limits.maxFriends)
      throw new Error(FriendErrors.FriendLimitReached);
    if ((await this.repo.countAccepted(targetUserId)) >= limits.maxFriends)
      throw new Error(FriendErrors.TargetFriendLimitReached);
    if ((await this.repo.countPendingOutgoing(userId)) >= limits.maxPendingOutgoing)
      throw new Error(FriendErrors.PendingLimitReached);

    const created = await this.repo.insertPendingEdge(userId, targetUserId);
    if (!created) {
      // Lost a race with a row for the same pair (e.g. both sent at once).
      const raced = await this.repo.findEdgeBetween(userId, targetUserId);
      if (!raced) throw new Error(FriendErrors.RequestNotFound);
      return this.resolveExistingEdge(userId, targetUserId, raced);
    }

    this.notifier.push([targetUserId], SocialEventKinds.FriendRequest, {
      userId,
      displayName: await this.nameOf(userId),
      requestId: created.id,
    });
    return { requestId: created.id, requestCreated: true, autoAccepted: false };
  }

  /** Existing row for the pair: already friends, already sent, or their request -> instant accept. */
  private async resolveExistingEdge(
    userId: number,
    targetUserId: number,
    edge: FriendEdgeRecord,
  ): Promise<FriendRequestSendResultDTO> {
    if (edge.status === FRIENDSHIP_ACCEPTED) throw new Error(FriendErrors.AlreadyFriends);
    if (edge.requesterId === userId) throw new Error(FriendErrors.RequestAlreadySent);

    await this.assertCapacity(userId, edge.requesterId);
    if (!(await this.repo.acceptPendingEdge(edge.id))) throw new Error(FriendErrors.RequestNotFound);

    this.notifier.push([targetUserId], SocialEventKinds.FriendRequestAccepted, {
      userId,
      displayName: await this.nameOf(userId),
      requestId: edge.id,
    });
    return { requestId: edge.id, requestCreated: false, autoAccepted: true };
  }

  async acceptRequest(userId: number, requestId: number): Promise<void> {
    const edge = await this.repo.findEdgeById(requestId);
    if (!edge || edge.status !== FRIENDSHIP_PENDING || edge.addresseeId !== userId)
      throw new Error(FriendErrors.RequestNotFound);

    // A block always deletes the edge, but a block racing this accept must still win.
    if (await this.isBlockedEitherWay(userId, edge.requesterId)) throw new Error(FriendErrors.CannotAddPlayer);

    await this.assertCapacity(userId, edge.requesterId);
    if (!(await this.repo.acceptPendingEdge(edge.id))) throw new Error(FriendErrors.RequestNotFound);

    this.notifier.push([edge.requesterId], SocialEventKinds.FriendRequestAccepted, {
      userId,
      displayName: await this.nameOf(userId),
      requestId: edge.id,
    });
  }

  async rejectRequest(userId: number, requestId: number): Promise<void> {
    const edge = await this.repo.findEdgeById(requestId);
    if (!edge || edge.status !== FRIENDSHIP_PENDING || edge.addresseeId !== userId)
      throw new Error(FriendErrors.RequestNotFound);
    if (!(await this.repo.deleteEdge(edge.id, FRIENDSHIP_PENDING))) throw new Error(FriendErrors.RequestNotFound);

    this.notifier.push([edge.requesterId], SocialEventKinds.FriendRequestRejected, {
      userId,
      requestId: edge.id,
    });
  }

  async cancelRequest(userId: number, requestId: number): Promise<void> {
    const edge = await this.repo.findEdgeById(requestId);
    if (!edge || edge.status !== FRIENDSHIP_PENDING || edge.requesterId !== userId)
      throw new Error(FriendErrors.RequestNotFound);
    if (!(await this.repo.deleteEdge(edge.id, FRIENDSHIP_PENDING))) throw new Error(FriendErrors.RequestNotFound);

    this.notifier.push([edge.addresseeId], SocialEventKinds.FriendRequestCancelled, {
      userId,
      requestId: edge.id,
    });
  }

  async removeFriend(userId: number, targetUserId: number): Promise<void> {
    const edge = isValidId(targetUserId) ? await this.repo.findEdgeBetween(userId, targetUserId) : null;
    if (!edge || edge.status !== FRIENDSHIP_ACCEPTED) throw new Error(FriendErrors.NotFriends);
    await this.repo.deleteEdge(edge.id);

    // The other side is push-driven too: without this their list keeps a
    // "challenge" button for someone who is no longer a friend.
    this.notifier.push([targetUserId], SocialEventKinds.FriendRemoved, { userId });
  }

  // ════════════════════════════════════════════
  //  BLOCK LIST
  // ════════════════════════════════════════════

  /**
   * Blocks a player: removes the friendship / pending requests both ways.
   * The other side gets the generic "friend_removed" (never "blocked").
   * Open friendly challenges between the two are dropped by the route through
   * FriendlyBattleService.dropChallengesBetween.
   */
  async blockUser(userId: number, targetUserId: number): Promise<void> {
    if (!isValidId(targetUserId)) throw new Error(FriendErrors.PlayerNotFound);
    if (targetUserId === userId) throw new Error(FriendErrors.CannotAddSelf);
    if (!(await this.repo.userExists(targetUserId))) throw new Error(FriendErrors.PlayerNotFound);

    await this.repo.insertBlock(userId, targetUserId);

    const edge = await this.repo.findEdgeBetween(userId, targetUserId);
    if (edge && (await this.repo.deleteEdge(edge.id))) {
      this.notifier.push([targetUserId], SocialEventKinds.FriendRemoved, { userId });
    }
  }

  /** Idempotent: unblocking someone who is not blocked is a no-op. */
  async unblockUser(userId: number, targetUserId: number): Promise<void> {
    if (!isValidId(targetUserId)) throw new Error(FriendErrors.PlayerNotFound);
    await this.repo.deleteBlock(userId, targetUserId);
  }

  // ════════════════════════════════════════════
  //  SHARED RULES (also used by FriendlyBattleService)
  // ════════════════════════════════════════════

  async isBlockedEitherWay(a: number, b: number): Promise<boolean> {
    return (await this.repo.hasBlock(a, b)) || (await this.repo.hasBlock(b, a));
  }

  async areFriends(a: number, b: number): Promise<boolean> {
    const edge = await this.repo.findEdgeBetween(a, b);
    return !!edge && edge.status === FRIENDSHIP_ACCEPTED;
  }

  async areSameClan(a: number, b: number): Promise<boolean> {
    const clans = await this.repo.getClanIds([a, b]);
    const clanA = clans.get(a) ?? 0;
    return clanA > 0 && clanA === (clans.get(b) ?? 0);
  }

  /** Friend OR clanmate, and no block either way. Throws the matching challenge error. */
  async assertCanChallenge(challengerId: number, targetId: number): Promise<void> {
    if (await this.isBlockedEitherWay(challengerId, targetId))
      throw new Error(FriendErrors.CannotChallengePlayer);
    const eligible =
      (await this.areFriends(challengerId, targetId)) || (await this.areSameClan(challengerId, targetId));
    if (!eligible) throw new Error(FriendErrors.NotFriendOrClanmate);
  }

  async nameOf(userId: number): Promise<string> {
    const cards = await this.repo.getCards([userId]).catch(() => new Map<number, PlayerCardRecord>());
    return cards.get(userId)?.displayName ?? "Player";
  }

  private async assertCapacity(userId: number, otherId: number): Promise<void> {
    const max = this.settings().maxFriends;
    if ((await this.repo.countAccepted(userId)) >= max) throw new Error(FriendErrors.FriendLimitReached);
    if ((await this.repo.countAccepted(otherId)) >= max) throw new Error(FriendErrors.TargetFriendLimitReached);
  }
}

function otherOf(edge: FriendEdgeRecord, userId: number): number {
  return edge.requesterId === userId ? edge.addresseeId : edge.requesterId;
}

function isValidId(id: number): boolean {
  return Number.isInteger(id) && id > 0;
}
