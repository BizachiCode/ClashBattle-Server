// src/modules/Store/ClanWarSettingsStore.ts

import fs from "fs";
import path from "path";
import {
  ClanWarLeagueConfig,
  ClanWarPlacementRewardConfig,
  ClanWarSettingsConfig,
} from "../DTOs/ClanWarDTO.js";
import type { ProgressionRewardConfig } from "../Services/ProgressionRewardService.js";
import { CurrencyStore } from "./CurrencyStore.js";
import { LootboxStore } from "./LootboxStore.js";
import { UnitStore } from "./UnitStore.js";
import { CLAN_WAR_MODE_PREFIX, isClanWarModeId } from "../ClanWar/ClanWarModes.js";

const DEFAULT_WAR_MODE_ID = `${CLAN_WAR_MODE_PREFIX}_1v1`;

/** Above this a league multiplier is treated as a data mistake. */
const MAX_LEAGUE_REWARD_MULTIPLIER = 10;

/** ClanWarSettings script defaults (a missing file or key behaves like a fresh asset). */
const DEFAULT_SETTINGS: ClanWarSettingsConfig = {
  warModeId: DEFAULT_WAR_MODE_ID,
  clansPerRace: 5,
  trainingDays: 3,
  warDays: 4,
  warDecksPerDay: 4,
  finishLineFame: 10000,
  colosseumEveryNthWeek: 4,
  warTrophyDeltasByRank: [50, 20, 0, -10, -20],
  colosseumTrophyMultiplier: 2,
  warBattleWinFame: 200,
  warBattleLossFame: 100,
  trainingFameMultiplier: 0,
  allowJoinDuringWarDays: true,
  requireParticipationForRewards: true,
  warParticipationCurrencyId: "GO",
  warParticipationAmount: 100,
  placementRewards: [],
  leagues: [
    { leagueId: "league_bronze", displayName: "Bronze", minWarTrophies: 0, rewardMultiplier: 1 },
  ],
};

/**
 * ClanWarSettingsStore:
 * Loads Data/clan_war_settings.json, clamps the numbers and drops rewards
 * whose currency / lootbox / unit id does not exist in the loaded data (a bad
 * id would otherwise throw at week end and the reward would never be paid).
 * Must load after CurrencyStore, LootboxStore and UnitStore.
 */
