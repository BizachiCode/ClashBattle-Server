// src/modules/ShopPurchaseService.ts

import { Repository } from "typeorm";

import { User } from "../../entities/User.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerShopPurchaseLog } from "../../entities/PlayerShopPurchaseLog.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";

import { MonetizationService } from "./MonetizationService.js";
import { LootboxService } from "./LootboxService.js";
import { getPresenceNotifyService } from "./PresenceNotifyService.js";
import {
  DailyShopRotationService,
  PurchaseCountKey,
} from "./DailyShopRotationService.js";
import { cardOfferTotalPrice, fixedOfferCopies } from "./DailyShopRotationMath.js";
import { DataStore, UnitStore } from "../Store/DataStore.js";

import {
  ShopSectionConfig,
  ShopCardOfferConfig,
  ShopLootboxOfferConfig,
  ShopCurrencyPackConfig,
  ShopPriceConfig,
} from "../DTOs/ShopConfigDTO.js";
import {
  ShopOfferKind,
  ShopPurchaseRequestDTO,
  ShopPurchaseResultDTO,
} from "../DTOs/ShopPurchaseDTO.js";
import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";
import { mergeLootboxRolls, shopLootboxQuantity } from "./ShopLootboxBundle.js";

/**
 * ShopPurchaseService:
 * Handles validation and execution of shop purchases based on shop.json.
 * Supports card, lootbox and currency pack offers.
 * Only soft/premium-currency purchases are handled here; real-money
 * flows should be implemented in a separate, receipt-secure endpoint.
 */
export class ShopPurchaseService {
  private monetization: MonetizationService;
  private lootboxService: LootboxService;

  constructor(
    private readonly userRepo: Repository<User>,
    private readonly currencyRepo: Repository<PlayerCurrency>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly purchaseLogRepo: Repository<PlayerShopPurchaseLog>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>
  ) {
    this.monetization = new MonetizationService(currencyRepo);
    this.lootboxService = new LootboxService();
  }

  /**
   * Executes a shop purchase paid with soft/premium currency.
   * Real-money offers (priceType === "RealMoney") are rejected here.
   */
  async purchaseWithVirtualCurrency(
    userId: number,
    request: ShopPurchaseRequestDTO
  ): Promise<ShopPurchaseResultDTO> {
    return this.userRepo.manager.transaction(async (txManager) => {
      const transactionalService = new ShopPurchaseService(
        txManager.getRepository(User),
        txManager.getRepository(PlayerCurrency),
        txManager.getRepository(PlayerUnit),
        txManager.getRepository(PlayerProgress),
        txManager.getRepository(PlayerShopPurchaseLog),
        txManager.getRepository(PlayerLootboxLog),
      );

      return transactionalService.purchaseWithVirtualCurrencyInternal(
        userId,
        request,
      );
    });
  }

  private async purchaseWithVirtualCurrencyInternal(
    userId: number,
    request: ShopPurchaseRequestDTO
  ): Promise<ShopPurchaseResultDTO> {
    await this.lockUserForPurchase(userId);

    const shopConfig = DataStore.getShopConfig();
    if (!shopConfig) {
      throw new Error("SHOP_CONFIG_NOT_LOADED");
    }

    const section = DataStore.findShopSection(request.sectionId);
    if (!section) {
      throw new Error("SHOP_SECTION_NOT_FOUND");
    }

    const ctx = await this.resolvePlayerContext(userId);

    switch (request.offerType) {
      case "Card":
        return this.purchaseCardOffer(userId, section, request, ctx);
      case "Lootbox":
        return this.purchaseLootboxOffer(userId, section, request, ctx);
      case "CurrencyPack":
        return this.purchaseCurrencyPackOffer(userId, section, request, ctx);
      default:
        throw new Error("INVALID_OFFER_TYPE");
    }
  }

