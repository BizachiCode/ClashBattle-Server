import assert from "assert";
import {
  VICTORY_GOLD_DEFAULTS,
  VictoryGoldSettingsStore,
  normalizeVictoryGoldSettings,
} from "../server/modules/Store/VictoryGoldSettingsStore.js";

describe("Victory gold settings store", () => {
  afterEach(() => VictoryGoldSettingsStore.set(null));

  it("falls back to the Unity asset defaults (gold currency GO, never 'soft')", () => {
    const cfg = normalizeVictoryGoldSettings(null);
    assert.deepStrictEqual(cfg, VICTORY_GOLD_DEFAULTS);
    assert.strictEqual(cfg.currencyId, "GO");
    assert.strictEqual(cfg.defaultGoldPerWin, 20);
    assert.strictEqual(cfg.defaultDailyLimit, 20);
  });

  it("fills missing or invalid keys with the defaults instead of undefined / NaN", () => {
    const cfg = normalizeVictoryGoldSettings({
      defaultGoldPerWin: "abc",
      currencyId: "   ",
      dailyResetHourUtc: 99,
      arenaOverrides: [{ arenaId: "arena_2", goldPerWin: 30 }, { arenaId: "" }, null],
    });
    assert.strictEqual(cfg.defaultGoldPerWin, 20);
    assert.strictEqual(cfg.defaultDailyLimit, 20);
    assert.strictEqual(cfg.currencyId, "GO");
    assert.strictEqual(cfg.dailyResetHourUtc, 23);
    assert.deepStrictEqual(cfg.arenaOverrides, [{ arenaId: "arena_2", goldPerWin: 30, dailyLimit: 20 }]);
  });

  it("resolves per-arena overrides like VictoryGoldSettings.GetConfigForArena", () => {
    VictoryGoldSettingsStore.set({
      defaultGoldPerWin: 20,
      defaultDailyLimit: 20,
      currencyId: "GO",
      arenaOverrides: [{ arenaId: "arena_2", goldPerWin: 30, dailyLimit: 25 }],
    });
    assert.deepStrictEqual(VictoryGoldSettingsStore.getConfigForArena("arena_1"), { goldPerWin: 20, dailyLimit: 20 });
    assert.deepStrictEqual(VictoryGoldSettingsStore.getConfigForArena("arena_2"), { goldPerWin: 30, dailyLimit: 25 });
    assert.strictEqual(VictoryGoldSettingsStore.getCurrencyId(), "GO");
  });
});
