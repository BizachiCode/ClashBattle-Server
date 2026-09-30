// src/routes/Admin/AdminDashboardRoutes.ts
//
// Routes that power the operator-facing HTML dashboard:
//   GET /admin/dashboard          - static HTML shell
//   GET /admin/auth/check         - used by the dashboard to verify the key
//   GET /admin/dashboard/summary  - aggregated stats for the dashboard cards

import { Express, Request, Response } from "express";
import { getBalanceInsightsService } from "../../modules/Factories/BalanceInsightsFactory.js";
import { getMatchQualityInsightsService } from "../../modules/Factories/InsightsFactory.js";
import {
  getTelemetryIngestionService,
  getTelemetryService,
} from "../../modules/Factories/TelemetryFactory.js";
import { getBotBattleLoadTestService } from "../../modules/Factories/BotBattleLoadTestFactory.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";
import {
  adminDashboardCsp,
  renderAdminDashboardHtml,
} from "./AdminDashboardHtml.js";
import { adminLimiter, extractAdminKey } from "./shared.js";

export function registerAdminDashboardRoutes(app: Express): void {
  app.get("/admin/dashboard", adminLimiter, async (_req: Request, res: Response) => {
    return res
      .status(200)
      .setHeader("Content-Type", "text/html; charset=utf-8")
      .setHeader("Cache-Control", "no-store")
      .setHeader("Content-Security-Policy", adminDashboardCsp)
      .send(renderAdminDashboardHtml());
  });

  app.get("/admin/auth/check", adminLimiter, async (req: Request, res: Response) => {
    const adminKey = extractAdminKey(req);
    if (!validateAdminKey(adminKey)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    return res.json({
      ok: true,
      authenticated: true,
      serverTime: new Date().toISOString(),
    });
  });

  app.get(
    "/admin/dashboard/summary",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const stress = getBotBattleLoadTestService();
        const telemetry = getTelemetryService();
        const matchQuality = getMatchQualityInsightsService();
        const balance = getBalanceInsightsService();
        const ingestion = getTelemetryIngestionService();

        const [
          stressStatus,
          telemetryOverview,
          telemetryFunnel,
          matchQualityOverview,
          cardBalanceInsights,
        ] =
          await Promise.all([
            stress.getStatus(),
            telemetry.getOverview({ days: 1 }),
            telemetry.getFunnelInsights({ days: 1 }),
            matchQuality.getOverview({ days: 1 }),
            balance.getCardInsights({
              days: 7,
              minSamples: 5,
              limit: 12,
            }),
          ]);

        return res.json({
          generatedAt: new Date().toISOString(),
          stressStatus,
          telemetryOverview,
          telemetryFunnel,
          pipeline: ingestion.getStats(),
          matchQualityOverview,
          cardBalanceInsights,
        });
      } catch (error: any) {
        console.error("[AdminDashboardSummary] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );
}
