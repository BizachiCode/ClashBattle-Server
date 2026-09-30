import fs from "fs";
import path from "path";

export interface ArenaGoldOverrideConfig {
  arenaId: string;
  goldPerWin: number;
  dailyLimit: number;
}

export interface VictoryGoldSettingsConfig {
  defaultGoldPerWin: number;
  defaultDailyLimit: number;
  currencyId: string;
  dailyResetHourUtc: number;
  arenaOverrides: ArenaGoldOverrideConfig[];
}

/**
 * Same values as a new Unity `VictoryGoldSettings` asset
 * (`VictoryGoldSettings.DefaultGoldPerWin` / `DefaultDailyLimit` / `DefaultCurrencyId`).
 * A missing or invalid key in victory_gold_settings.json falls back to these.
 */
export const VICTORY_GOLD_DEFAULTS: VictoryGoldSettingsConfig = {
  defaultGoldPerWin: 20,
  defaultDailyLimit: 20,
  currencyId: "GO",
  dailyResetHourUtc: 0,
  arenaOverrides: [],
};

function finiteInt(value: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function nonEmpty(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

/** Fills every missing / invalid key with the defaults (never NaN, never undefined). */
export function normalizeVictoryGoldSettings(raw: unknown): VictoryGoldSettingsConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Partial<VictoryGoldSettingsConfig>;
  const defaultGoldPerWin = finiteInt(src.defaultGoldPerWin, VICTORY_GOLD_DEFAULTS.defaultGoldPerWin, 0);
  const defaultDailyLimit = finiteInt(src.defaultDailyLimit, VICTORY_GOLD_DEFAULTS.defaultDailyLimit, 0);

  const arenaOverrides = Array.isArray(src.arenaOverrides)
    ? src.arenaOverrides
        .filter((o): o is ArenaGoldOverrideConfig => !!o && typeof o.arenaId === "string" && o.arenaId.trim().length > 0)
        .map((o) => ({
          arenaId: o.arenaId.trim(),
          goldPerWin: finiteInt(o.goldPerWin, defaultGoldPerWin, 0),
          dailyLimit: finiteInt(o.dailyLimit, defaultDailyLimit, 0),
        }))
    : [];

  return {
    defaultGoldPerWin,
    defaultDailyLimit,
    currencyId: nonEmpty(src.currencyId, VICTORY_GOLD_DEFAULTS.currencyId),
    dailyResetHourUtc: finiteInt(src.dailyResetHourUtc, VICTORY_GOLD_DEFAULTS.dailyResetHourUtc, 0, 23),
    arenaOverrides,
  };
}

export class VictoryGoldSettingsStore {
  private static config: VictoryGoldSettingsConfig = normalizeVictoryGoldSettings(null);

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "victory_gold_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[VictoryGoldSettingsStore] victory_gold_settings.json not found, using defaults.");
      this.config = normalizeVictoryGoldSettings(null);
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      this.config = normalizeVictoryGoldSettings(JSON.parse(raw));
      console.log("[VictoryGoldSettingsStore] Loaded victory_gold_settings.json");
    } catch (error) {
      console.error("[VictoryGoldSettingsStore] Failed to parse victory_gold_settings.json", error);
      this.config = normalizeVictoryGoldSettings(null);
    }
  }

  /** Test / tooling hook: replaces the loaded settings (normalized like a file load). */
  static set(raw: unknown): void {
    this.config = normalizeVictoryGoldSettings(raw);
  }

  static get(): VictoryGoldSettingsConfig {
    return this.config;
  }

  static tryGet(): VictoryGoldSettingsConfig | null {
    return this.config ?? null;
  }

  /** Per-arena override (exact arenaId) or the defaults: same rule as VictoryGoldSettings.GetConfigForArena. */
  static getConfigForArena(arenaId: string): { goldPerWin: number; dailyLimit: number } {
    const override = this.config.arenaOverrides.find((o) => o.arenaId === arenaId);
    return {
      goldPerWin: override ? override.goldPerWin : this.config.defaultGoldPerWin,
      dailyLimit: override ? override.dailyLimit : this.config.defaultDailyLimit,
    };
  }

  static getCurrencyId(): string {
    return this.config.currencyId || VICTORY_GOLD_DEFAULTS.currencyId;
  }
}
