import fs from "fs";
import path from "path";

export interface BattlePassRewardEntryConfig {
  rewardType: string;
  itemId: string;
  amount: number;
}

export interface BattlePassTierRewardsConfig {
  tier: number;
  freeTrackRewards: BattlePassRewardEntryConfig[];
  premiumTrackRewards: BattlePassRewardEntryConfig[];
}

export interface BattlePassSeasonOverrideConfig {
  seasonId: string;
  displayName: string;
  startUtc: string;
  endUtc: string;
  maxTier: number;
  passPointsPerTier: number;
  winPassPoints: number;
  lossPassPoints: number;
  threeCrownBonusPassPoints: number;
  tierRewards: BattlePassTierRewardsConfig[];
}

export interface BattlePassSettingsConfig {
  seasonAnchorUtc: string;
  seasonDurationDays: number;
  autoSeasonIdPrefix: string;
  autoSeasonDisplayPrefix: string;
  defaultMaxTier: number;
  defaultPassPointsPerTier: number;
  defaultWinPassPoints: number;
  defaultLossPassPoints: number;
  defaultThreeCrownBonusPassPoints: number;
  premiumCurrencyId: string;
  premiumCost: number;
  keepSeasonHistoryCount: number;
  defaultTierRewards: BattlePassTierRewardsConfig[];
  seasonOverrides: BattlePassSeasonOverrideConfig[];
}

export interface ResolvedBattlePassSeasonConfig {
  seasonId: string;
  displayName: string;
  startUtc: string;
  endUtc: string;
  maxTier: number;
  passPointsPerTier: number;
  winPassPoints: number;
  lossPassPoints: number;
  threeCrownBonusPassPoints: number;
  tierRewards: BattlePassTierRewardsConfig[];
  isOverride: boolean;
}

/** BattlePassSettings script defaults: a missing file or key behaves like a fresh asset. */
const DEFAULT_SETTINGS: BattlePassSettingsConfig = {
  seasonAnchorUtc: "2026-01-05T00:00:00Z",
  seasonDurationDays: 28,
  autoSeasonIdPrefix: "S",
  autoSeasonDisplayPrefix: "Season ",
  defaultMaxTier: 35,
  defaultPassPointsPerTier: 100,
  defaultWinPassPoints: 10,
  defaultLossPassPoints: 5,
  defaultThreeCrownBonusPassPoints: 3,
  premiumCurrencyId: "DM",
  premiumCost: 500,
  keepSeasonHistoryCount: 6,
  defaultTierRewards: [],
  seasonOverrides: [],
};

/** BattlePassSeasonOverride script defaults (used for keys missing inside an override). */
const DEFAULT_OVERRIDE_PROGRESSION = {
  maxTier: 35,
  passPointsPerTier: 100,
  winPassPoints: 10,
  lossPassPoints: 5,
  threeCrownBonusPassPoints: 3,
} as const;

function numOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function strOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

