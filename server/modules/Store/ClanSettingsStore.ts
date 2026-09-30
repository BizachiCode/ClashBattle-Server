// src/modules/Store/ClanSettingsStore.ts

import fs from "fs";
import path from "path";
import {
  ArenaDonationConfigDTO,
  ClanBadgeEntryDTO,
  ClanSettingsConfig,
} from "../DTOs/ClanSettingsDTO.js";

/**
 * Defaults = the ClanSettings script defaults, so a missing file or a missing
 * key behaves like a freshly created asset (never undefined / NaN).
 */
export const DEFAULT_CLAN_SETTINGS: Readonly<ClanSettingsConfig> = Object.freeze({
  maxMembers: 50,
  minNameLength: 3,
  maxNameLength: 32,
  minTagLength: 3,
  maxTagLength: 16,
  maxDescriptionLength: 256,
  maxChatMessageLength: 200,
  minTrophiesToCreate: 0,
  rejoinCooldownSeconds: 3600,
  maxPendingRequestsPerPlayer: 1,
  donationRequestCooldownSeconds: 28800,
  maxDonationsPerPeriod: 10,
  donationPeriodSeconds: 86400,
  donationGoldReward: 5,
  donationExpReward: 1,
  donationContributionReward: 1,
  donationRewardCurrencyId: "GO",
  arenaDonationConfigs: [],
  availableBadges: [],
  availableRegions: [],
});

function int(value: unknown, fallback: number, min: number): number {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

/** Merges a (possibly partial) clan_settings.json over the defaults, key by key. */
export function normalizeClanSettings(raw: unknown): ClanSettingsConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_CLAN_SETTINGS;

  const minNameLength = int(src.minNameLength, d.minNameLength, 1);
  const minTagLength = int(src.minTagLength, d.minTagLength, 1);

  const arenaDonationConfigs: ArenaDonationConfigDTO[] = Array.isArray(src.arenaDonationConfigs)
    ? (src.arenaDonationConfigs as ArenaDonationConfigDTO[])
      .filter((c) => c && typeof c.arenaId === "string" && c.arenaId.length > 0)
      .map((c) => ({ arenaId: c.arenaId, requestableCardCount: int(c.requestableCardCount, 1, 1) }))
    : [];
  const availableBadges: ClanBadgeEntryDTO[] = Array.isArray(src.availableBadges)
    ? (src.availableBadges as ClanBadgeEntryDTO[])
      .filter((b) => b && typeof b.badgeId === "string" && b.badgeId.trim().length > 0)
      .map((b) => ({
        badgeId: b.badgeId.trim(),
        displayName: typeof b.displayName === "string" ? b.displayName : b.badgeId,
        iconIndex: int(b.iconIndex, 0, 0),
      }))
    : [];
  const availableRegions: string[] = Array.isArray(src.availableRegions)
    ? (src.availableRegions as unknown[]).filter((r): r is string => typeof r === "string")
    : [];

  return {
    maxMembers: int(src.maxMembers, d.maxMembers, 1),
    minNameLength,
    maxNameLength: Math.max(minNameLength, int(src.maxNameLength, d.maxNameLength, 1)),
    minTagLength,
    maxTagLength: Math.max(minTagLength, int(src.maxTagLength, d.maxTagLength, 1)),
    maxDescriptionLength: int(src.maxDescriptionLength, d.maxDescriptionLength, 0),
    maxChatMessageLength: int(src.maxChatMessageLength, d.maxChatMessageLength, 1),
    minTrophiesToCreate: int(src.minTrophiesToCreate, d.minTrophiesToCreate, 0),
    rejoinCooldownSeconds: int(src.rejoinCooldownSeconds, d.rejoinCooldownSeconds, 0),
    maxPendingRequestsPerPlayer: int(src.maxPendingRequestsPerPlayer, d.maxPendingRequestsPerPlayer, 1),
    donationRequestCooldownSeconds: int(src.donationRequestCooldownSeconds, d.donationRequestCooldownSeconds, 0),
    maxDonationsPerPeriod: int(src.maxDonationsPerPeriod, d.maxDonationsPerPeriod, 0),
    donationPeriodSeconds: int(src.donationPeriodSeconds, d.donationPeriodSeconds, 1),
    donationGoldReward: int(src.donationGoldReward, d.donationGoldReward, 0),
    donationExpReward: int(src.donationExpReward, d.donationExpReward, 0),
    donationContributionReward: int(src.donationContributionReward, d.donationContributionReward, 0),
    donationRewardCurrencyId: str(src.donationRewardCurrencyId, d.donationRewardCurrencyId),
    arenaDonationConfigs,
    availableBadges,
    availableRegions,
  };
}

/**
 * ClanSettingsStore:
 * Loads and exposes clan_settings.json exported from Unity (ClanSettings asset).
 * A missing file or key falls back to the defaults above.
 */
export class ClanSettingsStore {
  private static config: ClanSettingsConfig = normalizeClanSettings(null);

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "clan_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn(
        "[ClanSettingsStore] clan_settings.json not found, using defaults."
      );
      this.config = normalizeClanSettings(null);
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      this.config = normalizeClanSettings(JSON.parse(raw));
      console.log("[ClanSettingsStore] Loaded clan_settings.json");
    } catch (error) {
      console.error(
        "[ClanSettingsStore] Failed to parse clan_settings.json",
        error
      );
      this.config = normalizeClanSettings(null);
    }
  }

  /** Test hook: replaces the active settings (normalized like a loaded file). */
  static set(raw: unknown): void {
    this.config = normalizeClanSettings(raw);
  }

  static get(): ClanSettingsConfig {
    return this.config;
  }

  static tryGet(): ClanSettingsConfig | null {
    return this.config ?? null;
  }

  /**
   * Requestable cards for the player's arena; an arena without its own entry uses
   * the highest configured arena below it (configs are listed in arena order).
   */
  static getRequestableCardsForArena(arenaId: string | null | undefined, arenaOrder: string[]): number {
    const configs = this.config.arenaDonationConfigs ?? [];
    if (configs.length === 0) return 1;
    const index = arenaId ? arenaOrder.indexOf(arenaId) : -1;
    let best = configs[0];
    for (const c of configs) {
      const ci = arenaOrder.indexOf(c.arenaId);
      if (index >= 0 && ci >= 0 && ci <= index && ci >= arenaOrder.indexOf(best.arenaId)) best = c;
    }
    return Math.max(1, best.requestableCardCount);
  }

  /**
   * A badge id from the exported list (matched ignoring case, like the Unity
   * ClanSettings.IsValidBadge), returned with its canonical spelling; the first
   * badge when unknown.
   */
  static resolveBadgeId(badgeId: string | null | undefined): string {
    const badges = this.config.availableBadges ?? [];
    const wanted = (badgeId ?? "").trim();
    if (badges.length === 0) return wanted;
    const lower = wanted.toLowerCase();
    const match = badges.find((b) => b.badgeId.toLowerCase() === lower);
    return match ? match.badgeId : badges[0].badgeId;
  }

  /** A region from the exported list, or "" (any) when unknown. */
  static resolveRegion(region: string | null | undefined): string {
    const wanted = (region ?? "").trim();
    return (this.config.availableRegions ?? []).includes(wanted) ? wanted : "";
  }
}
