// src/modules/Services/DailyShopRotationMath.ts

import { ShopCardOfferConfig } from "../DTOs/ShopConfigDTO.js";

/**
 * Deterministic draw for the daily card shop.
 *
 * Everything here is a pure function of (seed, pool, slot count) - no DB, no
 * clock, no config lookups. That split keeps {@link DailyShopRotationService}
 * about eligibility and persistence, lets test/daily_shop_rotation_test.ts
 * prove the draw without a database, and lets the offline client mirror the
 * exact same rotation in DailyShopRotationMath.cs.
 *
 * Keep both files in step: a draw changed here but not in C# means an offline
 * player sees a different shop than the server would roll.
 */

/** Rarity order used when `useRarityDistribution` spreads the slots. */
export const RARITY_SPREAD_ORDER = ["Common", "Rare", "Epic", "Legendary"];

/** One UTC day in ms. Every daily reset (rotation, purchase limits) shares it. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC day index: floor(epochMs / DAY_MS). Day 0 = 1970-01-01. */
export function utcDayIndex(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS);
}

// ════════════════════════════════════════════
//  PRNG
// ════════════════════════════════════════════

/**
 * mulberry32 - small 32-bit PRNG that is easy to reproduce bit for bit in C#
 * (DailyShopRotationMath.Rng), so the offline client rolls the same shop.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over a string - folds the section id (and unit id) into a seed. */
