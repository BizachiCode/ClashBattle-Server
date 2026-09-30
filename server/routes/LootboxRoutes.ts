import { Express, Request, Response } from "express";

import { featureFlags } from "../config.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { extractUserId } from "../utils/extractUserId.js";
import { LootboxStore } from "../modules/Store/LootboxStore.js";
import { getLootboxOpenService } from "../modules/Factories/LootboxFactory.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../modules/Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../modules/Telemetry/ServerTelemetry.js";

/**
 * Test routes for lootboxes.
 * In production, lootboxes should be opened only after validated purchases
 * (shop, battle pass, etc.).
 */
export function registerLootboxRoutes(app: Express): void {
  /**
   * Returns all lootbox definitions loaded from lootboxes.json.
   * Useful for debugging and balancing.
   */
  if (featureFlags.enablePublicConfigRoutes) {
    app.get("/lootboxes/config", async (_req: Request, res: Response) => {
      try {
        const lootboxes = LootboxStore.getAll();
        res.json({ lootboxes });
      } catch (err: any) {
        res
          .status(400)
          .json({ error: err.message || "LOOTBOX_CONFIG_ERROR" });
      }
    });
  }

  /**
   * Test-only endpoint to open a lootbox for the authenticated user.
   * This will:
   * - roll rewards server-side
   * - apply units/currencies to the user
   * - log the operation in player_lootbox_logs
   */
  if (featureFlags.enableUnsafeDevRoutes) {
    app.post(
      "/player/lootboxes/test-open",
      async (req: Request, res: Response) => {
        const auth = getAuthService();
        const lootboxService = getLootboxOpenService();
        let userId = 0;

        try {
          userId = extractUserId(req, auth);
          const { lootboxId } = req.body || {};

          const roll = await lootboxService.openTestLootbox(
            userId,
            String(lootboxId || "")
          );

          trackServerTelemetryEvent(
            {
              eventName: TelemetryEventName.LootboxOpen,
              category: TelemetryEventCategory.Economy,
              severity: "info",
              userId,
              payload: {
                source: "TEST_ROUTE",
                lootboxId: roll.lootboxId,
                rewardCount: Array.isArray(roll.rewards) ? roll.rewards.length : 0,
              },
            },
            req,
          );

          res.json({ roll });
        } catch (err: any) {
          trackServerTelemetryEvent(
            {
              eventName: "lootbox_open_failed",
              category: TelemetryEventCategory.Economy,
              severity: "warn",
              userId: userId > 0 ? userId : null,
              payload: {
                reason: err.message || "LOOTBOX_OPEN_ERROR",
              },
            },
            req,
          );
          res
            .status(400)
            .json({ error: err.message || "LOOTBOX_OPEN_ERROR" });
        }
      }
    );
  }
}
