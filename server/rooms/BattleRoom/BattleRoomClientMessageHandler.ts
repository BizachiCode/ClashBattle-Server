import { Client } from "colyseus";
import { PlayerBattleState } from "../Schema/BattleRoomSchema.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { BattleSession } from "../../modules/BattleSimulation/Session/BattleSession.js";
import {
  BattleEmoteBroadcastPayload,
  BattleEmotePayload,
  ClientReadyPayload,
} from "../../modules/DTOs/BattleProtocolDTO.js";
import { EmojiSettingsStore } from "../../modules/Store/EmojiSettingsStore.js";
import { getEmojiLoadoutService } from "../../modules/Factories/EmojiLoadoutFactory.js";

interface BattleRoomClientMessageHandlerDeps {
  getMatch: () => BattleMatch | undefined;
  getSession: () => BattleSession | undefined;
  getPlayerState: (sessionId: string) => PlayerBattleState | undefined;
  getPlayerStates: () => Iterable<PlayerBattleState>;
  recordIncomingPayload: (payload: unknown) => void;
  recordOutgoingPayload: (payload: unknown, recipients: number) => void;
  broadcastBattleEmote: (payload: BattleEmoteBroadcastPayload) => void;
  getClientCount: () => number;
  /**
   * Battle emote loadout of a player (defaults to EmojiLoadoutService). Only
   * emotes in the sender's loadout are broadcast. Injectable for tests.
   */
  loadEmoteLoadout?: (userId: number) => Promise<string[]>;
}

export class BattleRoomClientMessageHandler {
  private readonly readyMap = new Map<string, boolean>();
  private readonly nextBattleEmoteAllowedAtByUserId = new Map<number, number>();
  /** Loadout per player, read once per room (it cannot change during a battle). */
  private readonly emoteLoadoutByUserId = new Map<number, Promise<Set<string>>>();

  constructor(private readonly deps: BattleRoomClientMessageHandlerDeps) {}

  clearSession(sessionId: string): void {
    this.readyMap.delete(sessionId);
  }

  markJoined(sessionId: string): void {
    this.readyMap.set(sessionId, false);
  }

  clearBattleEmoteCooldown(userId: number): void {
    this.nextBattleEmoteAllowedAtByUserId.delete(userId);
  }

  clearAll(): void {
    this.readyMap.clear();
    this.nextBattleEmoteAllowedAtByUserId.clear();
    this.emoteLoadoutByUserId.clear();
  }

  isClientReady(sessionId: string): boolean {
    return this.readyMap.get(sessionId) === true;
  }

  handleClientReady(client: Client, msg: ClientReadyPayload): void {
    this.deps.recordIncomingPayload(msg);

    if (this.readyMap.get(client.sessionId) === true) return;

    const playerState = this.deps.getPlayerState(client.sessionId);
    const match = this.deps.getMatch();
    const session = this.deps.getSession();
    if (!playerState || !match || !session) return;

    playerState.ready = true;
    this.readyMap.set(client.sessionId, true);

    const expectedUserIds: number[] = [match.player1.id];
    if (match.player2) expectedUserIds.push(match.player2.id);

    const allExpectedReady = expectedUserIds.every((userId) =>
      this.isUserReadyAndConnected(userId),
    );

    console.log(
      `[BattleRoom] client_ready userId=${playerState.userId} session=${client.sessionId} allExpectedReady=${allExpectedReady}`,
    );

    if (allExpectedReady) {
      session.enableStart();
    }
  }

  /**
   * Validates and broadcasts a battle emote: the emoji must be a battle emoji
   * of the catalog AND in the sender's loadout, and the sender must respect
   * EmojiSettings.battleSendCooldownSeconds (the client shows the same
   * cooldown on its buttons). Invalid emotes are dropped. Returns a promise
   * only so tests can await the loadout check.
   */
  handleBattleEmote(client: Client, msg: BattleEmotePayload): Promise<void> {
    this.deps.recordIncomingPayload(msg);

    const done = Promise.resolve();
    const userId = client.authData?.id;
    if (!userId) return done;

    const playerState = this.deps.getPlayerState(client.sessionId);
    if (!playerState || !playerState.connected) return done;

    const emojiId = String(msg?.emojiId ?? "").trim();
    if (!emojiId) return done;
    if (!EmojiSettingsStore.isValidBattleEmoji(emojiId)) return done;

    const cfg = EmojiSettingsStore.get();
    const cooldownMs = Math.max(
      100,
      Math.floor((cfg.battleSendCooldownSeconds ?? 1.5) * 1000),
    );

    const now = Date.now();
    const nextAllowedAt = this.nextBattleEmoteAllowedAtByUserId.get(userId) ?? 0;
    if (now < nextAllowedAt) return done;

    // The cooldown starts before the async loadout check so a burst can't slip through.
    this.nextBattleEmoteAllowedAtByUserId.set(userId, now + cooldownMs);

    return this.getEmoteLoadout(userId)
      .then((loadout) => {
        if (!loadout.has(emojiId.toLowerCase())) return;

        const payload: BattleEmoteBroadcastPayload = {
          userId,
          emojiId,
          sentAt: new Date(now).toISOString(),
        };

        this.deps.recordOutgoingPayload(payload, this.deps.getClientCount());
        this.deps.broadcastBattleEmote(payload);
      })
      .catch((error) => {
        console.warn(`[BattleRoom] battle emote loadout check failed userId=${userId}`, error);
      });
  }

  private getEmoteLoadout(userId: number): Promise<Set<string>> {
    let cached = this.emoteLoadoutByUserId.get(userId);
    if (!cached) {
      const load =
        this.deps.loadEmoteLoadout ??
        (async (id: number) => (await getEmojiLoadoutService().getLoadout(id)).emojiIds);
      cached = load(userId).then(
        (ids) => new Set((ids ?? []).map((id) => String(id).trim().toLowerCase())),
      );
      // A failed read is retried on the next emote.
      cached.catch(() => this.emoteLoadoutByUserId.delete(userId));
      this.emoteLoadoutByUserId.set(userId, cached);
    }
    return cached;
  }

  private isUserReadyAndConnected(userId: number): boolean {
    for (const playerState of this.deps.getPlayerStates()) {
      if (playerState.userId !== userId) continue;
      if (!playerState.connected) return false;
      return this.readyMap.get(playerState.sessionId) === true;
    }

    return false;
  }
}
