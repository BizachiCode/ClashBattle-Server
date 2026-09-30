// src/modules/Store/MatchmakingSettingsStore.ts

import fs from "fs";
import path from "path";
import {
  MatchmakingSettingsConfig,
  MatchmakingMatchingMode,
} from "../DTOs/MatchmakingSettingsDTO.js";

/**
 * Defaults = the MatchmakingSettings script defaults (also the shipped asset),
 * so a missing file or a missing key behaves like a fresh asset.
 */
export const DEFAULT_MATCHMAKING_SETTINGS: Readonly<MatchmakingSettingsConfig> = Object.freeze({
  matchingMode: "SameArena",
  allowBotFallback: true,
  botFallbackTimeoutSeconds: 5,
  trophyTolerance: 100,
  trophyToleranceExpansionPerSecond: 10,
  maxQueueTimeSeconds: 60,
});

function num(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Merges a (possibly partial or hand-edited) JSON over the defaults, key by
 * key, and clamps to the Unity inspector ranges. Never yields NaN.
 * The enqueue rate limit is infrastructure and lives in .env
 * (RATE_LIMIT_MATCHMAKING_MAX); an old "enqueueRateLimitPerMinute" key is ignored.
 */
export function normalizeMatchmakingSettings(raw: unknown): MatchmakingSettingsConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_MATCHMAKING_SETTINGS;
  const mode = src.matchingMode;
  return {
    matchingMode: mode === "SameArena" || mode === "TrophyDifference" ? mode : d.matchingMode,
    allowBotFallback: typeof src.allowBotFallback === "boolean" ? src.allowBotFallback : d.allowBotFallback,
    botFallbackTimeoutSeconds: clamp(num(src.botFallbackTimeoutSeconds, d.botFallbackTimeoutSeconds), 1, 60),
    trophyTolerance: clamp(Math.floor(num(src.trophyTolerance, d.trophyTolerance)), 0, 1000),
    trophyToleranceExpansionPerSecond: clamp(
      num(src.trophyToleranceExpansionPerSecond, d.trophyToleranceExpansionPerSecond),
      0,
      50,
    ),
    maxQueueTimeSeconds: clamp(num(src.maxQueueTimeSeconds, d.maxQueueTimeSeconds), 10, 300),
  };
}

/**
 * MatchmakingSettingsStore:
 * Loads and exposes matchmaking_settings.json exported from Unity
 * (MatchmakingSettings asset). A missing file or key falls back to the defaults.
 */
export class MatchmakingSettingsStore {
  private static config: MatchmakingSettingsConfig = { ...DEFAULT_MATCHMAKING_SETTINGS };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "matchmaking_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn(
        "[MatchmakingSettingsStore] matchmaking_settings.json not found, using defaults."
      );
      this.config = { ...DEFAULT_MATCHMAKING_SETTINGS };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      this.config = normalizeMatchmakingSettings(JSON.parse(raw));
      console.log("[MatchmakingSettingsStore] Loaded matchmaking_settings.json");
    } catch (error) {
      console.error(
        "[MatchmakingSettingsStore] Failed to parse matchmaking_settings.json",
        error
      );
      this.config = { ...DEFAULT_MATCHMAKING_SETTINGS };
    }
  }

  /** Test hook: replaces the active settings (normalized like a loaded file). */
  static set(raw: unknown): void {
    this.config = normalizeMatchmakingSettings(raw);
  }

  static get(): MatchmakingSettingsConfig {
    return this.config;
  }

  static tryGet(): MatchmakingSettingsConfig | null {
    return this.config ?? null;
  }

  static getBotTimeoutMs(): number {
    return Math.max(1000, this.config.botFallbackTimeoutSeconds * 1000);
  }

  static getTrophyTolerance(): number {
    return Math.max(0, this.config.trophyTolerance);
  }

  static getTrophyToleranceExpansionPerSecond(): number {
    return Math.max(0, this.config.trophyToleranceExpansionPerSecond);
  }

  static getMaxQueueTimeMs(): number {
    return Math.max(10000, this.config.maxQueueTimeSeconds * 1000);
  }

  static isBotFallbackAllowed(): boolean {
    return this.config.allowBotFallback;
  }

  static getMatchingMode(): MatchmakingMatchingMode {
    return this.config.matchingMode === "SameArena"
      ? "SameArena"
      : "TrophyDifference";
  }

  static isTrophyDifferenceMode(): boolean {
    return this.getMatchingMode() === "TrophyDifference";
  }
}
