import assert from "assert";
import {
  cardOfferTotalPrice,
  copiesRange,
  dailyRotationSeed,
  fixedOfferCopies,
  isWeekendDay,
  mulberry32,
  pickRotation,
  rollSlotCopies,
  slotCopiesSeed,
  utcDayIndex,
  utcWeekday,
} from "../server/modules/Services/DailyShopRotationMath.js";
import { ShopCardOfferConfig } from "../server/modules/DTOs/ShopConfigDTO.js";

// Synthetic pool (no Data/shop.json dependency): 8 Common, 6 Rare, 4 Epic, 3 Legendary.
const SECTION = "daily_shop";
const SLOTS = 6;
const WEIGHTS = { Common: 55, Rare: 30, Epic: 13, Legendary: 2 };

function offer(unitId: string, rarity: string, extra: Partial<ShopCardOfferConfig> = {}): ShopCardOfferConfig {
  return {
    unitId,
    rarity,
    minCopies: 10,
    maxCopies: 100,
    purchaseLimit: 1,
    minPlayerLevel: 0,
    maxPlayerLevel: 0,
    minArenaId: "",
    maxArenaId: "",
    weight: 10,
    price: { priceType: "SoftCurrency", currencyId: "GO", amount: 10 },
    ...extra,
  };
}

const POOL: ShopCardOfferConfig[] = [
  ...Array.from({ length: 8 }, (_, i) => offer(`common_${i}`, "Common")),
  ...Array.from({ length: 6 }, (_, i) => offer(`rare_${i}`, "Rare")),
  ...Array.from({ length: 4 }, (_, i) => offer(`epic_${i}`, "Epic")),
  ...Array.from({ length: 3 }, (_, i) => offer(`legendary_${i}`, "Legendary")),
];

const rarityOf = (unitId: string) => POOL.find((o) => o.unitId === unitId)?.rarity;

function roll(
  userId: number,
  dayIndex: number,
  sectionId = SECTION,
  weights: Record<string, number> | null = WEIGHTS,
  firstSlotRarities: string[] | null = null,
): string[] {
  return pickRotation(POOL, SLOTS, dailyRotationSeed(userId, dayIndex, sectionId), {
    rarityWeights: weights,
    firstSlotRarities,
  }).map((o) => o.unitId);
}