/** Merges a (possibly partial) battle_pass_settings.json over the defaults, key by key. */
export function normalizeBattlePassSettings(raw: unknown): BattlePassSettingsConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const overrides = Array.isArray(src.seasonOverrides) ? (src.seasonOverrides as unknown[]) : [];
  return {
    seasonAnchorUtc: strOr(src.seasonAnchorUtc, d.seasonAnchorUtc),
    seasonDurationDays: numOr(src.seasonDurationDays, d.seasonDurationDays),
    autoSeasonIdPrefix: strOr(src.autoSeasonIdPrefix, d.autoSeasonIdPrefix),
    autoSeasonDisplayPrefix: strOr(src.autoSeasonDisplayPrefix, d.autoSeasonDisplayPrefix),
    defaultMaxTier: numOr(src.defaultMaxTier, d.defaultMaxTier),
    defaultPassPointsPerTier: numOr(src.defaultPassPointsPerTier, d.defaultPassPointsPerTier),
    defaultWinPassPoints: numOr(src.defaultWinPassPoints, d.defaultWinPassPoints),
    defaultLossPassPoints: numOr(src.defaultLossPassPoints, d.defaultLossPassPoints),
    defaultThreeCrownBonusPassPoints: numOr(src.defaultThreeCrownBonusPassPoints, d.defaultThreeCrownBonusPassPoints),
    premiumCurrencyId: strOr(src.premiumCurrencyId, d.premiumCurrencyId).trim(),
    premiumCost: Math.max(0, numOr(src.premiumCost, d.premiumCost)),
    keepSeasonHistoryCount: Math.max(1, Math.floor(numOr(src.keepSeasonHistoryCount, d.keepSeasonHistoryCount))),
    defaultTierRewards: Array.isArray(src.defaultTierRewards)
      ? (src.defaultTierRewards as BattlePassTierRewardsConfig[])
      : [],
    seasonOverrides: overrides
      .filter((o): o is Record<string, unknown> => !!o && typeof o === "object")
      .map((o) => ({
        seasonId: typeof o.seasonId === "string" ? o.seasonId : "",
        displayName: typeof o.displayName === "string" ? o.displayName : "",
        startUtc: typeof o.startUtc === "string" ? o.startUtc : "",
        endUtc: typeof o.endUtc === "string" ? o.endUtc : "",
        maxTier: numOr(o.maxTier, DEFAULT_OVERRIDE_PROGRESSION.maxTier),
        passPointsPerTier: numOr(o.passPointsPerTier, DEFAULT_OVERRIDE_PROGRESSION.passPointsPerTier),
        winPassPoints: numOr(o.winPassPoints, DEFAULT_OVERRIDE_PROGRESSION.winPassPoints),
        lossPassPoints: numOr(o.lossPassPoints, DEFAULT_OVERRIDE_PROGRESSION.lossPassPoints),
        threeCrownBonusPassPoints: numOr(
          o.threeCrownBonusPassPoints,
          DEFAULT_OVERRIDE_PROGRESSION.threeCrownBonusPassPoints,
        ),
        tierRewards: Array.isArray(o.tierRewards) ? (o.tierRewards as BattlePassTierRewardsConfig[]) : [],
      })),
  };
}

/**
 * Parses an ISO-8601 date as UTC. A value without "Z" or an offset is read as
 * UTC (Unity parses it with AssumeUniversal), never in the server's local time.
 */
