import assert from "assert";
import { UnitStore } from "../server/modules/Store/UnitStore.js";
import { UnitsConfig, UnitBattleStatsConfig } from "../server/modules/DTOs/UnitConfigDTO.js";

function stats(level: number, firstAttackHitTime: number): UnitBattleStatsConfig {
  return {
    level,
    hp: 100,
    damage: 10,
    attackCooldown: 1,
    moveSpeed: 1,
    attackRange: 1,
    projectileSpeed: 0,
    splashRadius: 0,
    aggroRange: 5,
    spawnCount: 1,
    deployDelay: 1,
    elixirCost: 3,
    attackAnimationDuration: 1,
    attackHitTime: 0.5,
    firstAttackHitTime,
  };
}

describe("UnitStore: first attack hit time", () => {
  it("treats 0 or negative as inherit (-1) and keeps real fractions", () => {
    const config = {
      units: [
        {
          id: "unit_test",
          battleStats: [stats(1, -1), stats(2, 0), stats(3, 0.25), stats(4, -0.5)],
        },
      ],
    } as unknown as UnitsConfig;

    UnitStore.normalizeFirstAttackHitTime(config);

    const values = config.units[0].battleStats.map((s) => s.firstAttackHitTime);
    assert.deepStrictEqual(values, [-1, -1, 0.25, -1]);
  });
});

describe("UnitStore: upgrade cost into a level", () => {
  const units = {
    units: [
      {
        id: "unit_cost_test",
        economy: { maxLevel: 4, elixirCost: 3 },
        // Level 4 is missing (array stops at level 3): must never be a free upgrade.
        upgradeCostPerLevel: [10, 0],
        upgradeCurrencyId: "GO",
        battleStats: [],
      },
      {
        id: "unit_no_currency",
        economy: { maxLevel: 2, elixirCost: 3 },
        upgradeCostPerLevel: [10],
        upgradeCurrencyId: "",
        battleStats: [],
      },
    ],
  } as unknown as UnitsConfig;

  let previous: UnitsConfig;
  before(() => {
    previous = (UnitStore as any).config;
    (UnitStore as any).config = units;
  });
  after(() => {
    (UnitStore as any).config = previous;
  });

  it("is configured only with a cost above 0 and a currency", () => {
    assert.deepStrictEqual(UnitStore.getUpgradeCostIntoLevel("unit_cost_test", 2), { cost: 10, currencyId: "GO", configured: true });
    assert.strictEqual(UnitStore.getUpgradeCostIntoLevel("unit_cost_test", 3).configured, false); // cost 0
    assert.strictEqual(UnitStore.getUpgradeCostIntoLevel("unit_cost_test", 4).configured, false); // missing entry
    assert.strictEqual(UnitStore.getUpgradeCostIntoLevel("unit_cost_test", 5).configured, false); // above max level
    assert.strictEqual(UnitStore.getUpgradeCostIntoLevel("unit_no_currency", 2).configured, false);
    assert.strictEqual(UnitStore.getUpgradeCostIntoLevel("unit_unknown", 2).configured, false);
  });
});
