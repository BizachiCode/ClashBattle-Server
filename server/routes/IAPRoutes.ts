import { Express, Request, Response } from "express";

import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getIAPValidationService } from "../modules/Factories/IAPFactory.js";
import { extractUserId } from "../utils/extractUserId.js";
import { IAPPlatform, IAPValidationRequest } from "../modules/IAP/IAPTypes.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../modules/Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../modules/Telemetry/ServerTelemetry.js";

const VALID_PLATFORMS = new Set<IAPPlatform>(["google", "apple", "stripe"]);
const MAX_RECEIPT_LENGTH = 64_000; // 64 KB max receipt size

/**
 * IAP routes:
 * - POST /player/iap/validate - Validate a store receipt and fulfill the purchase.
 */
export function registerIAPRoutes(app: Express): void {
  app.post("/player/iap/validate", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const iapService = getIAPValidationService();
    let userId = 0;

    try {
      userId = extractUserId(req, auth);
      const body = req.body || {};

      // Validate request fields
      const platform = (body.platform ?? "").trim().toLowerCase() as IAPPlatform;
      if (!VALID_PLATFORMS.has(platform)) {
        return res.status(400).json({ error: "INVALID_PLATFORM" });
      }

      const productId = (body.productId ?? "").trim();
      if (!productId || productId.length > 255) {
        return res.status(400).json({ error: "INVALID_PRODUCT_ID" });
      }

      const receiptData = (body.receiptData ?? "").trim();
      if (!receiptData) {
        return res.status(400).json({ error: "MISSING_RECEIPT_DATA" });
      }
      if (receiptData.length > MAX_RECEIPT_LENGTH) {
        return res.status(400).json({ error: "RECEIPT_TOO_LARGE" });
      }

      const transactionId = body.transactionId
        ? String(body.transactionId).trim()
        : undefined;

      const request: IAPValidationRequest = {
        platform,
        productId,
        receiptData,
        transactionId,
      };

      const result = await iapService.validateAndFulfill(userId, request);

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.IAPPurchaseSuccess,
          category: TelemetryEventCategory.Economy,
          severity: "info",
          userId,
          payload: {
            platform,
            productId,
            transactionId: result.transactionId,
            grantedCount: result.grantedItems.length,
          },
        },
        req,
      );

      res.json({ purchase: result });
    } catch (err: any) {
      const errorMessage = err.message || "IAP_VALIDATION_ERROR";

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.IAPPurchaseFailed,
          category: TelemetryEventCategory.Economy,
          severity: "warn",
          userId: userId > 0 ? userId : null,
          payload: {
            reason: errorMessage,
            platform: req.body?.platform,
            productId: req.body?.productId,
          },
        },
        req,
      );

      res.status(400).json({ error: errorMessage });
    }
  });
}
