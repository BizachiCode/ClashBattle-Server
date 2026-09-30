import assert from "assert";
import { Client } from "colyseus";

import { BattleRoomClientMessageHandler } from "../server/rooms/BattleRoom/BattleRoomClientMessageHandler.js";
import { EmojiSettingsStore } from "../server/modules/Store/EmojiSettingsStore.js";
import { BattleEmoteBroadcastPayload } from "../server/modules/DTOs/BattleProtocolDTO.js";
import { PlayerBattleState } from "../server/rooms/Schema/BattleRoomSchema.js";

function emoji(emojiId: string, allowInBattle = true) {
  return {
    emojiId,
    displayName: emojiId,
    allowInClanChat: true,
    allowInBattle,
    sortOrder: 0,
    isAnimated: false,
    frameCount: 0,
    animationFps: 0,
  };
}

function setup(loadouts: Record<number, string[]>) {
  const sent: BattleEmoteBroadcastPayload[] = [];
  const player = { userId: 7, connected: true } as unknown as PlayerBattleState;
  const handler = new BattleRoomClientMessageHandler({
    getMatch: () => undefined,
    getSession: () => undefined,
    getPlayerState: () => player,
    getPlayerStates: () => [player],
    recordIncomingPayload: () => undefined,
    recordOutgoingPayload: () => undefined,
    broadcastBattleEmote: (payload) => sent.push(payload),
    getClientCount: () => 2,
    loadEmoteLoadout: async (userId) => loadouts[userId] ?? [],
  });
  const client = { sessionId: "s1", authData: { id: 7 } } as unknown as Client;
  return { handler, client, sent };
}

describe("Battle emotes (server)", () => {
  before(() => {
    EmojiSettingsStore.set({
      battleSendCooldownSeconds: 1.5,
      emojis: [emoji("emoji_1"), emoji("emoji_2"), emoji("emoji_chat_only", false)],
    });
  });
  after(() => EmojiSettingsStore.set({ emojis: [] }));

  it("broadcasts an emote from the sender's loadout", async () => {
    const { handler, client, sent } = setup({ 7: ["EMOJI_1"] });
    await handler.handleBattleEmote(client, { emojiId: "emoji_1" });
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].emojiId, "emoji_1");
  });

  it("drops a valid battle emoji that is not in the sender's loadout", async () => {
    const { handler, client, sent } = setup({ 7: ["emoji_1"] });
    await handler.handleBattleEmote(client, { emojiId: "emoji_2" });
    assert.strictEqual(sent.length, 0);
  });

  it("drops emojis not allowed in battle even when equipped", async () => {
    const { handler, client, sent } = setup({ 7: ["emoji_chat_only"] });
    await handler.handleBattleEmote(client, { emojiId: "emoji_chat_only" });
    assert.strictEqual(sent.length, 0);
  });

  it("applies battleSendCooldownSeconds per player", async () => {
    const { handler, client, sent } = setup({ 7: ["emoji_1", "emoji_2"] });
    await handler.handleBattleEmote(client, { emojiId: "emoji_1" });
    await handler.handleBattleEmote(client, { emojiId: "emoji_2" });
    assert.strictEqual(sent.length, 1);
    handler.clearBattleEmoteCooldown(7);
    await handler.handleBattleEmote(client, { emojiId: "emoji_2" });
    assert.strictEqual(sent.length, 2);
  });
});
