// src/modules/Services/PresenceNotifyService.ts
//
// Server-side helper that dispatches "data invalidated" messages to the
// PresenceRoom so connected clients pick up fresh data immediately - 
// without forcing a re-login. Each method calls remoteRoomCall against
// every active presence room (there may be more than one in a multi-node
// cluster) and lets the room route the update to whichever session owns
// the user. Pushing to an offline player is a no-op.

import { matchMaker } from "@colyseus/core";

const PRESENCE_ROOM_NAME = "presence";

// matchMaker.query() is an HGETALL over the whole room cache on the Redis
// driver. Presence rooms are long-lived (about one per node), so a short cache
// turns every push from a cluster-wide scan into at most one scan per TTL. A
// new room is picked up on the next refresh; a dead one just fails its call.
const PRESENCE_ROOMS_TTL_MS = 3000;
type PresenceRoomList = Awaited<ReturnType<typeof matchMaker.query>>;
let cachedRooms: PresenceRoomList = [];
let cachedRoomsAt = 0;

async function getPresenceRooms(): Promise<PresenceRoomList> {
  const now = Date.now();
  // An empty answer is never cached: right after boot the first presence room
  // appears a moment later, and online checks must not miss it for a whole TTL.
  if (cachedRooms.length > 0 && now - cachedRoomsAt < PRESENCE_ROOMS_TTL_MS) return cachedRooms;
  cachedRooms = await matchMaker.query({ name: PRESENCE_ROOM_NAME });
  cachedRoomsAt = now;
  return cachedRooms;
}

async function dispatch(type: string, payload: any): Promise<void> {
  try {
    const rooms = await getPresenceRooms();
    if (!rooms.length) return;

    await Promise.all(
      rooms.map((room) =>
        matchMaker
          .remoteRoomCall(room.roomId, "dispatchInternal", [type, payload])
          .catch(() => undefined),
      ),
    );
  } catch (err) {
    console.warn("[PresenceNotify] Dispatch failed:", (err as Error)?.message);
  }
}

export class PresenceNotifyService {
  async pushCurrency(userId: number, currencyId: string, amount: number): Promise<void> {
    await dispatch("currency", { userId, currencyId, amount });
  }

  async pushProfile(
    userId: number,
    data: { displayName?: string; level?: number; exp?: number; trophies?: number },
  ): Promise<void> {
    await dispatch("profile", { userId, ...data });
  }

  async pushUnit(
    userId: number,
    data: { unitId: string; level?: number; copies?: number },
  ): Promise<void> {
    await dispatch("unit", { userId, ...data });
  }

  /**
   * Reloads every field for the user from the DB and bumps the revision
   * counter. Used by the GM panel after bulk writes - one wire round
   * trip instead of N.
   */
  async forceSync(userId: number): Promise<void> {
    await dispatch("forceSync", { userId });
  }

  /**
   * Tells the PresenceRoom to deliver a `banned` message to the player
   * (so the client can flip to the ban screen) and then close their
   * socket. Called right after the GM panel writes the ban row to the
   * database. If the player is offline this is a no-op - they'll hit
   * the ACCOUNT_BANNED gate the next time they try to authenticate.
   */
  async kickBanned(
    userId: number,
    reason: string,
    bannedUntilIso: string | null,
  ): Promise<void> {
    await dispatch("kickBanned", { userId, reason, bannedUntilIso });
  }

  /**
   * Tells the player's client that matchmaking paired them, so it polls
   * /matchmaking/status now instead of on its next interval. A hint only:
   * offline players and lost pushes fall back to the normal poll.
   */
  async pushMatchFound(userId: number, matchId: string, roomId: string): Promise<void> {
    await dispatch("matchFound", { userId, matchId, roomId });
  }

  /**
   * Social push (friends / friendly battles): `social_event { kind, json }` on
   * the presence socket of every listed user that is online. One dispatch per
   * presence room for the whole list. Best effort: REST stays the source of truth.
   */
  async pushSocial(userIds: number[], kind: string, payload: object): Promise<void> {
    const targets = [...new Set((userIds ?? []).filter((id) => Number.isInteger(id) && id > 0))];
    if (!targets.length) return;
    await dispatch("social", { userIds: targets, kind, json: JSON.stringify(payload ?? {}) });
  }

  /**
   * Which of these users have a live presence socket, merged across every
   * presence room of the cluster (one remoteRoomCall per room, never per user).
   */
  async getOnlineUserIds(userIds: number[]): Promise<Set<number>> {
    const online = new Set<number>();
    const ids = [...new Set((userIds ?? []).filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length) return online;

    try {
      const rooms = await getPresenceRooms();
      const answers = await Promise.all(
        rooms.map((room) =>
          matchMaker.remoteRoomCall(room.roomId, "getOnlineUserIds", [ids]).catch(() => null),
        ),
      );
      for (const answer of answers) {
        if (!Array.isArray(answer)) continue;
        for (const raw of answer) {
          const id = Number(raw);
          if (Number.isInteger(id) && id > 0) online.add(id);
        }
      }
    } catch (err) {
      console.warn("[PresenceNotify] Online lookup failed:", (err as Error)?.message);
    }
    return online;
  }
}

let instance: PresenceNotifyService | null = null;

export function getPresenceNotifyService(): PresenceNotifyService {
  if (!instance) instance = new PresenceNotifyService();
  return instance;
}
