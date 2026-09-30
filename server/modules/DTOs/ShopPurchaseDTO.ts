// src/modules/DTOs/ShopPurchaseDTO.ts

import { LootboxRollResultDTO } from "./LootboxDTO.js";

/**
 * Type of shop offer handled by the purchase endpoint.
 */
export type ShopOfferKind = "Card" | "Lootbox" | "CurrencyPack";

/**
 * Request payload for /shop/purchase.
 * The combination of fields used depends on offerType.
 */
export interface ShopPurchaseRequestDTO {
  /** Section where the offer lives (e.g. "daily_shop", "chests", "currencies"). */
  sectionId: string;

  /** Offer type: "Card", "Lootbox" or "CurrencyPack". */
  offerType: ShopOfferKind;

  /**
   * Unit id for Card offers.
   * Required when offerType === "Card".
   */
  unitId?: string;

  /**
   * Lootbox id for Lootbox offers.
   * Required when offerType === "Lootbox".
   */
  lootboxId?: string;

  /**
   * Currency id for CurrencyPack offers.
   * Required when offerType === "CurrencyPack".
   */
  currencyId?: string;

  /**
   * Currency amount for CurrencyPack offers.
   * Used to distinguish multiple packs of the same currency.
   */
  packAmount?: number;
}

/**
 * Result payload returned by /shop/purchase.
 */
export interface ShopPurchaseResultDTO {
  sectionId: string;
  offerType: ShopOfferKind;

  /** Currency used to pay, if any. */
  priceCurrencyId?: string | null;
  priceAmount: number;

  /**
   * Authoritative balance of {@link priceCurrencyId} AFTER the spend.
   * The client must use this value directly instead of computing
   * "current - priceAmount" locally - the local cache may be stale
   * if a battle reward / lootbox / GM grant landed since the last
   * sync and a local subtraction would underflow to 0.
   */
  priceCurrencyBalance?: number;

  // ---- Card purchase result ----
  unitId?: string;
  addedCopies?: number;
  totalCopies?: number;

  // ---- Lootbox purchase result ----
  lootboxId?: string;
  lootboxRoll?: LootboxRollResultDTO;

  // ---- Currency pack purchase result ----
  packCurrencyId?: string;
  packAmount?: number;
  newCurrencyBalance?: number;
}