  private async lockUserForPurchase(userId: number): Promise<void> {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      lock: { mode: "pessimistic_write" },
    });

    if (!user) {
      throw new Error("USER_NOT_FOUND");
    }
  }

  // --------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------

  private async resolvePlayerContext(userId: number): Promise<{
    playerLevel: number;
    arenaId: string | null;
  }> {
    const progress = await this.progressRepo.findOne({
      where: { user: { id: userId } as any },
    });

    // The level lives on PlayerProfile (PlayerProgress has no level field).
    const profile = await this.userRepo.manager.getRepository(PlayerProfile).findOne({
      where: { user: { id: userId } as any },
    });
    const playerLevel = Math.max(1, Math.floor(Number(profile?.level ?? 1)));

    const trophies = progress?.trophies ?? 0;
    const arenaConfig = DataStore.resolveArenaForTrophies(trophies);
    const arenaId = arenaConfig?.arenaId ?? null;

    return { playerLevel, arenaId };
  }

  // ------------------------- Card offer -------------------------

  private async purchaseCardOffer(
  userId: number,
  section: ShopSectionConfig,
  request: ShopPurchaseRequestDTO,
  ctx: { playerLevel: number; arenaId: string | null }
): Promise<ShopPurchaseResultDTO> {
  const unitId = request.unitId?.trim();
  if (!unitId) {
    throw new Error("UNIT_ID_REQUIRED");
  }

  // Fixed offers and rotation candidates are looked up SEPARATELY: they follow
  // different rules, and a fixed offer wins when a unit is in both lists.
  const fixedOffer = (section.fixedCardOffers || []).find(
    (o) => o.unitId === unitId,
  );
  const rotationOffer = fixedOffer
    ? undefined
    : (section.cardRotation?.candidateOffers || []).find(
        (o) => o.unitId === unitId,
      );

  const offer: ShopCardOfferConfig | undefined = fixedOffer ?? rotationOffer;
  if (!offer) {
    throw new Error("SHOP_CARD_OFFER_NOT_FOUND");
  }

  // Never grant copies of a card that is not in units.json (same rule offline).
  if (!UnitStore.findById(offer.unitId)) {
    throw new Error("INVALID_UNIT");
  }

  const price = this.validatePrice(offer.price);
  const priceCurrencyId = price.currencyId ?? null;

  // price.amount is the cost PER COPY. Copies are deterministic, so the client
  // shows exactly what is granted and charged here.
  let addedCopies: number;
  let totalCost: number;
  let isFreeSlot = false;

  if (fixedOffer) {
    this.ensureCardOfferEligibility(offer, ctx);
    await this.ensurePurchaseLimitNotExceeded(userId, section, "Card", {
      unitId: offer.unitId,
      purchaseLimit: offer.purchaseLimit,
    });

    addedCopies = fixedOfferCopies(offer);
    totalCost = cardOfferTotalPrice(offer, addedCopies, false);
  } else {
    // Daily slot: the ROTATION is the authority. It applied the arena/level
    // gates when it drew this card; re-applying them here would lock a player
    // out of the shop they are looking at the moment they drop an arena.
    const slot = await this.dailyRotation().getTodaySlot(userId, section, offer.unitId);
    if (!slot) {
      throw new Error("SHOP_CARD_NOT_IN_ROTATION");
    }

    await this.ensurePurchaseLimitNotExceeded(userId, section, "Card", {
      unitId: slot.unitId,
      purchaseLimit: slot.purchaseLimit,
    });

    addedCopies = slot.copies;
    totalCost = slot.price;
    isFreeSlot = slot.free;
  }

  let priceCurrencyBalance: number | undefined;
  if (priceCurrencyId && totalCost > 0) {
    const balance = await this.monetization.spendCurrency(userId, priceCurrencyId, totalCost);
    priceCurrencyBalance = balance.amount;
  }

  // Apply copies to PlayerUnit
  const totalCopies = await this.addCardCopies(userId, offer.unitId, addedCopies);

  // Log purchase for analytics / limits
  await this.logPurchase(userId, section, "Card", {
    unitId: offer.unitId,
    priceCurrencyId,
    priceAmount: totalCost,
    context: { request, addedCopies, free: isFreeSlot },
  });

  return {
    sectionId: section.sectionId,
    offerType: "Card",
    priceCurrencyId,
    priceAmount: totalCost,
    priceCurrencyBalance,
    unitId: offer.unitId,
    addedCopies,
    totalCopies,
  };
}

  private ensureCardOfferEligibility(
    offer: ShopCardOfferConfig,
    ctx: { playerLevel: number; arenaId: string | null }
  ): void {
    const { playerLevel, arenaId } = ctx;

    // Level restrictions: 0 or negative means "no restriction"
    if (offer.minPlayerLevel > 0 && playerLevel < offer.minPlayerLevel) {
      throw new Error("SHOP_OFFER_LEVEL_TOO_LOW");
    }

    if (offer.maxPlayerLevel > 0 && playerLevel > offer.maxPlayerLevel) {
      throw new Error("SHOP_OFFER_LEVEL_TOO_HIGH");
    }

    // Arena restrictions: both null/empty => no restriction
    if (!this.isArenaWithinRange(arenaId, offer.minArenaId, offer.maxArenaId)) {
      throw new Error("SHOP_OFFER_ARENA_RESTRICTED");
    }
  }

  /**
   * Rotation service bound to the SAME repositories as this purchase - inside
   * the transaction, so the rotation read sees the purchase in progress.
   */
  private dailyRotation(): DailyShopRotationService {
    return new DailyShopRotationService(
      this.progressRepo,
      this.userRepo.manager.getRepository(PlayerProfile),
      this.purchaseLogRepo,
    );
  }

  private async addCardCopies(
  userId: number,
  unitId: string,
  amount: number
): Promise<number> {
  if (amount <= 0) return 0;

  let entry = await this.unitRepo.findOne({
    where: { user: { id: userId } as any, unitId },
  });

  if (!entry) {
    entry = this.unitRepo.create({
      user: { id: userId } as any,
      unitId,
      level: 1,
      copies: amount, 
    });
  } else {
    const current = entry.copies ?? 0;
    entry.copies = current + amount;
  }

  await this.unitRepo.save(entry);
  return entry.copies ?? 0;
}

  // ------------------------- Lootbox offer -------------------------

  private async purchaseLootboxOffer(
    userId: number,
    section: ShopSectionConfig,
    request: ShopPurchaseRequestDTO,
    ctx: { playerLevel: number; arenaId: string | null }
  ): Promise<ShopPurchaseResultDTO> {
    const lootboxId = request.lootboxId?.trim();
    if (!lootboxId) {
      throw new Error("LOOTBOX_ID_REQUIRED");
    }

    const offer: ShopLootboxOfferConfig | undefined =
      section.lootboxOffers?.find((o) => o.lootboxId === lootboxId);

    if (!offer) {
      throw new Error("SHOP_LOOTBOX_OFFER_NOT_FOUND");
    }

    // Arena restrictions only (no level filters for lootbox offer).
    if (!this.isArenaWithinRange(ctx.arenaId, offer.minArenaId, offer.maxArenaId)) {
      throw new Error("SHOP_OFFER_ARENA_RESTRICTED");
    }

    await this.ensurePurchaseLimitNotExceeded(userId, section, "Lootbox", {
      lootboxId: offer.lootboxId,
      purchaseLimit: offer.purchaseLimit,
    });

    // One purchase = price.amount charged once and `quantity` lootboxes opened
    // (same rule as the Offline shop). Their rewards come back as one roll.
    const quantity = shopLootboxQuantity(offer.quantity);
    const price = this.validatePrice(offer.price);
    const priceCurrencyId = price.currencyId ?? null;
    const priceAmount = price.amount;

    // Spend currency (soft/premium). We suppress the per-step push
    // here - the lootbox below may credit the SAME currency, and we
    // emit a single consolidated push at the end so the client never
    // sees an intermediate post-spend balance flash on the way to the
    // final value. The currencies touched by rewards are tracked and
    // pushed at the end.
    const touchedCurrencyIds = new Set<string>();
    if (priceCurrencyId && priceAmount > 0) {
      await this.monetization.spendCurrency(
        userId,
        priceCurrencyId,
        priceAmount,
        { skipNotify: true },
      );
      touchedCurrencyIds.add(priceCurrencyId);
    }

    // Buying a lootbox from the shop immediately opens it and applies rewards
    // (cards / currencies), also logging each opening in PlayerLootboxLog.
    const rolls: LootboxRollResultDTO[] = [];
    for (let i = 0; i < quantity; i++) {
      rolls.push(await this.openAndApplyLootbox(userId, offer.lootboxId, touchedCurrencyIds));
    }
    const roll = mergeLootboxRolls(offer.lootboxId, rolls);

    // priceCurrencyBalance is the FINAL balance - post-spend AND
    // post-reward. The client takes this number verbatim and the
    // LootboxService no longer re-adds reward currency to PlayerSave.
    let priceCurrencyBalance: number | undefined;
    if (priceCurrencyId && priceAmount > 0) {
      const refreshed = await this.monetization.getBalance(userId, priceCurrencyId);
      priceCurrencyBalance = refreshed.amount;
    }

    // Emit ONE consolidated presence push per currency that moved,
    // carrying the final post-everything value. This is what the
    // client uses to repaint the currency display.
    await this.flushCurrencyPushes(userId, touchedCurrencyIds);

    // Log purchase
    await this.logPurchase(userId, section, "Lootbox", {
      lootboxId: offer.lootboxId,
      priceCurrencyId,
      priceAmount,
      context: { request },
    });

    return {
      sectionId: section.sectionId,
      offerType: "Lootbox",
      priceCurrencyId,
      priceAmount,
      priceCurrencyBalance,
      lootboxId: offer.lootboxId,
      lootboxRoll: roll,
    };
  }

  private async openAndApplyLootbox(
    userId: number,
    lootboxId: string,
    touchedCurrencyIds?: Set<string>,
  ): Promise<LootboxRollResultDTO> {
    const roll = this.lootboxService.roll(lootboxId);

    // Apply rewards. Currency reward pushes are suppressed when a
    // {@code touchedCurrencyIds} set is provided - the caller is
    // batching pushes and will emit one consolidated push per
    // currency once all mutations are done.
    for (const reward of roll.rewards) {
      if (!reward) continue;

      if (reward.rewardType === "Currency" && reward.currencyId) {
        await this.monetization.addCurrency(
          userId,
          reward.currencyId,
          reward.amount,
          touchedCurrencyIds ? { skipNotify: true } : undefined,
        );
        touchedCurrencyIds?.add(reward.currencyId);
      } else if (reward.rewardType === "UnitCopies" && reward.unitId) {
        await this.addCardCopies(userId, reward.unitId, reward.amount);
      }
    }

    // Log lootbox opening
    const log = this.lootboxLogRepo.create({
      user: { id: userId } as any,
      lootboxId: roll.lootboxId,
      seed: roll.seed,
      source: "SHOP",
      rewardsJson: JSON.stringify(roll.rewards),
    });
    await this.lootboxLogRepo.save(log);

    return roll;
  }

  /**
   * Emits one presence push per currency mutated during this purchase,
   * each carrying the FINAL post-transaction balance. Called at the
   * end of a flow that suppressed per-step pushes via
   * <code>skipNotify: true</code>. Fire-and-forget - purchases don't
   * need to wait for the WebSocket fan-out.
   */
  private async flushCurrencyPushes(
    userId: number,
    currencyIds: Set<string>,
  ): Promise<void> {
    if (currencyIds.size === 0) return;

    const presence = getPresenceNotifyService();
    await Promise.all(
      Array.from(currencyIds).map(async (currencyId) => {
        try {
          const balance = await this.monetization.getBalance(userId, currencyId);
          presence
            .pushCurrency(userId, currencyId, balance.amount)
            .catch(() => undefined);
        } catch (err) {
          // Skip - getBalance shouldn't realistically fail since we
          // just mutated the row, but if it does the client gets the
          // refreshed value on the next bootstrap.
          void err;
        }
      }),
    );
  }

  // ------------------------- Currency pack offer -------------------------

  private async purchaseCurrencyPackOffer(
    userId: number,
    section: ShopSectionConfig,
    request: ShopPurchaseRequestDTO,
    ctx: { playerLevel: number; arenaId: string | null }
  ): Promise<ShopPurchaseResultDTO> {
    const currencyId = request.currencyId?.trim();
    const packAmount = request.packAmount ?? 0;

    if (!currencyId) {
      throw new Error("CURRENCY_ID_REQUIRED");
    }
    if (packAmount <= 0) {
      throw new Error("PACK_AMOUNT_REQUIRED");
    }

    const offer: ShopCurrencyPackConfig | undefined =
      section.currencyOffers?.find(
        (o) => o.currencyId === currencyId && o.amount === packAmount
      );

    if (!offer) {
      throw new Error("SHOP_CURRENCY_PACK_OFFER_NOT_FOUND");
    }

    // Arena restrictions for currency packs: if both min/max null => no restriction
    if (!this.isArenaWithinRange(ctx.arenaId, undefined, undefined)) {
      // In case in the future you add arena filters to currency packs,
      // they can be enforced here.
    }

    await this.ensurePurchaseLimitNotExceeded(userId, section, "CurrencyPack", {
      currencyId: offer.currencyId,
      packAmount: offer.amount,
      purchaseLimit: 0,
    });

    const price = this.validatePrice(offer.price);
    const priceCurrencyId = price.currencyId ?? null;
    const priceAmount = price.amount;

    let priceCurrencyBalance: number | undefined;
    if (priceCurrencyId && priceAmount > 0) {
      const spent = await this.monetization.spendCurrency(userId, priceCurrencyId, priceAmount);
      priceCurrencyBalance = spent.amount;
    }

    // Grant currency
    const balance = await this.monetization.addCurrency(
      userId,
      offer.currencyId,
      offer.amount
    );

    // If the price currency happens to match the pack currency (e.g.
    // discount pack paid in the same coin), refresh after the grant so
    // the client gets the final balance.
    if (priceCurrencyId && priceCurrencyId === offer.currencyId) {
      priceCurrencyBalance = balance.amount;
    }

    // Log purchase
    await this.logPurchase(userId, section, "CurrencyPack", {
      currencyId: offer.currencyId,
      packAmount: offer.amount,
      priceCurrencyId,
      priceAmount,
      context: { request },
    });

    return {
      sectionId: section.sectionId,
      offerType: "CurrencyPack",
      priceCurrencyId,
      priceAmount,
      priceCurrencyBalance,
      packCurrencyId: offer.currencyId,
      packAmount: offer.amount,
      newCurrencyBalance: balance.amount,
    };
  }

  // ------------------------- Generic validations -------------------------

  private validatePrice(price: ShopPriceConfig): ShopPriceConfig {
    if (!price) {
      throw new Error("SHOP_PRICE_MISSING");
    }

    if (price.priceType === "RealMoney") {
      // This service is only for virtual-currency purchases.
      throw new Error("REAL_MONEY_PURCHASE_NOT_SUPPORTED");
    }

    // A Soft/Premium price without a currency is a data error, never a free
    // offer (same rule as the Offline shop; the Unity exporter refuses it too).
    if (!price.currencyId || !String(price.currencyId).trim()) {
      throw new Error("SHOP_PRICE_CURRENCY_MISSING");
    }

    const amount = Math.max(0, price.amount ?? 0);

    return {
      ...price,
      amount,
    };
  }

  /**
   * Ensures a player does NOT exceed the DAILY purchase limit of an offer.
   * Only purchases since 00:00 UTC count. Throws SHOP_PURCHASE_LIMIT_REACHED.
   */
  private async ensurePurchaseLimitNotExceeded(
    userId: number,
    section: ShopSectionConfig,
    offerType: ShopOfferKind,
    key: PurchaseCountKey & { purchaseLimit?: number }
  ): Promise<void> {
    const limit = Math.max(0, Math.floor(Number(key.purchaseLimit ?? 0)));
    if (limit <= 0) return;

    const count = await this.dailyRotation().countPurchasesToday(
      userId,
      section.sectionId,
      offerType,
      {
        unitId: key.unitId,
        lootboxId: key.lootboxId,
        currencyId: key.currencyId,
        packAmount: key.packAmount,
      },
    );

    if (count >= limit) {
      throw new Error("SHOP_PURCHASE_LIMIT_REACHED");
    }
  }

  private async logPurchase(
    userId: number,
    section: ShopSectionConfig,
    offerType: ShopOfferKind,
    opts: {
      unitId?: string;
      lootboxId?: string;
      currencyId?: string;
      packAmount?: number;
      priceCurrencyId?: string | null;
      priceAmount?: number;
      realMoneyProductId?: string | null;
      context?: any;
    }
  ): Promise<void> {
    const entry = this.purchaseLogRepo.create({
      user: { id: userId } as any,
      sectionId: section.sectionId,
      offerType,
      unitId: opts.unitId ?? null,
      lootboxId: opts.lootboxId ?? null,
      currencyId: opts.currencyId ?? null,
      packAmount: opts.packAmount ?? null,
      priceCurrencyId: opts.priceCurrencyId ?? null,
      priceAmount: opts.priceAmount ?? 0,
      realMoneyProductId: opts.realMoneyProductId ?? null,
      contextJson: opts.context ? JSON.stringify(opts.context) : null,
    });

    await this.purchaseLogRepo.save(entry);
  }

  /**
   * Returns true when arenaId is within the inclusive [minArenaId, maxArenaId] range.
   * If both min/max are empty/null/undefined, there is no arena restriction.
   */
  private isArenaWithinRange(
    currentArenaId: string | null,
    minArenaId?: string | null,
    maxArenaId?: string | null
  ): boolean {
    // No restriction scenario
    if (!minArenaId && !maxArenaId) {
      return true;
    }

    // If current arena is unknown but there is restriction, deny.
    if (!currentArenaId) {
      return false;
    }

    const arenas = DataStore.getArenas();
    if (!arenas.length) {
      // No arena config - safest is to deny.
      return false;
    }

    const indexById = new Map<string, number>();
    arenas.forEach((a, idx) => {
      if (a.arenaId) indexById.set(a.arenaId, idx);
    });

    const currentIndex = indexById.get(currentArenaId);
    if (currentIndex === undefined) {
      return false;
    }

    let minIndex = 0;
    let maxIndex = arenas.length - 1;

    if (minArenaId) {
      const idx = indexById.get(minArenaId);
      if (idx !== undefined) {
        minIndex = idx;
      }
    }

    if (maxArenaId) {
      const idx = indexById.get(maxArenaId);
      if (idx !== undefined) {
        maxIndex = idx;
      }
    }

    return currentIndex >= minIndex && currentIndex <= maxIndex;
  }
}
