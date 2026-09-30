// src/modules/DTOs/ShopConfigDTO.ts

/**
 * Price type as exported by the client.
 * Matches the C# enum ShopPriceType: "SoftCurrency", "PremiumCurrency", "RealMoney".
 */
export type ShopPriceType = "SoftCurrency" | "PremiumCurrency" | "RealMoney";

/**
 * Generic price configuration definition.
 * Used by all offer types (card, lootbox, currency packs).
 */
export interface ShopPriceConfig {
  /** One of: "SoftCurrency", "PremiumCurrency", "RealMoney". */
  priceType: ShopPriceType;

  /**
   * Currency id used when priceType is SoftCurrency or PremiumCurrency.
   * May be null/undefined for pure real-money products.
   */
  currencyId?: string | null;

  /**
   * Numeric amount of currency used to pay for this offer.
   * Usually ignored for real-money products when store price is defined externally.
   */
  amount: number;

  /**
   * IAP product id used by app stores (Google/Apple/etc.) for real-money purchases.
   * Can be null/undefined for non-IAP offers.
   */
  realMoneyProductId?: string | null;
}

/**
 * Single card offer (Clash Royale-style) inside a shop section or rotation config.
 */
export interface ShopCardOfferConfig {
  /** Unit id used by backend and database. */
  unitId: string;

  /** Rarity as a string (e.g. "Common", "Rare", "Epic", "Legendary"). */
  rarity: string;

  /** Inclusive minimum number of card copies in this offer. */
  minCopies: number;

  /** Inclusive maximum number of card copies in this offer. */
  maxCopies: number;

  /**
   * Maximum number of purchases per UTC day (resets at 00:00 UTC).
   * Zero or negative means unlimited.
   */
  purchaseLimit: number;

  /** Minimum player level required for this offer to be visible. */
  minPlayerLevel: number;

  /**
   * Maximum player level where this offer is valid.
   * Zero or negative can mean "no upper bound".
   */
  maxPlayerLevel: number;

  /** Minimum arena id required (based on player's current arena). */
  minArenaId?: string | null;

  /** Maximum arena id allowed. */
  maxArenaId?: string | null;

  /**
   * Relative weight used when picking card offers for daily rotation.
   * Higher weight = more likely to be selected.
   */
  weight: number;

  /** Optional localization key used to display this offer. */
  displayNameKey?: string | null;

  /** Price configuration for this card offer. */
  price: ShopPriceConfig;
}

/**
 * Lootbox offer configuration inside a shop section.
 */
export interface ShopLootboxOfferConfig {
  /** Lootbox id as defined in lootboxes.json. */
  lootboxId: string;

  /**
   * Lootboxes opened per purchase (at least 1). The price is charged once;
   * the rewards of every chest come back merged into one lootboxRoll.
   */
  quantity: number;

  /**
   * Maximum number of purchases per UTC day (resets at 00:00 UTC).
   * Zero or negative means unlimited.
   */
  purchaseLimit: number;

  /** Minimum arena id where this offer is valid. */
  minArenaId?: string | null;

  /** Maximum arena id where this offer is valid. */
  maxArenaId?: string | null;

  /** Localization key for lootbox display name in the shop. */
  displayNameKey?: string | null;

  /** Price configuration for this lootbox offer. */
  price: ShopPriceConfig;
}

/**
 * Currency pack offer (soft or premium currency, can be paid by other currency or real-money).
 */
export interface ShopCurrencyPackConfig {
  /** Currency id granted by this pack (e.g. "gold", "gems"). */
  currencyId: string;

  /** Amount of currency granted by this pack. */
  amount: number;

  /** Localization key for pack display name. */
  displayNameKey?: string | null;

  /**
   * Optional badge key for UI (e.g. "best_value", "most_popular").
   * Used by client-side presentation only.
   */
  uiBadgeKey?: string | null;

  /** Price configuration for this currency pack. */
  price: ShopPriceConfig;
}

/**
 * How often one rarity wins a daily shop slot, and from which arena it may
 * appear at all. One row per rarity; a rarity with no row never appears.
 */
export interface ShopRarityRotationWeightConfig {
  /** Rarity this row configures ("Common", "Rare", "Epic", "Legendary"). */
  rarity: string;

  /** Relative chance of a slot rolling this rarity on a weekday (Mon-Fri UTC). */
  weight: number;

  /** Same for Saturday/Sunday UTC. Zero means "reuse the weekday weight". */
  weekendWeight: number;

  /**
   * Arena the player must have REACHED (best trophies) before this rarity can
   * appear at all. Empty means no gate. Applies on top of each card's own
   * minArenaId.
   */
  minArenaId?: string | null;
}

/**
 * Configuration for daily card rotation (Clash Royale-style card shop).
 */
export interface ShopCardRotationConfig {
  /** Maximum number of card slots that should be active per day. */
  maxDailyCardSlots: number;

  /**
   * Legacy fallback, read ONLY when `rarityWeights` is empty: spreads the slots
   * round-robin over the rarities that have candidates.
   */
  useRarityDistribution: boolean;

  /**
   * Per-rarity slot odds: a slot rolls a RARITY first and a card inside it
   * second. Empty falls back to drawing straight from the per-card weights.
   */
  rarityWeights?: ShopRarityRotationWeightConfig[] | null;

  /** When true, the FIRST slot of the day is free (the server charges 0). */
  firstSlotFree?: boolean | null;

  /**
   * Rarities the free slot may roll. Empty/absent = whatever the normal odds
   * allow (a free legendary becomes possible).
   */
  firstSlotRarities?: string[] | null;

  /**
   * All possible card offers that can be selected into the daily rotation.
   * Server can apply filters and random weights based on this list.
   */
  candidateOffers: ShopCardOfferConfig[];
}

/**
 * Top-level section of the shop (e.g. "daily_shop", "chests", "currencies").
 */
export interface ShopSectionConfig {
  /** Unique section identifier used by client and server. */
  sectionId: string;

  /** Localization key for section title. */
  titleKey: string;

  /** Sort order in UI (lower values appear earlier). */
  order: number;

  /** If true, this section uses daily card rotation rules. */
  isDailyCardRotationSection: boolean;

  /**
   * Configuration for daily card rotation.
   * Only present when isDailyCardRotationSection is true.
   */
  cardRotation?: ShopCardRotationConfig | null;

  /** Static card offers always shown in this section. */
  fixedCardOffers: ShopCardOfferConfig[];

  /** Lootbox offers shown in this section. */
  lootboxOffers: ShopLootboxOfferConfig[];

  /** Currency pack offers shown in this section. */
  currencyOffers: ShopCurrencyPackConfig[];
}

/**
 * Root payload for shop.json, exported by the Unity client.
 */
export interface ShopConfig {
  /** Optional client version string (e.g. "1.0.0"). */
  clientVersion?: string | null;

  /** All top-level shop sections. */
  sections: ShopSectionConfig[];
}
