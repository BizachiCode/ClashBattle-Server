import assert from "assert";

import {
  DEFAULT_MATCHMAKING_SETTINGS,
  MatchmakingSettingsStore,
  normalizeMatchmakingSettings,
} from "../server/modules/Store/MatchmakingSettingsStore.js";
import {
  DEFAULT_CLAN_SETTINGS,
  ClanSettingsStore,
  normalizeClanSettings,
} from "../server/modules/Store/ClanSettingsStore.js";
import {
  BattlePassSettingsStore,
  normalizeBattlePassSettings,
  parseUtcDate,
} from "../server/modules/Store/BattlePassSettingsStore.js";
import { normalizeTrophyRoadSettings } from "../server/modules/Store/TrophyRoadSettingsStore.js";
import { normalizeChestSlotSettings } from "../server/modules/Store/ChestSlotSettingsStore.js";
import { addAccountExp, expToNextLevel } from "../server/modules/Services/AccountExpService.js";

function assertNoNaN(obj: Record<string, unknown>, label: string): void {
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "number") assert.ok(Number.isFinite(value), `${label}.${key} is ${value}`);
  }
}

describe("Settings stores (Unity SO exports merged over the SO defaults)", () => {
  afterEach(() => {
    MatchmakingSettingsStore.set(null);
    ClanSettingsStore.set(null);
    BattlePassSettingsStore.set(null);
  });

  describe("MatchmakingSettingsStore", () => {
    it("defaults equal the MatchmakingSettings asset (SameArena, 5 s bot)", () => {
      assert.strictEqual(DEFAULT_MATCHMAKING_SETTINGS.matchingMode, "SameArena");
      assert.strictEqual(DEFAULT_MATCHMAKING_SETTINGS.botFallbackTimeoutSeconds, 5);
      MatchmakingSettingsStore.set(null);
      assert.strictEqual(MatchmakingSettingsStore.getBotTimeoutMs(), 5000);
      assert.strictEqual(MatchmakingSettingsStore.getMaxQueueTimeMs(), 60000);
    });

    it("a missing key falls back to its default (no NaN bot timeout)", () => {
      MatchmakingSettingsStore.set({ matchingMode: "TrophyDifference", trophyTolerance: 250 });
      assert.strictEqual(MatchmakingSettingsStore.getBotTimeoutMs(), 5000);
      assert.strictEqual(MatchmakingSettingsStore.getTrophyTolerance(), 250);
      assert.strictEqual(MatchmakingSettingsStore.getTrophyToleranceExpansionPerSecond(), 10);
      assert.strictEqual(MatchmakingSettingsStore.isBotFallbackAllowed(), true);
      assert.strictEqual(MatchmakingSettingsStore.isTrophyDifferenceMode(), true);
      assertNoNaN(normalizeMatchmakingSettings({ botFallbackTimeoutSeconds: "abc" }) as never, "mm");
    });

    it("clamps to the inspector ranges and ignores the removed rate limit key", () => {
      const s = normalizeMatchmakingSettings({
        botFallbackTimeoutSeconds: 999,
        maxQueueTimeSeconds: 1,
        enqueueRateLimitPerMinute: 3,
      });
      assert.strictEqual(s.botFallbackTimeoutSeconds, 60);
      assert.strictEqual(s.maxQueueTimeSeconds, 10);
      assert.ok(!("enqueueRateLimitPerMinute" in s));
    });
  });

  describe("ClanSettingsStore", () => {
    it("defaults mirror ClanSettings (GO currency, never 'soft')", () => {
      assert.strictEqual(DEFAULT_CLAN_SETTINGS.donationRewardCurrencyId, "GO");
      assert.strictEqual(DEFAULT_CLAN_SETTINGS.maxChatMessageLength, 200);
      assertNoNaN(normalizeClanSettings({}) as never, "clan");
    });

    it("partial json keeps the other defaults", () => {
      const s = normalizeClanSettings({ maxMembers: 30, rejoinCooldownSeconds: null });
      assert.strictEqual(s.maxMembers, 30);
      assert.strictEqual(s.rejoinCooldownSeconds, 3600);
      assert.strictEqual(s.maxDonationsPerPeriod, 10);
      assert.strictEqual(s.donationExpReward, 1);
    });

    it("badge ids match ignoring case and return the canonical spelling", () => {
      ClanSettingsStore.set({
        availableBadges: [
          { badgeId: "clan_badge_1", displayName: "1", iconIndex: 0 },
          { badgeId: "Clan_Badge_2", displayName: "2", iconIndex: 1 },
        ],
      });
      assert.strictEqual(ClanSettingsStore.resolveBadgeId("CLAN_BADGE_2"), "Clan_Badge_2");
      assert.strictEqual(ClanSettingsStore.resolveBadgeId("unknown"), "clan_badge_1");
    });
  });

  describe("BattlePassSettingsStore", () => {
    it("season dates without Z are read as UTC", () => {
      assert.strictEqual(parseUtcDate("2026-03-01T00:00:00")!.toISOString(), "2026-03-01T00:00:00.000Z");
      assert.strictEqual(parseUtcDate("2026-03-01 06:30")!.toISOString(), "2026-03-01T06:30:00.000Z");
      assert.strictEqual(parseUtcDate("2026-03-01T00:00:00Z")!.toISOString(), "2026-03-01T00:00:00.000Z");
      assert.strictEqual(parseUtcDate("2026-03-01T00:00:00-03:00")!.toISOString(), "2026-03-01T03:00:00.000Z");
      assert.strictEqual(parseUtcDate("nope"), null);
    });

    it("override ranges without Z resolve in UTC", () => {
      BattlePassSettingsStore.set({
        seasonOverrides: [{ seasonId: "EV", startUtc: "2026-05-01T00:00:00", endUtc: "2026-05-02T00:00:00" }],
      });
      assert.strictEqual(
        BattlePassSettingsStore.resolveActiveSeason(new Date("2026-05-01T00:30:00Z")).seasonId,
        "EV",
      );
      assert.notStrictEqual(
        BattlePassSettingsStore.resolveActiveSeason(new Date("2026-04-30T23:30:00Z")).seasonId,
        "EV",
      );
    });

    it("missing keys use the defaults (no free premium, no 1-day seasons)", () => {
      const s = normalizeBattlePassSettings({ defaultMaxTier: 20 });
      assert.strictEqual(s.defaultMaxTier, 20);
      assert.strictEqual(s.premiumCost, 500);
      assert.strictEqual(s.seasonDurationDays, 28);
      assert.strictEqual(s.keepSeasonHistoryCount, 6);
      BattlePassSettingsStore.set({});
      const season = BattlePassSettingsStore.resolveActiveSeason(new Date("2026-01-06T00:00:00Z"));
      assert.strictEqual(season.displayName, "Season 1");
      assert.strictEqual(season.winPassPoints, 10);
    });
  });

  describe("Trophy road / chest slot stores", () => {
    it("partial json keeps defaults and clamps", () => {
      const tr = normalizeTrophyRoadSettings({ seasonResetKeepRatio: 3 });
      assert.strictEqual(tr.resetWithSeason, true);
      assert.strictEqual(tr.seasonResetAboveTrophies, 4000);
      assert.strictEqual(tr.seasonResetKeepRatio, 1);
      const cs = normalizeChestSlotSettings({ dailyChestLimit: 99, chestTypes: [{ chestId: "a" }, null] });
      assert.strictEqual(cs.dailyChestLimit, 8);
      assert.strictEqual(cs.chestTypes.length, 1);
      assert.strictEqual(normalizeChestSlotSettings({}).dailyChestLimit, 3);
    });
  });

  describe("Account EXP (card upgrades, clan donations)", () => {
    it("levels up with the curve and caps at playerMaxLevel", () => {
      assert.deepStrictEqual(addAccountExp(1, 0, 25, [20, 50], 50), { level: 2, exp: 5 });
      assert.deepStrictEqual(addAccountExp(1, 0, 1000, [20, 50], 3), { level: 3, exp: 0 });
      assert.deepStrictEqual(addAccountExp(3, 0, 10, [20, 50], 3), { level: 3, exp: 0 });
      assert.strictEqual(expToNextLevel([], 2), 125);
      assert.strictEqual(expToNextLevel([20, 50], 10), 50);
    });
  });
});
