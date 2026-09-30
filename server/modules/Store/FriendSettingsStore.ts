import fs from "fs";
import path from "path";

/**
 * Friends + friendly battle rules exported from Unity
 * (FriendSettings asset -> friend_settings.json).
 */
export interface FriendSettingsConfig {
  /** Accepted friends per player. */
  maxFriends: number;
  /** Friend requests a player may have waiting for an answer at once. */
  maxPendingOutgoing: number;
  /** Seconds a friendly battle challenge stays open before it expires. */
  challengeTtlSeconds: number;
}

const FILE_NAME = "friend_settings.json";

const DEFAULT_SETTINGS: FriendSettingsConfig = {
  maxFriends: 100,
  maxPendingOutgoing: 50,
  challengeTtlSeconds: 60,
};

function positiveInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export class FriendSettingsStore {
  private static config: FriendSettingsConfig = { ...DEFAULT_SETTINGS };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, FILE_NAME);
    if (!fs.existsSync(filePath)) {
      console.warn(`[FriendSettingsStore] ${FILE_NAME} not found, using defaults.`);
      this.config = { ...DEFAULT_SETTINGS };
      return;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, ""));
      this.config = FriendSettingsStore.normalize(raw);
      console.log(`[FriendSettingsStore] Loaded ${FILE_NAME}`);
    } catch (error) {
      console.error(`[FriendSettingsStore] Failed to parse ${FILE_NAME}`, error);
      this.config = { ...DEFAULT_SETTINGS };
    }
  }

  /** Clamps every field to a sane range so a bad export can't disable the feature. */
  static normalize(raw: Partial<FriendSettingsConfig> | null | undefined): FriendSettingsConfig {
    return {
      maxFriends: positiveInt(raw?.maxFriends, DEFAULT_SETTINGS.maxFriends, 1, 1000),
      maxPendingOutgoing: positiveInt(raw?.maxPendingOutgoing, DEFAULT_SETTINGS.maxPendingOutgoing, 1, 500),
      challengeTtlSeconds: positiveInt(raw?.challengeTtlSeconds, DEFAULT_SETTINGS.challengeTtlSeconds, 10, 600),
    };
  }

  static get(): FriendSettingsConfig {
    return this.config;
  }

  /** Test hook: replaces the active config (normalized). */
  static set(config: Partial<FriendSettingsConfig>): void {
    this.config = FriendSettingsStore.normalize({ ...DEFAULT_SETTINGS, ...config });
  }
}