export class ClanWarSettingsStore {
  private static config: ClanWarSettingsConfig = ClanWarSettingsStore.cloneDefaults();

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "clan_war_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn(
        "[ClanWarSettingsStore] clan_war_settings.json not found, using defaults."
      );
      this.config = this.cloneDefaults();
      this.normalize();
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw) as Partial<ClanWarSettingsConfig>;
      this.config = { ...this.cloneDefaults(), ...parsed };
      this.normalize();
      console.log("[ClanWarSettingsStore] Loaded clan_war_settings.json");
    } catch (error) {
      console.error(
        "[ClanWarSettingsStore] Failed to parse clan_war_settings.json",
        error
      );
      this.config = this.cloneDefaults();
      this.normalize();
    }
  }

  static get(): ClanWarSettingsConfig {
    return this.config;
  }

  static tryGet(): ClanWarSettingsConfig | null {
    return this.config ?? null;
  }

  /** League a clan belongs to, from its war trophies. */
  static resolveLeague(warTrophies: number): ClanWarLeagueConfig {
    const leagues = this.config.leagues ?? [];
    let result: ClanWarLeagueConfig = leagues[0] ?? DEFAULT_SETTINGS.leagues[0];
    for (const league of leagues) {
      if (warTrophies >= league.minWarTrophies) result = league;
    }
    return result;
  }

  static resolveLeagueIndex(warTrophies: number): number {
    const leagues = this.config.leagues ?? [];
    let index = 0;
    for (let i = 0; i < leagues.length; i++) {
      if (warTrophies >= leagues[i].minWarTrophies) index = i;
    }
    return index;
  }

  private static cloneDefaults(): ClanWarSettingsConfig {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as ClanWarSettingsConfig;
  }

  /** Clamps designer values so a bad export can't break the week math or the payouts. */
  private static normalize(): void {
    const c = this.config;
    const isBlank = (value: unknown) =>
      value === null || value === undefined || value === "" || typeof value === "boolean";
    const int = (value: unknown, fallback: number) => {
      const n = Number(value);
      return !isBlank(value) && Number.isFinite(n) ? Math.floor(n) : fallback;
    };
    const num = (value: unknown, fallback: number) => {
      const n = Number(value);
      return !isBlank(value) && Number.isFinite(n) ? n : fallback;
    };

    const mode = String(c.warModeId ?? "").trim();
    if (!isClanWarModeId(mode)) {
      if (mode.length > 0) {
        console.warn(
          `[ClanWarSettingsStore] warModeId "${mode}" must start with "${CLAN_WAR_MODE_PREFIX}", using "${DEFAULT_WAR_MODE_ID}".`
        );
      }
      c.warModeId = DEFAULT_WAR_MODE_ID;
    } else {
      c.warModeId = mode;
    }

    c.clansPerRace = Math.max(2, int(c.clansPerRace, 5));
    c.trainingDays = Math.max(0, int(c.trainingDays, 3));
    c.warDays = Math.max(1, int(c.warDays, 4));
    if (c.trainingDays + c.warDays > 7) {
      c.trainingDays = Math.max(0, 7 - c.warDays);
    }
    c.warDecksPerDay = Math.max(1, int(c.warDecksPerDay, 4));
    c.finishLineFame = Math.max(1, int(c.finishLineFame, 10000));
    c.colosseumEveryNthWeek = Math.max(0, int(c.colosseumEveryNthWeek, 4));
    c.colosseumTrophyMultiplier = Math.max(0, num(c.colosseumTrophyMultiplier, DEFAULT_SETTINGS.colosseumTrophyMultiplier));
    c.warBattleWinFame = Math.max(0, int(c.warBattleWinFame, 200));
    c.warBattleLossFame = Math.max(0, int(c.warBattleLossFame, 100));
    // Same [Range(0, 1)] as the Unity field.
    c.trainingFameMultiplier = Math.min(1, Math.max(0, num(c.trainingFameMultiplier, 0)));
    c.allowJoinDuringWarDays = c.allowJoinDuringWarDays !== false;
    c.requireParticipationForRewards = c.requireParticipationForRewards !== false;

    if (!Array.isArray(c.warTrophyDeltasByRank) || c.warTrophyDeltasByRank.length === 0) {
      c.warTrophyDeltasByRank = [...DEFAULT_SETTINGS.warTrophyDeltasByRank];
    }
    c.warTrophyDeltasByRank = c.warTrophyDeltasByRank.map((d) => int(d, 0));

    c.leagues = this.normalizeLeagues(c.leagues);
    c.placementRewards = this.normalizePlacementRewards(c.placementRewards);

    c.warParticipationAmount = Math.max(0, int(c.warParticipationAmount, 0));
    c.warParticipationCurrencyId = String(c.warParticipationCurrencyId ?? "").trim();
    if (
      c.warParticipationCurrencyId.length > 0 &&
      !CurrencyStore.findById(c.warParticipationCurrencyId)
    ) {
      console.warn(
        `[ClanWarSettingsStore] warParticipationCurrencyId "${c.warParticipationCurrencyId}" is not in currencies.json, participation reward disabled.`
      );
      c.warParticipationCurrencyId = "";
    }
    if (c.warParticipationCurrencyId.length === 0) {
      c.warParticipationAmount = 0;
    }
  }

  private static normalizeLeagues(raw: unknown): ClanWarLeagueConfig[] {
    const list = Array.isArray(raw) ? (raw as ClanWarLeagueConfig[]) : [];
    const leagues: ClanWarLeagueConfig[] = [];

    for (const league of list) {
      const leagueId = String(league?.leagueId ?? "").trim();
      if (!leagueId) continue;

      let multiplier = Number(league.rewardMultiplier);
      if (
        !Number.isFinite(multiplier) ||
        multiplier < 0 ||
        multiplier > MAX_LEAGUE_REWARD_MULTIPLIER
      ) {
        console.warn(
          `[ClanWarSettingsStore] League "${leagueId}" has an invalid rewardMultiplier (${league.rewardMultiplier}), using 1.`
        );
        multiplier = 1;
      }

      leagues.push({
        leagueId,
        displayName: String(league.displayName ?? leagueId),
        minWarTrophies: Math.max(0, Math.floor(Number(league.minWarTrophies) || 0)),
        rewardMultiplier: multiplier,
      });
    }

    if (leagues.length === 0) {
      return DEFAULT_SETTINGS.leagues.map((l) => ({ ...l }));
    }
    return leagues.sort((a, b) => a.minWarTrophies - b.minWarTrophies);
  }

  private static normalizePlacementRewards(raw: unknown): ClanWarPlacementRewardConfig[] {
    const list = Array.isArray(raw) ? (raw as ClanWarPlacementRewardConfig[]) : [];
    const result: ClanWarPlacementRewardConfig[] = [];

    for (const entry of list) {
      const rank = Math.floor(Number(entry?.rank));
      if (!Number.isFinite(rank) || rank < 1) continue;

      const rewards = (Array.isArray(entry.rewards) ? entry.rewards : []).filter(
        (reward) => this.isValidReward(reward, rank),
      );
      result.push({ rank, rewards });
    }

    return result.sort((a, b) => a.rank - b.rank);
  }

  /** True when the reward can actually be granted with the loaded data. */
  private static isValidReward(reward: ProgressionRewardConfig, rank: number): boolean {
    const type = String(reward?.rewardType ?? "").trim().toLowerCase();
    const itemId = String(reward?.itemId ?? "").trim();
    const amount = Number(reward?.amount);

    const drop = (why: string) => {
      console.warn(
        `[ClanWarSettingsStore] Dropped rank ${rank} reward ${reward?.rewardType}:${reward?.itemId} (${why}).`
      );
      return false;
    };

    if (!itemId) return drop("missing itemId");
    if (!Number.isFinite(amount) || amount <= 0) return drop("amount must be > 0");

    switch (type) {
      case "currency":
        return CurrencyStore.findById(itemId) ? true : drop("unknown currency id");
      case "lootbox":
        return LootboxStore.findById(itemId) ? true : drop("unknown lootbox id");
      case "unitcopies":
        return UnitStore.findById(itemId) ? true : drop("unknown unit id");
      default:
        return drop("unsupported rewardType");
    }
  }
}
