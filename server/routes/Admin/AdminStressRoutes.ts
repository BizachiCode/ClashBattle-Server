// src/routes/Admin/AdminStressRoutes.ts
//
// Bot-vs-bot battle stress load tester. Used by operators to validate that
// the server can run N concurrent matches in headless mode without missing
// ticks.

import { Express, Request, Response } from "express";
import { getBotBattleLoadTestService } from "../../modules/Factories/BotBattleLoadTestFactory.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";
import { adminLimiter, extractAdminKey } from "./shared.js";

export function registerAdminStressRoutes(app: Express): void {
  app.post(
    "/admin/stress/bot-battles/start",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const stress = getBotBattleLoadTestService();
        const result = await stress.start({
          matches: req.body?.matches,
          modeId: req.body?.modeId,
          arenaId: req.body?.arenaId,
          preferredRegion: req.body?.preferredRegion,
        });

        return res.json(result);
      } catch (error: any) {
        console.error("[AdminStressStart] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.post(
    "/admin/stress/bot-battles/stop",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const stress = getBotBattleLoadTestService();
        const result = await stress.stop();
        return res.json(result);
      } catch (error: any) {
        console.error("[AdminStressStop] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/stress/bot-battles/status",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const stress = getBotBattleLoadTestService();
        const result = await stress.getStatus();
        return res.json(result);
      } catch (error: any) {
        console.error("[AdminStressStatus] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );
}
