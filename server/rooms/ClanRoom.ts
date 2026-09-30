import { Room, Client } from "colyseus";
import { ClanRoomState, ClanRoomMember } from "./Schema/ClanRoomSchema.js";
import { AppDataSource } from "../database.js";
import { AuthService } from "../modules/Services/AuthService.js";
import { ClanMember } from "../entities/ClanMember.js";
import { PlayerProfile } from "../entities/PlayerProfile.js";
import { User } from "../entities/User.js";
import { PlayerCurrency } from "../entities/PlayerCurrency.js";
import { PlayerUnit } from "../entities/PlayerUnit.js";
import { PlayerDeck } from "../entities/PlayerDeck.js";
import { PlayerProgress } from "../entities/PlayerProgress.js";
import { getClanService } from "../modules/Factories/ClanFactory.js";
import { clanEventChannel } from "./ClanRoomEvents.js";

/** Minimum time between two chat messages of the same client. */
const CHAT_MIN_INTERVAL_MS = 400;
/** Chat message types that remove a member from the clan (mirrors ClanService). */
const MSG_PLAYER_LEFT = 2;
const MSG_PLAYER_KICKED = 3;

interface ClanRoomOptions {
  token?: string;
  clanId?: number;
}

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
 * ClanRoom: a persistent Colyseus room for real-time clan chat.
 * Filtered by clanId so each clan has its own room instance.
 *
 * Message types:
 * - "chat_message" { content: string }        -> broadcast text message
 * - "donation_request" { unitId: string }      -> request donation + broadcast
 * - "donation_fulfill" { requestId, amount }   -> donate + broadcast
 */
export class ClanRoom extends Room<ClanRoomState> {
  private authService!: AuthService;
  private clanId!: number;
  private readonly lastChatAt = new Map<string, number>();
  private readonly onClanEvent = (payload: unknown) => this.relayClanEvent(payload);

  async onCreate(options: ClanRoomOptions) {
    this.setState(new ClanRoomState());
    this.clanId = options.clanId ?? 0;

    const userRepo = AppDataSource.getRepository(User);
    const profileRepo = AppDataSource.getRepository(PlayerProfile);
    const currencyRepo = AppDataSource.getRepository(PlayerCurrency);
    const unitRepo = AppDataSource.getRepository(PlayerUnit);
    const deckRepo = AppDataSource.getRepository(PlayerDeck);
    const progressRepo = AppDataSource.getRepository(PlayerProgress);
    const clanMemberRepo = AppDataSource.getRepository(ClanMember);

    this.authService = new AuthService(
      userRepo,
      profileRepo,
      currencyRepo,
      unitRepo,
      deckRepo,
      progressRepo,
      clanMemberRepo
    );

    // System lines created by REST actions arrive through presence pub/sub.
    if (this.clanId > 0) {
      await this.presence.subscribe(clanEventChannel(this.clanId), this.onClanEvent);
    }

    // ── Message handlers ──

    this.onMessage("chat_message", async (client, data) => {
      try {
        const userId = client.authData?.id;
        if (!userId) return;

        const now = Date.now();
        if (now - (this.lastChatAt.get(client.sessionId) ?? 0) < CHAT_MIN_INTERVAL_MS) {
          client.send("error", { error: "CHAT_TOO_FAST" });
          return;
        }
        this.lastChatAt.set(client.sessionId, now);

        const content = String(data?.content ?? "").trim();
        const emojiId = String(data?.emojiId ?? "").trim();
        if (!content && !emojiId) return;

        const clanService = getClanService();
        const msg = await clanService.sendChatMessage(userId, content, emojiId);

        // Broadcast as JSON string so Unity MsgPack deserializes as string
        this.broadcast("chat_message", JSON.stringify(msg));
      } catch (err: any) {
        client.send("error", { error: err.message || "CHAT_ERROR" });
      }
    });

    this.onMessage("donation_request", async (client, data) => {
      try {
        const userId = client.authData?.id;
        if (!userId) return;

        const unitId = String(data?.unitId ?? "");
        if (!unitId) return;

        const clanService = getClanService();
        const donation = await clanService.requestDonation(userId, unitId);

        // Broadcast as JSON string so Unity MsgPack deserializes as string
        this.broadcast("donation_request", JSON.stringify(donation));
      } catch (err: any) {
        client.send("error", { error: err.message || "DONATION_REQUEST_ERROR" });
      }
    });

    this.onMessage("donation_fulfill", async (client, data) => {
      try {
        const userId = client.authData?.id;
        if (!userId) return;

        const requestId = Number(data?.requestId ?? 0);
        const amount = Number(data?.amount ?? 1);
        if (!requestId) return;

        const clanService = getClanService();
        await clanService.donate(userId, requestId, amount);

        // Broadcast updated pending donations
        const pending = await clanService.getPendingDonations(this.clanId);
        this.broadcast("donations_updated", JSON.stringify({ donations: pending }));
      } catch (err: any) {
        client.send("error", {
          error: err.message || "DONATION_FULFILL_ERROR",
        });
      }
    });
  }

