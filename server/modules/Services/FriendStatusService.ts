// src/modules/Services/FriendStatusService.ts

import { FRIENDSHIP_ACCEPTED } from "../../entities/Friendship.js";
import {
  FriendStatus,
  FriendStatusValue,
  SocialEventKinds,
} from "../Friends/FriendErrors.js";
import type {
  FriendRepository,
  PlayerActivityPort,
  SocialNotifier,
} from "../Ports/SocialPorts.js";

/**
 * Online status of players as their friends see it:
 *  - "online"    = a live presence socket (any node),
 *  - "in_battle" = online AND inside a live battle,
 *  - "offline"   = otherwise (lastSeenAt says since when).
 *
 * Status changes are pushed as `friend_status` to that player's friends only
 * (one friend-id query + one presence dispatch per change), so the cost grows
 * with the friend list, never with the player count.
 */
export class FriendStatusService {
  /** Last status pushed per user on this node (skips duplicate pushes). */
  private readonly lastPublished = new Map<number, FriendStatusValue>();

  constructor(
    private readonly repo: FriendRepository,
    private readonly activity: PlayerActivityPort,
    private readonly notifier: SocialNotifier,
  ) {}

  /** Status of each requested user (one presence round trip + one battle query). */
  async resolveStatuses(userIds: number[]): Promise<Map<number, FriendStatusValue>> {
    const ids = uniquePositive(userIds);
    const result = new Map<number, FriendStatusValue>();
    if (!ids.length) return result;

    const online = await this.activity.getOnlineUserIds(ids).catch(() => new Set<number>());
    const onlineIds = ids.filter((id) => online.has(id));
    const inBattle = onlineIds.length
      ? await this.activity.getInBattleUserIds(onlineIds).catch(() => new Set<number>())
      : new Set<number>();

    for (const id of ids) {
      result.set(
        id,
        inBattle.has(id) ? FriendStatus.InBattle : online.has(id) ? FriendStatus.Online : FriendStatus.Offline,
      );
    }
    return result;
  }

  /** Presence socket connected (first join or a fresh room after a restart). */
  async onPresenceOnline(userId: number): Promise<void> {
    if (!isValidId(userId)) return;
    await this.repo.touchLastSeen(userId, new Date()).catch(() => undefined);
    const inBattle = await this.activity
      .getInBattleUserIds([userId])
      .then((set) => set.has(userId))
      .catch(() => false);
    await this.publish(userId, inBattle ? FriendStatus.InBattle : FriendStatus.Online);
  }

  /** Presence socket gone for good (consented leave or reconnect window expired). */
  async onPresenceOffline(userId: number): Promise<void> {
    if (!isValidId(userId)) return;
    await this.repo.touchLastSeen(userId, new Date()).catch(() => undefined);
    await this.publish(userId, FriendStatus.Offline);
  }

  /** Player entered a battle room. */
  async onBattleJoined(userId: number): Promise<void> {
    if (!isValidId(userId)) return;
    await this.publish(userId, FriendStatus.InBattle);
  }

  /** A battle closed: its players are back to online (or offline if they left). */
  async onBattleEnded(userIds: number[]): Promise<void> {
    const ids = uniquePositive(userIds);
    if (!ids.length) return;
    const online = await this.activity.getOnlineUserIds(ids).catch(() => new Set<number>());
    for (const id of ids) {
      await this.publish(id, online.has(id) ? FriendStatus.Online : FriendStatus.Offline);
    }
  }

  /** Pushes the status to the player's friends unless it was already pushed. */
  async publish(userId: number, status: FriendStatusValue): Promise<void> {
    if (this.lastPublished.get(userId) === status) return;
    if (status === FriendStatus.Offline) this.lastPublished.delete(userId);
    else this.lastPublished.set(userId, status);

    try {
      const edges = await this.repo.listEdgesOf(userId, FRIENDSHIP_ACCEPTED);
      const friendIds = edges.map((e) => (e.requesterId === userId ? e.addresseeId : e.requesterId));
      if (!friendIds.length) return;
      this.notifier.push(friendIds, SocialEventKinds.FriendStatusChanged, { userId, status });
    } catch (err) {
      console.warn(`[FriendStatus] publish failed user=${userId}:`, (err as Error)?.message);
    }
  }
}

function isValidId(id: number): boolean {
  return Number.isInteger(id) && id > 0;
}

function uniquePositive(ids: number[]): number[] {
  return [...new Set((ids ?? []).filter(isValidId))];
}
