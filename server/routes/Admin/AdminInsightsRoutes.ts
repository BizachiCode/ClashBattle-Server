// src/routes/Admin/AdminInsightsRoutes.ts
//
// Read-only analytics endpoints feeding the dashboard cards:
//   /admin/insights/balance/cards
//   /admin/insights/telemetry/{overview, funnel, crashes, pipeline, alerts}
//   /admin/insights/economy/overview
//   /admin/insights/match-quality/overview
//   /admin/insights/retention/cohorts

import { Express, Request, Response } from "express";
import { telemetryAlertConfig } from "../../config.js";
import { getBalanceInsightsService } from "../../modules/Factories/BalanceInsightsFactory.js";
import {
  getEconomyInsightsService,
  getMatchQualityInsightsService,
  getRetentionInsightsService,
} from "../../modules/Factories/InsightsFactory.js";
import {
  getTelemetryIngestionService,
  getTelemetryService,
} from "../../modules/Factories/TelemetryFactory.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";
import { adminLimiter, extractAdminKey, readQueryStringArray } from "./shared.js";

export function registerAdminInsightsRoutes(app: Express): void {
  app.get(
    "/admin/insights/balance/cards",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const balance = getBalanceInsightsService();
        const result = await balance.getCardInsights({
          days: req.query.days,
          minSamples: req.query.minSamples,
          limit: req.query.limit,
          modeId: typeof req.query.modeId === "string" ? req.query.modeId : undefined,
        });

        return res.json(result);
      } catch (error: any) {
        console.error("[AdminBalanceInsights] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/telemetry/overview",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const telemetry = getTelemetryService();
        const result = await telemetry.getOverview({
          days: req.query.days,
        });

        return res.json(result);
      } catch (error: any) {
        console.error("[AdminTelemetryOverview] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/telemetry/funnel",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const telemetry = getTelemetryService();
        const steps = readQueryStringArray(req.query.steps);
        const result = await telemetry.getFunnelInsights({
          days: req.query.days,
          steps,
        });

        return res.json(result);
      } catch (error: any) {
        console.error("[AdminTelemetryFunnel] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/telemetry/crashes",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const telemetry = getTelemetryService();
        const result = await telemetry.getCrashInsights({
          days: req.query.days,
          limit: req.query.limit,
        });

        return res.json(result);
      } catch (error: any) {
        console.error("[AdminTelemetryCrashes] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/telemetry/pipeline",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const ingestion = getTelemetryIngestionService();
        return res.json({
          generatedAt: new Date().toISOString(),
          pipeline: ingestion.getStats(),
        });
      } catch (error: any) {
        console.error("[AdminTelemetryPipeline] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/telemetry/alerts",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const telemetry = getTelemetryService();
        const matchQuality = getMatchQualityInsightsService();

        const [crashInsights, funnelInsights, matchOverview, pipelineStats] =
          await Promise.all([
            telemetry.getCrashInsights({ days: 1, limit: 10 }),
            telemetry.getFunnelInsights({
              days: req.query.days,
              steps: readQueryStringArray(req.query.steps),
            }),
            matchQuality.getOverview({
              days: req.query.days,
            }),
            Promise.resolve(getTelemetryIngestionService().getStats()),
          ]);

        const crashesLastHourApprox = crashInsights.totals.events / 24;
        const firstFunnelUsers = funnelInsights.steps[0]?.users ?? 0;
        const lastFunnelUsers =
          funnelInsights.steps[funnelInsights.steps.length - 1]?.users ?? 0;
        const funnelConversion =
          firstFunnelUsers > 0 ? lastFunnelUsers / firstFunnelUsers : 0;
        const matchDnfRate = Math.max(0, 1 - matchOverview.totals.completionRate);

        const alerts = [
          {
            key: "crashes_per_hour",
            triggered: crashesLastHourApprox >= telemetryAlertConfig.crashesPerHour,
            threshold: telemetryAlertConfig.crashesPerHour,
            value: crashesLastHourApprox,
            message:
              "Approximate crash volume in the last 24h indicates hourly spike risk.",
          },
          {
            key: "funnel_min_conversion",
            triggered:
              firstFunnelUsers > 0 &&
              funnelConversion < telemetryAlertConfig.funnelMinConversion,
            threshold: telemetryAlertConfig.funnelMinConversion,
            value: funnelConversion,
            message: "Core funnel conversion is below configured minimum.",
          },
          {
            key: "match_dnf_rate",
            triggered: matchDnfRate > telemetryAlertConfig.matchDnfMaxRate,
            threshold: telemetryAlertConfig.matchDnfMaxRate,
            value: matchDnfRate,
            message: "Did-not-finish/cancel share is above target.",
          },
          {
            key: "pipeline_drops",
            triggered: pipelineStats.droppedEvents > 0,
            threshold: 0,
            value: pipelineStats.droppedEvents,
            message: "Telemetry queue dropped events due to capacity pressure.",
          },
          {
            key: "pipeline_failures",
            triggered: pipelineStats.totalFailed > 0,
            threshold: 0,
            value: pipelineStats.totalFailed,
            message: "Telemetry pipeline encountered persistence failures.",
          },
        ];

        return res.json({
          generatedAt: new Date().toISOString(),
          thresholds: telemetryAlertConfig,
          snapshots: {
            crashesLast24h: crashInsights.totals.events,
            crashesLastHourApprox,
            funnelConversion,
            matchDnfRate,
            pipeline: pipelineStats,
          },
          alerts,
          hasTriggeredAlerts: alerts.some((alert) => alert.triggered),
        });
      } catch (error: any) {
        console.error("[AdminTelemetryAlerts] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/economy/overview",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const economy = getEconomyInsightsService();
        const result = await economy.getOverview({
          days: req.query.days,
        });
        return res.json(result);
      } catch (error: any) {
        console.error("[AdminEconomyInsights] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/match-quality/overview",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const matchQuality = getMatchQualityInsightsService();
        const result = await matchQuality.getOverview({
          days: req.query.days,
        });
        return res.json(result);
      } catch (error: any) {
        console.error("[AdminMatchQualityInsights] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/insights/retention/cohorts",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const retention = getRetentionInsightsService();
        const result = await retention.getCohorts({
          days: req.query.days,
          windowDays: req.query.windowDays,
        });
        return res.json(result);
      } catch (error: any) {
        console.error("[AdminRetentionInsights] Error:", error);
        return res
          .status(500)
          .json({ error: error.message || "Internal server error" });
      }
    },
  );
}
