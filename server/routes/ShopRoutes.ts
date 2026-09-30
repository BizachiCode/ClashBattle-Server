// src/routes/ShopRoutes.ts

import { Express, Request, Response } from "express";

import { featureFlags } from "../config.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { extractUserId } from "../utils/extractUserId.js";
import { DataStore } from "../modules/Store/DataStore.js";
import {
  getDailyShopRotationService,
  getShopPurchaseService,
} from "../modules/Factories/ShopFactory.js";
import { ShopPurchaseRequestDTO } from "../modules/DTOs/ShopPurchaseDTO.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../modules/Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../modules/Telemetry/ServerTelemetry.js";

/**
 * Shop routes:
 * - Expose shop.json config (for debugging/frontend if needed)
 * - Handle purchase of card, lootbox and currency pack offers.
 */
export function registerShopRoutes(app: Express): void {
  /**
   * Returns the entire shop configuration as loaded from shop.json.
   * Useful for debugging or for a lightweight admin UI.
   */
  if (featureFlags.enablePublicConfigRoutes) {
    app.get("/shop/config", async (_req: Request, res: Response) => {
      try {
        const config = DataStore.getShopConfig();
        if (!config) {
          return res.status(404).json({ error: "SHOP_CONFIG_NOT_LOADED" });
        }
        res.json({ shop: config });
      } catch (err: any) {
        res.status(400).json({ error: err.message || "SHOP_CONFIG_ERROR" });
      }
    });
  }

  /**
   * Today's daily shop for the caller.
   *
   * Response: { daily: DailyShopStateDTO } - the rotation slots of each
   * rotation section (copies, price, free flag, today's count), the daily
   * counters of every limited fixed card / lootbox offer, and the
   * nowUtcMs/nextResetUtcMs pair the client counts down from.
   * Rolls the rotation on the first read of the UTC day.
   */
  app.get("/player/shop/daily", async (req: Request, res: Response) => {
    const auth = getAuthService();

    try {
      const userId = extractUserId(req, auth);
      const state = await getDailyShopRotationService().getStateForUser(userId);
      res.json({ daily: state });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "SHOP_DAILY_ERROR" });
    }
  });

  /**
   * Executes a shop purchase paid with virtual currency (soft/premium).
   * Body must contain:
   * {
   *   sectionId: string,
   *   offerType: "Card" | "Lootbox" | "CurrencyPack",
   *   unitId?: string,
   *   lootboxId?: string,
   *   currencyId?: string,
   *   packAmount?: number
   * }
   */
  app.post("/player/shop/purchase", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const shopService = getShopPurchaseService();
    let userId = 0;

    try {
      userId = extractUserId(req, auth);
      const body = (req.body || {}) as ShopPurchaseRequestDTO;

      const result = await shopService.purchaseWithVirtualCurrency(
        userId,
        body
      );

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.ShopPurchaseSuccess,
          category: TelemetryEventCategory.Economy,
          severity: "info",
          userId,
          payload: {
            sectionId: body.sectionId,
            offerType: body.offerType,
            unitId: body.unitId ?? null,
            lootboxId: body.lootboxId ?? null,
            currencyId: body.currencyId ?? null,
            packAmount: body.packAmount ?? null,
            priceCurrencyId: result.priceCurrencyId ?? null,
            priceAmount: result.priceAmount ?? 0,
          },
        },
        req,
      );

      res.json({ purchase: result });
    } catch (err: any) {
      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.ShopPurchaseFailed,
          category: TelemetryEventCategory.Economy,
          severity: "warn",
          userId: userId > 0 ? userId : null,
          payload: {
            reason: err.message || "SHOP_PURCHASE_ERROR",
          },
        },
        req,
      );
      res.status(400).json({ error: err.message || "SHOP_PURCHASE_ERROR" });
    }
  });
}
