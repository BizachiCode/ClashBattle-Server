import assert from "assert";
import { LootboxService } from "../server/modules/Services/LootboxService.js";
import { LootboxStore } from "../server/modules/Store/LootboxStore.js";
import { UnitStore } from "../server/modules/Store/UnitStore.js";
import { CurrencyStore } from "../server/modules/Store/CurrencyStore.js";
import { LootboxDefinition, LootboxRewardConfig } from "../server/modules/DTOs/LootboxConfigDTO.js";
import { mergeLootboxRolls, shopLootboxQuantity } from "../server/modules/Services/ShopLootboxBundle.js";

// Same rules as the Offline roller (OfflineLootboxHandler): at least one roll,
// empty / zero-weight tables refused, unknown unit or currency ids refused.

function unitRow(unitId: string, weight = 10): LootboxRewardConfig {
  return { rewardType: "UnitCopies", unitId, currencyId: "", minAmount: 1, maxAmount: 3, weight };
}

function box(lootboxId: string, rewards: LootboxRewardConfig[], minRolls = 0, maxRolls = 0): LootboxDefinition {
  return { lootboxId, tier: "Common", minRolls, maxRolls, rewards };
}

describe("LootboxService: roll rules (server = offline)", () => {
  const saved: Record<string, unknown> = {};

  before(() => {
    saved.lootbox = (LootboxStore as any).config;
    saved.unit = (UnitStore as any).config;
    saved.currency = (CurrencyStore as any).config;
    (UnitStore as any).config = { units: [{ id: "unit_ok", battleStats: [] }] };
    (CurrencyStore as any).config = { currencies: [{ id: "GO" }] };
    (LootboxStore as any).config = {
      lootboxes: [
        box("zero_rolls", [unitRow("unit_ok")], 0, 0),
        box("empty", []),
        box("no_weight", [unitRow("unit_ok", 0)]),
        box("ghost_unit", [unitRow("unit_ok"), unitRow("unit_ambush")], 1, 1),
        box("ghost_currency", [{ rewardType: "Currency", unitId: "", currencyId: "gold", minAmount: 1, maxAmount: 1, weight: 5 }], 1, 1),
        box("ok", [unitRow("unit_ok"), { rewardType: "Currency", unitId: "", currencyId: "GO", minAmount: 5, maxAmount: 5, weight: 5 }], 2, 4),
      ],
    };
  });

  after(() => {
    (LootboxStore as any).config = saved.lootbox;
    (UnitStore as any).config = saved.unit;
    (CurrencyStore as any).config = saved.currency;
  });

  const service = new LootboxService();

  it("always rolls at least once, even with minRolls/maxRolls 0", () => {
    for (let i = 0; i < 20; i++) {
      assert.strictEqual(service.roll("zero_rolls", `seed-${i}`).rewards.length, 1);
    }
  });

  it("rolls between minRolls and maxRolls", () => {
    for (let i = 0; i < 50; i++) {
      const n = service.roll("ok", `seed-${i}`).rewards.length;
      assert.ok(n >= 2 && n <= 4, `rolls=${n}`);
    }
  });

  it("refuses empty tables and tables without a positive weight", () => {
    assert.throws(() => service.roll("empty"), /LOOTBOX_EMPTY_TABLE/);
    assert.throws(() => service.roll("no_weight"), /LOOTBOX_INVALID_WEIGHTS/);
  });

  it("refuses unknown unit and currency ids before rolling", () => {
    // Deterministic: the whole table is checked, not only the rolled row.
    for (let i = 0; i < 10; i++) {
      assert.throws(() => service.roll("ghost_unit", `seed-${i}`), /INVALID_LOOTBOX_UNIT/);
    }
    assert.throws(() => service.roll("ghost_currency"), /INVALID_LOOTBOX_CURRENCY/);
  });

  it("refuses unknown lootbox ids", () => {
    assert.throws(() => service.roll("nope"), /INVALID_LOOTBOX/);
  });
});

describe("Shop lootbox offer quantity", () => {
  it("opens at least one lootbox and merges several rolls into one", () => {
    assert.strictEqual(shopLootboxQuantity(undefined), 1);
    assert.strictEqual(shopLootboxQuantity(0), 1);
    assert.strictEqual(shopLootboxQuantity(3), 3);
    const a = { lootboxId: "chest", seed: "a", rewards: [{ rewardType: "Currency", unitId: null, currencyId: "GO", amount: 5 }] };
    const b = { lootboxId: "chest", seed: "b", rewards: [{ rewardType: "UnitCopies", unitId: "unit_ok", currencyId: null, amount: 2 }] };
    const merged = mergeLootboxRolls("chest", [a, b] as any);
    assert.strictEqual(merged.seed, "a,b");
    assert.strictEqual(merged.rewards.length, 2);
    assert.strictEqual(mergeLootboxRolls("chest", [a] as any), a);
  });
});
