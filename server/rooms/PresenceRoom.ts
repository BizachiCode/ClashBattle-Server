import { Room, Client } from "colyseus";
import { AppDataSource } from "../database.js";
import { AuthService } from "../modules/Services/AuthService.js";
import { User } from "../entities/User.js";
import { PlayerProfile } from "../entities/PlayerProfile.js";
import { PlayerCurrency } from "../entities/PlayerCurrency.js";
import { PlayerUnit } from "../entities/PlayerUnit.js";
import { PlayerDeck } from "../entities/PlayerDeck.js";
import { PlayerProgress } from "../entities/PlayerProgress.js";
import { ClanMember } from "../entities/ClanMember.js";
import { getFriendStatusService } from "../modules/Factories/FriendFactory.js";
import {
  PresenceRoomState,
  PlayerPresenceState,
  CurrencyState,
  UnitState,
} from "./Schema/PresenceRoomSchema.js";

interface ClientAuthData {
  id: number;
  email: string;
}

declare module "colyseus" {
  interface Client {
    authData?: ClientAuthData;
  }
}

/**
 * Global presence room - every authenticated player joins on login and stays
 * connected while online. Provides:
 *  - Real-time currency balance sync
 *  - Profile/trophy updates pushed to the client
 *  - Online player count
 *
 * Server-side code can push updates to a specific player via message or
 * by mutating their PlayerPresenceState directly.
 */
export class PresenceRoom extends Room<PresenceRoomState> {
  private authService!: AuthService;
  private profileRepo!: ReturnType<typeof AppDataSource.getRepository<PlayerProfile>>;
  private currencyRepo!: ReturnType<typeof AppDataSource.getRepository<PlayerCurrency>>;
  private progressRepo!: ReturnType<typeof AppDataSource.getRepository<PlayerProgress>>;
  private unitRepo!: ReturnType<typeof AppDataSource.getRepository<PlayerUnit>>;

  /** Map userId -> sessionId for targeted updates. */
  private userSessionMap = new Map<number, string>();

  async onCreate(_options: any) {
    const userRepo = AppDataSource.getRepository(User);
    this.profileRepo = AppDataSource.getRepository(PlayerProfile);
    this.currencyRepo = AppDataSource.getRepository(PlayerCurrency);
    this.unitRepo = AppDataSource.getRepository(PlayerUnit);
    const deckRepo = AppDataSource.getRepository(PlayerDeck);
    this.progressRepo = AppDataSource.getRepository(PlayerProgress);
    const clanMemberRepo = AppDataSource.getRepository(ClanMember);

    this.authService = new AuthService(
      userRepo,
      this.profileRepo,
      this.currencyRepo,
      this.unitRepo,
      deckRepo,
      this.progressRepo,
      clanMemberRepo,
    );

    this.setState(new PresenceRoomState());

    // ---------- Message handlers ----------

    // Client can request a full refresh of their state
    this.onMessage("request_sync", (client) => {
      this.syncPlayerState(client).catch((err) =>
        console.error(`[PresenceRoom] sync error for ${client.sessionId}:`, err),
      );
    });

    // Allow other server rooms to push currency updates via inter-room messaging
    this.onMessage("server_currency_update", (_client, data: {
      userId: number;
      currencyId: string;
      amount: number;
    }) => {
      this.pushCurrencyUpdate(data.userId, data.currencyId, data.amount);
    });

    this.onMessage("server_profile_update", (_client, data: {
      userId: number;
      displayName?: string;
      level?: number;
      exp?: number;
      trophies?: number;
    }) => {
      this.pushProfileUpdate(data.userId, data);
    });

    this.onMessage("server_unit_update", (_client, data: {
      userId: number;
      unitId: string;
      level?: number;
      copies?: number;
    }) => {
      this.pushUnitUpdate(data.userId, data);
    });

    // Force-resync everything for a user - GM panel uses this after a
    // bulk mutation so the client picks up every field at once.
    this.onMessage("server_force_sync", (_client, data: { userId: number }) => {
      this.forceSyncByUserId(data.userId).catch((err) =>
        console.error(`[PresenceRoom] forceSync error for ${data.userId}:`, err),
      );
    });

    console.log("[PresenceRoom] Created.");
  }

