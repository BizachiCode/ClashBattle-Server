// Ports used by FriendService / FriendlyBattleService / FriendStatusService.
// The TypeORM + Colyseus adapters live in modules/Adapters; tests plug in
// in-memory fakes, so every social rule is covered without a database.

import type { FriendStatusValue } from "../Friends/FriendErrors.js";
import type { SocialEventPayloadDTO } from "../DTOs/FriendDTO.js";

export interface FriendEdgeRecord {
  id: number;
  requesterId: number;
  addresseeId: number;
  /** "pending" | "accepted" */
  status: string;
  createdAt: Date;
}

export interface BlockRecord {
  blockerId: number;
  blockedId: number;
  createdAt: Date;
}

/** What the social screens show about another player. */
export interface PlayerCardRecord {
  userId: number;
  displayName: string;
  level: number;
  trophies: number;
  /** 0 = no clan. */
  clanId: number;
  clanName: string;
  clanBadgeId: string;
  lastSeenAt: Date | null;
}

export interface ChallengeRecord {
  id: number;
  challengerId: number;
  targetId: number;
  /** "pending" | "accepted" | "declined" | "cancelled" | "expired" */
  status: string;
  matchId: string | null;
  expiresAt: Date;
  createdAt: Date;
  respondedAt: Date | null;
}

export interface FriendRepository {
  findEdgeBetween(a: number, b: number): Promise<FriendEdgeRecord | null>;
  findEdgeById(id: number): Promise<FriendEdgeRecord | null>;
  /** Edges touching the user (both directions) with the given status. */
  listEdgesOf(userId: number, status: string): Promise<FriendEdgeRecord[]>;
  /** Edges between the user and any of `otherIds` (any status). */
  listEdgesBetween(userId: number, otherIds: number[]): Promise<FriendEdgeRecord[]>;
  countAccepted(userId: number): Promise<number>;
  countPendingOutgoing(userId: number): Promise<number>;
  /** Inserts a pending edge. Null when the pair already has a row (unique pair key). */
  insertPendingEdge(requesterId: number, addresseeId: number): Promise<FriendEdgeRecord | null>;
  /** Guarded pending -> accepted. False when the row is gone or no longer pending. */
  acceptPendingEdge(id: number): Promise<boolean>;
  /** Deletes the row, optionally only while it still has `expectedStatus`. */
  deleteEdge(id: number, expectedStatus?: string): Promise<boolean>;

  hasBlock(blockerId: number, blockedId: number): Promise<boolean>;
  listBlocksBy(blockerId: number): Promise<BlockRecord[]>;
  /** Blocks in either direction between the user and any of `otherIds`. */
  listBlocksBetween(userId: number, otherIds: number[]): Promise<BlockRecord[]>;
  /** Idempotent. */
  insertBlock(blockerId: number, blockedId: number): Promise<void>;
  deleteBlock(blockerId: number, blockedId: number): Promise<boolean>;

  userExists(userId: number): Promise<boolean>;
  getCards(userIds: number[]): Promise<Map<number, PlayerCardRecord>>;
  /** Name prefix search (display name or nickname), trophies descending, bots excluded. */
  searchByNamePrefix(prefix: string, excludeUserId: number, limit: number): Promise<PlayerCardRecord[]>;
  /** Clan id of each user that is in a clan. */
  getClanIds(userIds: number[]): Promise<Map<number, number>>;
  /** Bookkeeping only: must not trigger the presence profile push. */
  touchLastSeen(userId: number, at: Date): Promise<void>;
}

export interface FriendlyChallengeRepository {
  findById(id: number): Promise<ChallengeRecord | null>;
  /** Pending challenge between the two players, either direction. */
  findPendingBetween(a: number, b: number): Promise<ChallengeRecord | null>;
  listPendingByChallenger(challengerId: number): Promise<ChallengeRecord[]>;
  /** Pending rows of the user (either side) whose expiresAt is before `now`. */
  listExpiredPendingFor(userId: number, now: Date): Promise<ChallengeRecord[]>;
  /** Pending rows (either side) + accepted rows answered at/after `acceptedSince`. */
  listVisibleFor(userId: number, acceptedSince: Date): Promise<ChallengeRecord[]>;
  insert(challengerId: number, targetId: number, expiresAt: Date): Promise<ChallengeRecord>;
  /** Guarded transition out of "pending". False when the row was no longer pending. */
  transitionFromPending(id: number, status: string, matchId?: string | null): Promise<boolean>;
}

/** Live state of players: presence socket, battles, matchmaking. */
export interface PlayerActivityPort {
  /** Users with a live presence connection (any node). */
  getOnlineUserIds(userIds: number[]): Promise<Set<number>>;
  /** Users inside a live (pending/active) battle. */
  getInBattleUserIds(userIds: number[]): Promise<Set<number>>;
  /** In the matchmaking queue or inside a live battle. */
  isBusy(userId: number): Promise<boolean>;
}

/** Best-effort live push (`social_event` on the presence socket). Never throws. */
export interface SocialNotifier {
  push(userIds: number[], kind: string, payload: Partial<SocialEventPayloadDTO>): void;
}

export interface FriendlyMatchPort {
  /** True when the user's active deck can go to battle (no empty slots). */
  hasCompleteDeck(userId: number): Promise<boolean>;
  /**
   * Creates the friendly match (no queue, no ticket) and its battle room.
   * Throws ALREADY_IN_MATCH when the accepting player is busy, TARGET_BUSY
   * when the challenger is.
   */
  createFriendlyMatch(challengerId: number, accepterId: number): Promise<{ matchId: string }>;
}

/** Cluster-wide critical section (Redis lock, MySQL GET_LOCK fallback). */
export interface LockRunner {
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
}

export type { FriendStatusValue };
