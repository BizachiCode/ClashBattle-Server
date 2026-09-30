// src/modules/Store/EmojiSettingsStore.ts

import fs from "fs";
import path from "path";
import { EmojiEntryDTO, EmojiSettingsConfig } from "../DTOs/EmojiSettingsDTO.js";

/** EmojiSettings script defaults: a missing file or key behaves like a fresh asset. */
const DEFAULT_SETTINGS: EmojiSettingsConfig = {
  battleLoadoutSize: 8,
  battleSendCooldownSeconds: 1.5,
  emojis: [],
};

/**
 * EmojiSettingsStore:
 * Loads and exposes emoji_settings.json exported from Unity.
 */
export class EmojiSettingsStore {
  private static config: EmojiSettingsConfig = { ...DEFAULT_SETTINGS };
  private static byId = new Map<string, EmojiEntryDTO>();

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "emoji_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn(
        "[EmojiSettingsStore] emoji_settings.json not found, using defaults."
      );
      this.applyConfig({ ...DEFAULT_SETTINGS });
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw) as EmojiSettingsConfig;
      this.applyConfig(parsed);
      console.log("[EmojiSettingsStore] Loaded emoji_settings.json");
    } catch (error) {
      console.error(
        "[EmojiSettingsStore] Failed to parse emoji_settings.json",
        error
      );
      this.applyConfig({ ...DEFAULT_SETTINGS });
    }
  }

  /** Test hook: replaces the active settings (normalized like a loaded file). */
  static set(config: Partial<EmojiSettingsConfig>): void {
    this.applyConfig({ ...DEFAULT_SETTINGS, ...config });
  }

  static get(): EmojiSettingsConfig {
    return this.config;
  }

  static tryGet(): EmojiSettingsConfig | null {
    return this.config ?? null;
  }

  static findById(emojiId: string): EmojiEntryDTO | null {
    if (!emojiId) return null;
    return this.byId.get(emojiId.toLowerCase()) ?? null;
  }

  static isValidClanEmoji(emojiId: string): boolean {
    const entry = this.findById(emojiId);
    return !!entry && !!entry.allowInClanChat;
  }

  static isValidBattleEmoji(emojiId: string): boolean {
    const entry = this.findById(emojiId);
    return !!entry && !!entry.allowInBattle;
  }

  private static applyConfig(config: EmojiSettingsConfig): void {
    const size = Number(config?.battleLoadoutSize);
    const cooldown = Number(config?.battleSendCooldownSeconds);
    this.config = {
      battleLoadoutSize: Number.isFinite(size)
        ? Math.max(1, Math.floor(size))
        : DEFAULT_SETTINGS.battleLoadoutSize,
      battleSendCooldownSeconds: Number.isFinite(cooldown)
        ? Math.max(0.1, cooldown)
        : DEFAULT_SETTINGS.battleSendCooldownSeconds,
      emojis: Array.isArray(config?.emojis) ? config.emojis : [],
    };

    this.byId.clear();
    for (const emoji of this.config.emojis) {
      const id = (emoji?.emojiId ?? "").trim().toLowerCase();
      if (!id) continue;
      this.byId.set(id, emoji);
    }
  }
}