export function hashString(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Seed for one (player, day, section) rotation. Mixed so two adjacent user
 * ids or two consecutive days do not produce visibly related shops.
 */
export function dailyRotationSeed(
  userId: number,
  dayIndex: number,
  sectionId: string,
): number {
  let h = (userId >>> 0) ^ Math.imul(dayIndex + 1, 0x9e3779b9);
  h ^= hashString(sectionId || "");
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Seed for the copies of ONE rotation slot. Keyed by the unit id instead of
 * the slot position, so the amount does not change if the pool is edited
 * mid-day and a slot before it disappears.
 */
export function slotCopiesSeed(
  userId: number,
  dayIndex: number,
  sectionId: string,
  unitId: string,
): number {
  return dailyRotationSeed(userId, dayIndex, `${sectionId || ""}|${unitId || ""}`);
}

// ════════════════════════════════════════════
//  CALENDAR
// ════════════════════════════════════════════

/**
 * Day of the week for a UTC day index: 0 = Sunday … 6 = Saturday.
 * 1970-01-01 (day 0) was a Thursday, hence the +4.
 */
export function utcWeekday(dayIndex: number): number {
  return (((dayIndex % 7) + 4) % 7 + 7) % 7;
}

/** Saturday or Sunday, UTC - the days that use the weekend rarity odds. */
export function isWeekendDay(dayIndex: number): boolean {
  const weekday = utcWeekday(dayIndex);
  return weekday === 0 || weekday === 6;
}

// ════════════════════════════════════════════
//  COPIES & PRICE
// ════════════════════════════════════════════

/** Inclusive copies range of an offer. Never below 1 copy. */
export function copiesRange(offer: ShopCardOfferConfig): { min: number; max: number } {
  const min = Math.max(1, Math.floor(Number(offer?.minCopies ?? 0)));
  const max = Math.max(min, Math.floor(Number(offer?.maxCopies ?? 0)));
  return { min, max };
}

/**
 * Copies of a rotation slot for the day: a deterministic draw in
 * [minCopies, maxCopies] from {@link slotCopiesSeed}. The shop shows this
 * number and the purchase grants exactly it.
 */
export function rollSlotCopies(offer: ShopCardOfferConfig, seed: number): number {
  const { min, max } = copiesRange(offer);
  if (min === max) return min;

  const rand = mulberry32(seed);
  return min + Math.floor(rand() * (max - min + 1));
}

/** Copies of a fixed (non-rotation) card offer: always maxCopies. */
export function fixedOfferCopies(offer: ShopCardOfferConfig): number {
  return copiesRange(offer).max;
}

/**
 * Total price of a card purchase: price.amount is PER COPY. Free slots and
 * offers without a currency id cost 0 - the same number the shop displays.
 */
export function cardOfferTotalPrice(
  offer: ShopCardOfferConfig,
  copies: number,
  free: boolean,
): number {
  if (free || !offer?.price?.currencyId) return 0;
  const perCopy = Math.max(0, Math.floor(Number(offer.price.amount ?? 0)));
  return perCopy * Math.max(0, Math.floor(copies));
}

// ════════════════════════════════════════════
//  DRAW
// ════════════════════════════════════════════

/**
 * The authored per-card weight. A missing or non-positive weight counts as 1,
 * so a misconfigured offer is rare rather than impossible.
 */
export function weightOf(offer: ShopCardOfferConfig): number {
  const weight = Math.floor(Number(offer?.weight ?? 0));
  return weight > 0 ? weight : 1;
}

/** How the slots should be drawn. The caller owns eligibility filtering. */
export interface RotationDrawOptions {
  /**
   * Per-rarity slot odds for TODAY, already resolved for weekday/weekend and
   * already stripped of rarities the player has not unlocked. When present
   * (and non-empty) this is the draw that runs.
   */
  rarityWeights?: Record<string, number> | null;

  /** Legacy round-robin spread, used only when `rarityWeights` is empty. */
  useRarityDistribution?: boolean;

  /**
   * Rarities the FIRST slot is restricted to. The first slot is the free one,
   * so restricting it to Common/Rare keeps the daily freebie cheap.
   * Absent/empty = the first slot draws like every other slot.
   */
  firstSlotRarities?: string[] | null;
}

/**
 * Picks the slots of one section out of an ALREADY-FILTERED pool. Never repeats
 * a card and never returns more than the pool holds, so a small pool yields a
 * small shop instead of duplicates.
 *
 * Three draws, in priority order:
 *   1. `rarityWeights` - roll a RARITY per slot, then a card inside it.
 *   2. `useRarityDistribution` - legacy round-robin over the rarities present.
 *   3. otherwise - flat weighted draw straight from the per-card weights.
 */
export function pickRotation(
  pool: ShopCardOfferConfig[],
  slots: number,
  seed: number,
  options: RotationDrawOptions = {},
): ShopCardOfferConfig[] {
  const count = Math.max(0, Math.floor(slots));
  if (count === 0 || pool.length === 0) return [];

  const rand = mulberry32(seed);
  const rarityWeights = options.rarityWeights;
  const firstSlot = (options.firstSlotRarities ?? []).filter(
    (r) => !rarityWeights || (rarityWeights[r] ?? 0) > 0,
  );

  // The free slot is drawn FIRST, off the same RNG stream, from a pool
  // restricted to its allowed rarities.
  const picked: ShopCardOfferConfig[] = [];
  if (firstSlot.length > 0) {
    const restricted = pool.filter((o) => firstSlot.includes(o.rarity ?? ""));
    if (restricted.length > 0) {
      const weights: Record<string, number> = {};
      for (const rarity of firstSlot) {
        weights[rarity] = rarityWeights ? rarityWeights[rarity] : 1;
      }
      picked.push(...drawByRarityWeights(restricted, 1, rand, weights));
    }
  }

  const remainingCount = count - picked.length;
  if (remainingCount <= 0) return picked;

  // The rest never repeats what the free slot already took.
  const rest = pool.filter((o) => !picked.includes(o));

  if (rarityWeights && Object.keys(rarityWeights).length > 0) {
    picked.push(...drawByRarityWeights(rest, remainingCount, rand, rarityWeights));
  } else if (options.useRarityDistribution) {
    picked.push(...drawWithRaritySpread(rest, remainingCount, rand));
  } else {
    picked.push(...drawWeighted(rest, remainingCount, rand));
  }

  return picked;
}

/**
 * Each slot first rolls a RARITY against the authored odds, then picks a card
 * of that rarity by the card's own weight. A rarity drops out once its
 * candidates are used up and the remaining odds renormalise.
 */
export function drawByRarityWeights(
  pool: ShopCardOfferConfig[],
  count: number,
  rand: () => number,
  rarityWeights: Record<string, number>,
): ShopCardOfferConfig[] {
  const byRarity = new Map<string, ShopCardOfferConfig[]>();
  for (const offer of pool) {
    const rarity = offer.rarity ?? "";
    // A rarity with no authored weight is not on sale.
    if (!(Math.floor(Number(rarityWeights[rarity] ?? 0)) > 0)) continue;

    const bucket = byRarity.get(rarity);
    if (bucket) bucket.push(offer);
    else byRarity.set(rarity, [offer]);
  }

  const picked: ShopCardOfferConfig[] = [];
  const taken = new Set<ShopCardOfferConfig>();

  while (picked.length < count) {
    // Rebuilt per slot so the odds renormalise as buckets empty out.
    const available: { rarity: string; weight: number; offers: ShopCardOfferConfig[] }[] = [];
    let total = 0;

    for (const [rarity, offers] of byRarity) {
      const left = offers.filter((o) => !taken.has(o));
      if (left.length === 0) continue;

      const weight = Math.floor(Number(rarityWeights[rarity] ?? 0));
      if (weight <= 0) continue;

      available.push({ rarity, weight, offers: left });
      total += weight;
    }

    if (available.length === 0 || total <= 0) break;

    let roll = rand() * total;
    let chosen = available[available.length - 1];
    for (const entry of available) {
      roll -= entry.weight;
      if (roll < 0) {
        chosen = entry;
        break;
      }
    }

    const [offer] = drawWeighted(chosen.offers, 1, rand);
    picked.push(offer);
    taken.add(offer);
  }

  return picked;
}

/** Weighted sample WITHOUT replacement: pick one by weight, remove it, repeat. */
export function drawWeighted(
  pool: ShopCardOfferConfig[],
  count: number,
  rand: () => number,
): ShopCardOfferConfig[] {
  const remaining = [...pool];
  const picked: ShopCardOfferConfig[] = [];

  while (picked.length < count && remaining.length > 0) {
    let total = 0;
    for (const offer of remaining) total += weightOf(offer);

    let roll = rand() * total;
    let index = remaining.length - 1;
    for (let i = 0; i < remaining.length; i++) {
      roll -= weightOf(remaining[i]);
      if (roll < 0) {
        index = i;
        break;
      }
    }

    picked.push(remaining[index]);
    remaining.splice(index, 1);
  }

  return picked;
}

/**
 * `useRarityDistribution` variant: hands the slots out round-robin over the
 * rarities that have candidates, weighted within each one. Leftover slots
 * fall back to a weighted draw over whatever is left.
 */
export function drawWithRaritySpread(
  pool: ShopCardOfferConfig[],
  count: number,
  rand: () => number,
): ShopCardOfferConfig[] {
  const byRarity = new Map<string, ShopCardOfferConfig[]>();
  for (const offer of pool) {
    const key = offer.rarity ?? "";
    const bucket = byRarity.get(key);
    if (bucket) bucket.push(offer);
    else byRarity.set(key, [offer]);
  }

  // Authored order first, then any rarity the config invented on its own.
  const order = [
    ...RARITY_SPREAD_ORDER.filter((r) => byRarity.has(r)),
    ...[...byRarity.keys()].filter((r) => !RARITY_SPREAD_ORDER.includes(r)),
  ];

  const picked: ShopCardOfferConfig[] = [];
  const taken = new Set<ShopCardOfferConfig>();

  let cursor = 0;
  let exhausted = 0;
  while (picked.length < count && exhausted < order.length) {
    const bucket = byRarity.get(order[cursor % order.length]) ?? [];
    const available = bucket.filter((o) => !taken.has(o));
    cursor++;

    if (available.length === 0) {
      exhausted++;
      continue;
    }

    exhausted = 0;
    const [offer] = drawWeighted(available, 1, rand);
    picked.push(offer);
    taken.add(offer);
  }

  if (picked.length < count) {
    const rest = pool.filter((o) => !taken.has(o));
    picked.push(...drawWeighted(rest, count - picked.length, rand));
  }

  return picked;
}