describe("Daily shop rotation math", () => {
  it("uses the UTC calendar (day 0 = Thursday, Sat/Sun weekend)", () => {
    assert.strictEqual(utcWeekday(0), 4);
    assert.strictEqual(isWeekendDay(2), true);
    assert.strictEqual(isWeekendDay(3), true);
    assert.strictEqual(isWeekendDay(4), false);
    assert.strictEqual(utcDayIndex(Date.UTC(2026, 8, 28, 23, 59, 59)), utcDayIndex(Date.UTC(2026, 8, 28)));
    assert.strictEqual(utcDayIndex(Date.UTC(2026, 8, 29)), utcDayIndex(Date.UTC(2026, 8, 28)) + 1);
  });

  it("matches the C# mirror reference vectors (DailyShopRotationMath.cs)", () => {
    const r = mulberry32(123456);
    const draws = [r(), r(), r(), r(), r()].map((v) => v.toFixed(12));
    assert.deepStrictEqual(draws, [
      "0.382333043497",
      "0.797262907494",
      "0.996530237375",
      "0.160011684755",
      "0.208571978845",
    ]);
    assert.strictEqual(dailyRotationSeed(4242, 20712, "daily_shop"), 2632731220);
    assert.strictEqual(slotCopiesSeed(4242, 20712, "daily_shop", "unit_knight"), 1320821738);
  });

  it("is deterministic per (user, day, section)", () => {
    assert.deepStrictEqual(roll(4242, 20712), roll(4242, 20712));

    const base = roll(4242, 20712).join("|");
    assert.notStrictEqual(roll(4243, 20712).join("|"), base, "adjacent user ids got the same shop");
    assert.notStrictEqual(roll(4242, 20713).join("|"), base, "the next day repeated the shop");
    assert.notStrictEqual(roll(4242, 20712, "other_section").join("|"), base, "section id is ignored");
  });

  it("fills every slot with distinct cards", () => {
    for (let user = 1; user <= 500; user++) {
      const ids = roll(user, 20712);
      assert.strictEqual(ids.length, SLOTS, `user ${user} got ${ids.length} slots`);
      assert.strictEqual(new Set(ids).size, ids.length, `user ${user} drew a duplicate`);
    }

    // Same guarantee for the two fallback draws.
    for (let user = 1; user <= 200; user++) {
      for (const opts of [{}, { useRarityDistribution: true }]) {
        const ids = pickRotation(POOL, SLOTS, dailyRotationSeed(user, 20712, SECTION), opts).map((o) => o.unitId);
        assert.strictEqual(ids.length, SLOTS);
        assert.strictEqual(new Set(ids).size, ids.length);
      }
    }
  });

  it("shrinks instead of repeating when the pool is thin", () => {
    const twoCommons = POOL.filter((o) => o.rarity === "Common").slice(0, 2);
    const ids = pickRotation(twoCommons, SLOTS, dailyRotationSeed(7, 20712, SECTION), {
      rarityWeights: { Common: 55, Legendary: 2 },
    }).map((o) => o.unitId);

    assert.strictEqual(ids.length, 2);
    assert.strictEqual(new Set(ids).size, 2);
  });

  it("never draws a rarity without weight (arena-gated legendaries)", () => {
    const gated = { Common: 55, Rare: 30, Epic: 13 };
    for (let d = 0; d < 400; d++) {
      for (const unitId of roll(31337, 20000 + d, SECTION, gated)) {
        assert.notStrictEqual(rarityOf(unitId), "Legendary", `day ${d} drew a gated legendary`);
      }
    }
  });

  it("restricts the free first slot to its rarities without losing a slot", () => {
    const allowed = ["Common", "Rare"];
    for (let d = 0; d < 1500; d++) {
      const ids = roll(9090, 20000 + d, SECTION, WEIGHTS, allowed);
      assert.ok(allowed.includes(rarityOf(ids[0]) ?? ""), `day ${d}: free slot rolled ${rarityOf(ids[0])}`);
      assert.strictEqual(ids.length, SLOTS);
      assert.strictEqual(new Set(ids).size, SLOTS, "the free slot duplicated a paid slot");
    }
  });

  it("draws deterministic copies per slot in [minCopies, maxCopies]", () => {
    const card = offer("unit_knight", "Common", { minCopies: 10, maxCopies: 100 });
    const seen = new Set<number>();

    for (let d = 0; d < 300; d++) {
      const seed = slotCopiesSeed(4242, 20000 + d, SECTION, card.unitId);
      const copies = rollSlotCopies(card, seed);
      assert.strictEqual(copies, rollSlotCopies(card, seed), "same seed, different copies");
      assert.ok(copies >= 10 && copies <= 100, `copies ${copies} out of range`);
      seen.add(copies);
    }
    assert.ok(seen.size > 20, "copies barely vary across days");

    // Degenerate ranges.
    assert.strictEqual(rollSlotCopies(offer("a", "Common", { minCopies: 5, maxCopies: 5 }), 1), 5);
    assert.strictEqual(rollSlotCopies(offer("b", "Common", { minCopies: 20, maxCopies: 3 }), 1), 20);
    assert.deepStrictEqual(copiesRange(offer("c", "Common", { minCopies: 0, maxCopies: 0 })), { min: 1, max: 1 });
    assert.strictEqual(fixedOfferCopies(offer("d", "Common", { minCopies: 10, maxCopies: 50 })), 50);
  });

  it("prices per copy, free slot costs 0", () => {
    const card = offer("unit_archer", "Common", { price: { priceType: "SoftCurrency", currencyId: "GO", amount: 12 } });
    assert.strictEqual(cardOfferTotalPrice(card, 37, false), 444);
    assert.strictEqual(cardOfferTotalPrice(card, 37, true), 0);

    const noCurrency = offer("unit_x", "Common", { price: { priceType: "SoftCurrency", currencyId: "", amount: 12 } });
    assert.strictEqual(cardOfferTotalPrice(noCurrency, 37, false), 0);
  });
});