  async onAuth(client: Client, options: any) {
    const token = options?.token as string | undefined;
    const payload = this.authService.verifyToken(token);

    if (!payload) {
      throw new Error("Unauthorized");
    }

    // Block banned accounts at the front door so they can't keep a
    // socket open and listen to state pushes. The client surfaces this
    // as a ban screen.
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: payload.id },
      select: ["id", "isBanned", "bannedUntil"],
    });
    if (user?.isBanned && (!user.bannedUntil || user.bannedUntil.getTime() > Date.now())) {
      throw new Error("ACCOUNT_BANNED");
    }

    client.authData = payload;
    return true;
  }

  async onJoin(client: Client) {
    const userId = client.authData?.id ?? 0;
    console.log(`[PresenceRoom] Player ${userId} joined (session=${client.sessionId})`);

    this.userSessionMap.set(userId, client.sessionId);

    // Create player state
    const playerState = new PlayerPresenceState();
    playerState.userId = userId;
    this.state.players.set(client.sessionId, playerState);
    this.state.onlineCount = this.state.players.size;

    // Populate from DB
    await this.syncPlayerState(client);

    // Friends see this player come online (or in battle, after a presence rejoin).
    this.runSocialHook(() => getFriendStatusService().onPresenceOnline(userId));
  }

  /**
   * On disconnect we don't tear down the player's state immediately - 
   * instead we hold the seat for {@link RECONNECT_WINDOW_SECONDS} and let
   * the client call {@code client.Reconnect(token)} once the network
   * recovers. Without this hold, the client-side `WebsocketPresenceHandler`
   * reconnect loop would always fail because the session id was already
   * freed on the server and the Reconnect handshake gets rejected.
   *
   * Consented leaves (LeaveAsync, ban kick) skip the hold so they tear
   * down immediately.
   */
  async onLeave(client: Client, consented?: boolean) {
    const userId = client.authData?.id ?? 0;
    console.log(
      `[PresenceRoom] Player ${userId} left (session=${client.sessionId}) consented=${consented}`,
    );

    if (consented) {
      this.releaseUserSession(userId, client.sessionId);
      this.state.players.delete(client.sessionId);
      this.state.onlineCount = this.state.players.size;
      return;
    }

    try {
      await this.allowReconnection(client, PresenceRoom.RECONNECT_WINDOW_SECONDS);

      // Reconnected inside the window - keep the existing player state and
      // refresh it from the DB so any change that landed while the client
      // was offline (currency grant, lootbox reward…) shows up immediately.
      this.userSessionMap.set(userId, client.sessionId);
      await this.syncPlayerState(client);
      console.log(`[PresenceRoom] Player ${userId} reconnected (session=${client.sessionId})`);
    } catch {
      // Reconnection window elapsed - tear down for real.
      this.releaseUserSession(userId, client.sessionId);
      this.state.players.delete(client.sessionId);
      this.state.onlineCount = this.state.players.size;
      console.log(`[PresenceRoom] Player ${userId} reconnection window expired`);
    }
  }

  /**
   * Matches the client-side reconnect grace window
   * (<c>ReconnectWindowSeconds</c> = 110s in {@code WebsocketPresenceHandler}).
   * We use a slightly larger value here so the client always gives up
   * first; otherwise the server would tear down the seat mid-attempt and
   * the player would see a flicker of "disconnected" before the real
   * timeout fires.
   */
  private static readonly RECONNECT_WINDOW_SECONDS = 120;

  /**
   * Drops the user's session mapping, unless a newer session of the same user
   * already replaced it (second device / fresh join after a drop): an old
   * socket closing must not mark a connected player offline.
   */
  private releaseUserSession(userId: number, sessionId: string): void {
    if (this.userSessionMap.get(userId) !== sessionId) return;
    this.userSessionMap.delete(userId);
    this.runSocialHook(() => getFriendStatusService().onPresenceOffline(userId));
  }

  /** Friend status hooks are best effort and never block or break the room. */
  private runSocialHook(work: () => Promise<void>): void {
    try {
      work().catch((err) =>
        console.warn("[PresenceRoom] social hook failed:", (err as Error)?.message),
      );
    } catch (err) {
      console.warn("[PresenceRoom] social hook failed:", (err as Error)?.message);
    }
  }

  /**
   * remoteRoomCall target: which of these users have a session on this room.
   * PresenceNotifyService merges the answers of every presence room.
   */
  getOnlineUserIds(userIds: number[]): number[] {
    if (!Array.isArray(userIds)) return [];
    return userIds
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0 && this.userSessionMap.has(id));
  }

  // ------------------------------------------------------------------
  // Data sync
  // ------------------------------------------------------------------

  private async syncPlayerState(client: Client): Promise<void> {
    const userId = client.authData?.id ?? 0;
    if (userId <= 0) return;

    const playerState = this.state.players.get(client.sessionId);
    if (!playerState) return;

    // Profile
    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });
    if (profile) {
      playerState.displayName = profile.displayName ?? profile.nickname ?? "";
      playerState.level = profile.level ?? 1;
      playerState.exp = profile.exp ?? 0;
    }

    // Progress (trophies)
    const progress = await this.progressRepo.findOne({
      where: { user: { id: userId } },
    });
    if (progress) {
      playerState.trophies = progress.trophies ?? 0;
    }

    // Currencies
    const currencies = await this.currencyRepo.find({
      where: { user: { id: userId } },
    });

    playerState.currencies.clear();
    for (const cur of currencies) {
      const cs = new CurrencyState();
      cs.currencyId = cur.currencyId;
      cs.amount = Number(cur.amount) || 0;
      playerState.currencies.set(cur.currencyId, cs);
    }

    // Units
    const units = await this.unitRepo.find({
      where: { user: { id: userId } },
    });

    playerState.units.clear();
    for (const unit of units) {
      const us = new UnitState();
      us.unitId = unit.unitId;
      us.level = unit.level ?? 1;
      us.copies = unit.copies ?? 0;
      playerState.units.set(unit.unitId, us);
    }

    playerState.revision = (playerState.revision ?? 0) + 1;
  }

  /**
   * Reloads every field for a user from the DB and bumps the revision
   * counter. Used by the GM panel after bulk writes so the client picks
   * up everything in a single round trip.
   */
  private async forceSyncByUserId(userId: number): Promise<void> {
    if (!Number.isInteger(userId) || userId <= 0) return;
    const sessionId = this.userSessionMap.get(userId);
    if (!sessionId) return; // player is offline; they'll fetch fresh data on next login.

    // Build a Client-shaped object pointing at the right session.
    const synthetic = { sessionId, authData: { id: userId, email: "" } } as Client;
    await this.syncPlayerState(synthetic);
  }

  // ------------------------------------------------------------------
  // Push helpers (called by other rooms or internal logic)
  // ------------------------------------------------------------------

  pushCurrencyUpdate(userId: number, currencyId: string, amount: number): void {
    const sessionId = this.userSessionMap.get(userId);
    if (!sessionId) return;

    const playerState = this.state.players.get(sessionId);
    if (!playerState) return;

    let cs = playerState.currencies.get(currencyId);
    if (!cs) {
      cs = new CurrencyState();
      cs.currencyId = currencyId;
      playerState.currencies.set(currencyId, cs);
    }
    cs.amount = amount;
    playerState.revision = (playerState.revision ?? 0) + 1;
  }

  pushProfileUpdate(
    userId: number,
    data: { displayName?: string; level?: number; exp?: number; trophies?: number },
  ): void {
    const sessionId = this.userSessionMap.get(userId);
    if (!sessionId) return;

    const playerState = this.state.players.get(sessionId);
    if (!playerState) return;

    if (data.displayName !== undefined) playerState.displayName = data.displayName;
    if (data.level !== undefined) playerState.level = data.level;
    if (data.exp !== undefined) playerState.exp = data.exp;
    if (data.trophies !== undefined) playerState.trophies = data.trophies;
    playerState.revision = (playerState.revision ?? 0) + 1;
  }

  pushUnitUpdate(
    userId: number,
    data: { unitId: string; level?: number; copies?: number },
  ): void {
    const sessionId = this.userSessionMap.get(userId);
    if (!sessionId) return;

    const playerState = this.state.players.get(sessionId);
    if (!playerState) return;

    const cleanId = (data.unitId ?? "").trim();
    if (!cleanId) return;

    let us = playerState.units.get(cleanId);
    if (!us) {
      us = new UnitState();
      us.unitId = cleanId;
      us.level = 1;
      us.copies = 0;
      playerState.units.set(cleanId, us);
    }
    if (data.level !== undefined) us.level = data.level;
    if (data.copies !== undefined) us.copies = data.copies;
    playerState.revision = (playerState.revision ?? 0) + 1;
  }

  /**
   * Entry point for cross-room dispatches (matchMaker.remoteRoomCall).
   * The GM panel writes to the database, then asks the presence room to
   * fan out the change to whichever node owns the player's session.
   *
   * Recognized message types:
   *  - `currency`   -> `{ userId, currencyId, amount }`
   *  - `profile`    -> `{ userId, displayName?, level?, exp?, trophies? }`
   *  - `unit`       -> `{ userId, unitId, level?, copies? }`
   *  - `forceSync`  -> `{ userId }`
   *  - `kickBanned` -> `{ userId, reason, bannedUntilIso }`
   *  - `matchFound` -> `{ userId, matchId, roomId }`
   *  - `social`     -> `{ userIds, kind, json }` (friends / friendly battles)
   */
  async dispatchInternal(type: string, data: any): Promise<void> {
    if (!data || typeof data !== "object") return;

    switch (type) {
      case "currency":
        this.pushCurrencyUpdate(data.userId, data.currencyId, data.amount);
        return;
      case "profile":
        this.pushProfileUpdate(data.userId, data);
        return;
      case "unit":
        this.pushUnitUpdate(data.userId, data);
        return;
      case "forceSync":
        await this.forceSyncByUserId(data.userId);
        return;
      case "kickBanned":
        this.kickBannedByUserId(
          data.userId,
          data.reason ?? "Banned",
          data.bannedUntilIso ?? null,
        );
        return;
      case "matchFound":
        this.sendToUser(data.userId, "match_found", {
          matchId: String(data.matchId ?? ""),
          roomId: String(data.roomId ?? ""),
        });
        return;
      case "social": {
        const targets: unknown[] = Array.isArray(data.userIds) ? data.userIds : [data.userId];
        const message = { kind: String(data.kind ?? ""), json: String(data.json ?? "{}") };
        for (const target of targets) this.sendToUser(Number(target), "social_event", message);
        return;
      }
      default:
        console.warn(`[PresenceRoom] Unknown internal dispatch type: ${type}`);
    }
  }

  /** Sends a message to the user's live socket on this node (no-op when absent). */
  private sendToUser(userId: number, type: string, payload: object): void {
    if (!Number.isInteger(userId) || userId <= 0) return;
    const sessionId = this.userSessionMap.get(userId);
    if (!sessionId) return;

    const target = this.clients.find((c) => c.sessionId === sessionId);
    if (!target) return;

    try {
      target.send(type, payload);
    } catch (err) {
      console.warn(`[PresenceRoom] ${type} send failed user=${userId}:`, (err as Error)?.message);
    }
  }

  /**
   * Sends the banned payload to the user's active socket (if any) and
   * closes it with the {@link BAN_CLOSE_CODE} custom Colyseus code. The
   * server-side state cleanup is handled by the existing onLeave path
   * (the close arrives with `consented=true` thanks to the code we
   * dispatch via `client.leave`).
   */
  private kickBannedByUserId(
    userId: number,
    reason: string,
    bannedUntilIso: string | null,
  ): void {
    if (!Number.isInteger(userId) || userId <= 0) return;
    const sessionId = this.userSessionMap.get(userId);
    if (!sessionId) return;

    const target = this.clients.find((c) => c.sessionId === sessionId);
    if (!target) return;

    try {
      target.send("banned", { reason, bannedUntilIso });
    } catch (err) {
      console.warn(`[PresenceRoom] kickBanned send failed user=${userId}:`, (err as Error)?.message);
    }

    // Drop the seat right away so the auto-reconnect window doesn't
    // hold it open after the ban.
    this.releaseUserSession(userId, sessionId);
    this.state.players.delete(sessionId);
    this.state.onlineCount = this.state.players.size;

    try {
      target.leave(PresenceRoom.BAN_CLOSE_CODE);
    } catch (err) {
      console.warn(`[PresenceRoom] kickBanned leave failed user=${userId}:`, (err as Error)?.message);
    }
  }

  /**
   * Custom Colyseus close code we use to signal a ban-driven disconnect.
   * Codes in the 4xxx range are reserved for application-specific use
   * (RFC 6455). The client treats this as a consented leave so it does
   * NOT try to reconnect - it transitions straight to the ban screen.
   */
  private static readonly BAN_CLOSE_CODE = 4010;
}
