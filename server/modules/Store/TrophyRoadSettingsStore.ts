import fs from "fs";
import path from "path";

export interface TrophyRoadRewardConfig {
  rewardType: string;
  itemId: string;
  amount: number;
}

export interface TrophyRoadMilestoneConfig {
  /** Stable id (claims are stored by id). Empty -> "tr_<trophiesRequired>" (see TrophyRoadSeason). */
  milestoneId: string;
  trophiesRequired: number;
  rewards: TrophyRoadRewardConfig[];
}

export interface TrophyRoadSettingsConfig {
  resetWithSeason: boolean;
  seasonResetAboveTrophies: number;
  seasonResetKeepRatio: number;
  milestones: TrophyRoadMilestoneConfig[];
}

/** TrophyRoadSettings script defaults: a missing file or key behaves like a fresh asset. */
const DEFAULT_SETTINGS: TrophyRoadSettingsConfig = {
  resetWithSeason: true,
  seasonResetAboveTrophies: 4000,
  seasonResetKeepRatio: 0.5,
  milestones: [],
};

function numOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Merges a (possibly partial) trophy_road_settings.json over the defaults, key by key. */
export function normalizeTrophyRoadSettings(raw: unknown): TrophyRoadSettingsConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const milestones = Array.isArray(src.milestones) ? (src.milestones as unknown[]) : [];
  return {
    resetWithSeason: typeof src.resetWithSeason === "boolean" ? src.resetWithSeason : d.resetWithSeason,
    seasonResetAboveTrophies: Math.max(0, Math.floor(numOr(src.seasonResetAboveTrophies, d.seasonResetAboveTrophies))),
    seasonResetKeepRatio: Math.min(1, Math.max(0, numOr(src.seasonResetKeepRatio, d.seasonResetKeepRatio))),
    milestones: milestones
      .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
      .map((m) => ({
        milestoneId: typeof m.milestoneId === "string" ? m.milestoneId.trim() : "",
        trophiesRequired: Math.max(0, Math.floor(numOr(m.trophiesRequired, 0))),
        rewards: Array.isArray(m.rewards) ? (m.rewards as TrophyRoadRewardConfig[]) : [],
      })),
  };
}

export class TrophyRoadSettingsStore {
  private static config: TrophyRoadSettingsConfig = { ...DEFAULT_SETTINGS };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "trophy_road_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[TrophyRoadSettingsStore] trophy_road_settings.json not found, using defaults.");
      this.config = { ...DEFAULT_SETTINGS };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      this.config = normalizeTrophyRoadSettings(JSON.parse(raw));
      console.log("[TrophyRoadSettingsStore] Loaded trophy_road_settings.json");
    } catch (error) {
      console.error("[TrophyRoadSettingsStore] Failed to parse trophy_road_settings.json", error);
      this.config = { ...DEFAULT_SETTINGS };
    }
  }

  /** Test hook: replaces the active settings (normalized like a loaded file). */
  static set(raw: unknown): void {
    this.config = normalizeTrophyRoadSettings(raw);
  }

  static get(): TrophyRoadSettingsConfig {
    return this.config;
  }

  static tryGet(): TrophyRoadSettingsConfig | null {
    return this.config ?? null;
  }

  static getMilestones(): TrophyRoadMilestoneConfig[] {
    return this.config.milestones ?? [];
  }
}