  async onAuth(client: Client, options: ClanRoomOptions) {
    const token = options?.token;
    const payload = this.authService.verifyToken(token);
    if (!payload) throw new Error("Unauthorized");

    // Verify user is a member of this clan
    const memberRepo = AppDataSource.getRepository(ClanMember);
    const member = await memberRepo.findOne({
      where: { user: { id: payload.id }, clan: { id: this.clanId } },
      relations: ["clan"],
    });
    if (!member) throw new Error("NOT_IN_THIS_CLAN");

    client.authData = payload;
    return true;
  }

  async onJoin(client: Client) {
    const userId = client.authData?.id;
    if (!userId) return;

    const profileRepo = AppDataSource.getRepository(PlayerProfile);
    const memberRepo = AppDataSource.getRepository(ClanMember);

    const profile = await profileRepo.findOne({
      where: { user: { id: userId } },
    });

    const member = await memberRepo.findOne({
      where: { user: { id: userId } },
    });

    // Add to connected members state
    const rm = new ClanRoomMember();
    rm.userId = userId;
    rm.displayName = profile?.displayName ?? "Unknown";
    rm.role = this.roleToInt(member?.role ?? "member");
    this.state.connectedMembers.set(client.sessionId, rm);

    // Update last active
    const clanService = getClanService();
    await clanService.updateLastActive(userId);

    console.log(
      `[ClanRoom] ${profile?.displayName} joined clan room (clanId=${this.clanId})`
    );
  }

  async onDispose() {
    if (this.clanId > 0) {
      await this.presence.unsubscribe(clanEventChannel(this.clanId), this.onClanEvent);
    }
  }

  /**
   * Broadcasts a published system line and drops the connection of a member who
   * was kicked or left, so they stop receiving this clan's chat.
   */
  private relayClanEvent(payload: unknown) {
    const json = typeof payload === "string" ? payload : JSON.stringify(payload);
    this.broadcast("chat_message", json);

    try {
      const msg = JSON.parse(json);
      const type = Number(msg?.messageType ?? -1);
      const subject = Number(msg?.senderUserId ?? 0);
      if ((type === MSG_PLAYER_KICKED || type === MSG_PLAYER_LEFT) && subject > 0) {
        for (const client of this.clients) {
          if (client.authData?.id === subject) client.leave();
        }
      }
    } catch {
      // not a chat message payload
    }
  }

  onLeave(client: Client) {
    this.lastChatAt.delete(client.sessionId);
    this.state.connectedMembers.delete(client.sessionId);
    console.log(
      `[ClanRoom] Client ${client.sessionId} left clan room (clanId=${this.clanId})`
    );
  }

  private roleToInt(role: string): number {
    switch (role) {
      case "member":
        return 0;
      case "elder":
        return 1;
      case "co_leader":
        return 2;
      case "leader":
        return 3;
      default:
        return 0;
    }
  }
}