export function parseUtcDate(value: string | null | undefined): Date | null {
  let trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length === 0) {
    return null;
  }

  // "2026-03-01 00:00:00" -> "2026-03-01T00:00:00"
  trimmed = trimmed.replace(/^(\d{4}-\d{2}-\d{2}) (\d)/, "$1T$2");
  const hasTime = /T\d/.test(trimmed);
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  if (hasTime && !hasZone) {
    trimmed += "Z";
  }

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export class BattlePassSettingsStore {
  private static config: BattlePassSettingsConfig = { ...DEFAULT_SETTINGS };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "battle_pass_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[BattlePassSettingsStore] battle_pass_settings.json not found, using defaults.");
      this.config = { ...DEFAULT_SETTINGS };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      this.config = normalizeBattlePassSettings(JSON.parse(raw));
      console.log("[BattlePassSettingsStore] Loaded battle_pass_settings.json");
    } catch (error) {
      console.error("[BattlePassSettingsStore] Failed to parse battle_pass_settings.json", error);
      this.config = { ...DEFAULT_SETTINGS };
    }
  }

  /** Test hook: replaces the active settings (normalized like a loaded file). */
  static set(raw: unknown): void {
    this.config = normalizeBattlePassSettings(raw);
  }

  static get(): BattlePassSettingsConfig {
    return this.config;
  }

  static tryGet(): BattlePassSettingsConfig | null {
    return this.config ?? null;
  }

  static resolveActiveSeason(utcNow: Date = new Date()): ResolvedBattlePassSeasonConfig {
    const config = this.get();
    const overrideSeason = this.tryResolveOverrideSeason(config, utcNow);
    if (overrideSeason) {
      return overrideSeason;
    }

    return this.resolveRecurringSeason(config, utcNow);
  }

  static calculateBattlePassPoints(
    opts: {
      isWin: boolean;
      isThreeCrownWin: boolean;
    },
    utcNow: Date = new Date(),
  ): {
    seasonId: string;
    passPointsAwarded: number;
    isWin: boolean;
    isThreeCrownWin: boolean;
  } {
    const season = this.resolveActiveSeason(utcNow);
    const baseGain = opts.isWin ? season.winPassPoints : season.lossPassPoints;
    const bonus = opts.isThreeCrownWin ? season.threeCrownBonusPassPoints : 0;

    return {
      seasonId: season.seasonId,
      passPointsAwarded: Math.max(0, Math.floor(baseGain + bonus)),
      isWin: !!opts.isWin,
      isThreeCrownWin: !!opts.isThreeCrownWin,
    };
  }

  private static tryResolveOverrideSeason(
    config: BattlePassSettingsConfig,
    utcNow: Date,
  ): ResolvedBattlePassSeasonConfig | null {
    const overrides = Array.isArray(config.seasonOverrides)
      ? config.seasonOverrides
      : [];

    let best: BattlePassSeasonOverrideConfig | null = null;
    let bestStartMs = Number.NEGATIVE_INFINITY;

    for (const candidate of overrides) {
      if (!candidate) {
        continue;
      }

      const start = this.parseUtc(candidate.startUtc);
      const end = this.parseUtc(candidate.endUtc);
      if (!start || !end || end.getTime() <= start.getTime()) {
        continue;
      }

      if (utcNow.getTime() < start.getTime() || utcNow.getTime() >= end.getTime()) {
        continue;
      }

      if (start.getTime() > bestStartMs) {
        best = candidate;
        bestStartMs = start.getTime();
      }
    }

    if (!best) {
      return null;
    }

    return {
      seasonId: this.nonEmpty(best.seasonId, "S00"),
      displayName: this.nonEmpty(best.displayName, this.nonEmpty(best.seasonId, "Season 0")),
      startUtc: best.startUtc,
      endUtc: best.endUtc,
      maxTier: Math.max(1, Math.floor(best.maxTier || 0)),
      passPointsPerTier: Math.max(1, Math.floor(best.passPointsPerTier || 0)),
      winPassPoints: Math.max(0, Math.floor(best.winPassPoints || 0)),
      lossPassPoints: Math.max(0, Math.floor(best.lossPassPoints || 0)),
      threeCrownBonusPassPoints: Math.max(0, Math.floor(best.threeCrownBonusPassPoints || 0)),
      tierRewards: Array.isArray(best.tierRewards) ? best.tierRewards : [],
      isOverride: true,
    };
  }

  private static resolveRecurringSeason(
    config: BattlePassSettingsConfig,
    utcNow: Date,
  ): ResolvedBattlePassSeasonConfig {
    const fallbackAnchor = DEFAULT_SETTINGS.seasonAnchorUtc;
    const anchor = this.parseUtc(config.seasonAnchorUtc) ?? this.parseUtc(fallbackAnchor) ?? new Date(fallbackAnchor);
    const durationDays = Math.max(1, Math.floor(config.seasonDurationDays || 0));

    let seasonIndex = 0;
    const diffMs = utcNow.getTime() - anchor.getTime();
    if (diffMs >= 0) {
      seasonIndex = Math.max(0, Math.floor(diffMs / (durationDays * 24 * 60 * 60 * 1000)));
    }

    const start = new Date(anchor.getTime() + seasonIndex * durationDays * 24 * 60 * 60 * 1000);
    const end = new Date(start.getTime() + durationDays * 24 * 60 * 60 * 1000);
    const seasonNumber = seasonIndex + 1;
    const idPrefix = this.nonEmpty(config.autoSeasonIdPrefix, DEFAULT_SETTINGS.autoSeasonIdPrefix);
    // Not trimmed: the trailing space of "Season " belongs to the name (same as Unity).
    const displayPrefix = strOr(config.autoSeasonDisplayPrefix, DEFAULT_SETTINGS.autoSeasonDisplayPrefix);

    return {
      seasonId: `${idPrefix}${seasonNumber.toString().padStart(2, "0")}`,
      displayName: `${displayPrefix}${seasonNumber}`,
      startUtc: start.toISOString(),
      endUtc: end.toISOString(),
      maxTier: Math.max(1, Math.floor(config.defaultMaxTier || 0)),
      passPointsPerTier: Math.max(1, Math.floor(config.defaultPassPointsPerTier || 0)),
      winPassPoints: Math.max(0, Math.floor(config.defaultWinPassPoints || 0)),
      lossPassPoints: Math.max(0, Math.floor(config.defaultLossPassPoints || 0)),
      threeCrownBonusPassPoints: Math.max(0, Math.floor(config.defaultThreeCrownBonusPassPoints || 0)),
      tierRewards: Array.isArray(config.defaultTierRewards) ? config.defaultTierRewards : [],
      isOverride: false,
    };
  }

  private static parseUtc(value: string | null | undefined): Date | null {
    return parseUtcDate(value);
  }

  private static nonEmpty(value: string | null | undefined, fallback: string): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed.length > 0 ? trimmed : fallback;
  }
}
