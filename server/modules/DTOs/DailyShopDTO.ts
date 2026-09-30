// src/modules/DTOs/DailyShopDTO.ts

import { ShopOfferKind } from "./ShopPurchaseDTO.js";

/**
 * One card slot of the daily rotation, exactly as the player may buy it today.
 * `copies` and `price` are what the purchase grants and charges.
 */
export interface DailyShopSlotDTO {
  /** Unit id of the candidate offer picked for this slot. */
  unitId: string;

  /** Copies granted per purchase: a fixed draw in [minCopies, maxCopies] for the day. */
  copies: number;

  /** Total price per purchase (per-copy price × copies). 0 for the free slot. */
  price: number;

  /** Currency charged ("" when the offer has none). */
  currencyId: string;

  /** Purchases of this slot today (UTC). */
  purchasedToday: number;

  /** Purchases allowed per UTC day. Zero means unlimited. */
  purchaseLimit: number;

  /** purchaseLimit > 0 && purchasedToday >= purchaseLimit. */
  soldOut: boolean;

  /** The daily freebie. At most one slot per section, decided by the server. */
  free: boolean;
}

/** Today's rotation for ONE shop section. */
export interface DailyShopSectionDTO {
  /** Section id this rotation belongs to (e.g. "daily_shop"). */
  sectionId: string;

  /** Cards on sale today, in draw order. */
  slots: DailyShopSlotDTO[];
}

/** Daily purchase counter of a NON-rotation offer that has a purchaseLimit. */
export interface DailyShopLimitDTO {
  sectionId: string;

  /** "Card" (fixed card offer) or "Lootbox". */
  offerType: ShopOfferKind;

  /** unitId for cards, lootboxId for lootboxes. */
  itemId: string;

  purchasedToday: number;
  purchaseLimit: number;
  soldOut: boolean;
}

/**
 * Response of GET /player/shop/daily (wrapped as { daily }).
 *
 * `nextResetUtcMs` / `nowUtcMs` come as a pair so the client counts down from
 * the difference instead of trusting the device clock.
 */
export interface DailyShopStateDTO {
  /** UTC day index the rotation belongs to (floor(nowMs / 86400000)). */
  dayIndex: number;

  /** Epoch ms of the next midnight UTC - rotation and limits reset then. */
  nextResetUtcMs: number;

  /** Server time when this payload was built. */
  nowUtcMs: number;

  /** Rotation sections only. */
  sections: DailyShopSectionDTO[];

  /** Every non-rotation offer with purchaseLimit > 0, counted for today. */
  limits: DailyShopLimitDTO[];
}
