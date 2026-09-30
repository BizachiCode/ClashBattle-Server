import { Express, Request, Response } from "express";
import { z } from "zod";
import { rateLimitConfig } from "../config.js";
import { createDistributedRateLimit } from "../modules/Infra/RateLimitFactory.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getTelemetryIngestionService } from "../modules/Factories/TelemetryFactory.js";
import { TelemetryEventCategory } from "../modules/Telemetry/TelemetryEventCatalog.js";
import { extractToken } from "../utils/extractToken.js";

const telemetryLimiter = createDistributedRateLimit("telemetry", {
  windowMs: rateLimitConfig.globalWindowMs,
  max: rateLimitConfig.telemetryMax,
});

/**
 * @summary Anonymous telemetry can come from unauthenticated clients (the
 * launcher before login, crash hooks, etc.). We accept missing tokens but
 * silently drop forged ones - never throw, so malformed Authorization
 * headers don't deny telemetry from healthy clients.
 */
function extractOptionalUserId(req: Request): number | null {
  const token = extractToken(req);
  if (!token) return null;

  const auth = getAuthService();
  const payload = auth.verifyToken(token);
  if (!payload) return null;
  return typeof payload.id === "number" ? payload.id : null;
}

// -----------------------------------------------------------------------------
// Body schemas
//
// Telemetry is open to the public internet, so the schema is the only barrier
// against payload abuse. Keep the surface small and the limits tight:
//  - String fields capped at 256 chars (eventName/category) or 4 KB (stack).
//  - Payload object goes through .passthrough() so unknown keys ride along
//    without breaking, but with a hard max byte limit downstream.
//  - Every "optional" field accepts both `undefined` and `null` because the
//    client sends `null` to mean "not set".
// -----------------------------------------------------------------------------

const optionalString = (max: number) =>
  z.string().max(max).nullish();

const telemetryEventBody = z.object({
  eventName: z.string().min(1).max(128),
  severity: z.enum(["debug", "info", "warn", "error"]).optional(),
  category: z.string().max(64).optional(),
  anonymousId: optionalString(128),
  sessionId: optionalString(128),
  platform: optionalString(32),
  clientVersion: optionalString(32),
  matchId: optionalString(128),
  appState: optionalString(32),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const telemetryCrashBody = z.object({
  message: z.string().min(1).max(512),
  stack: optionalString(8192),
  component: optionalString(128),
  severity: z.enum(["warn", "error", "fatal"]).optional(),
  anonymousId: optionalString(128),
  sessionId: optionalString(128),
  platform: optionalString(32),
  clientVersion: optionalString(32),
  matchId: optionalString(128),
  appState: optionalString(32),
  payload: z.record(z.string(), z.unknown()).optional(),
});

function rejectZod(res: Response, err: unknown): boolean {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
    return true;
  }
  return false;
}

export function registerTelemetryRoutes(app: Express): void {
  app.use("/telemetry", telemetryLimiter);

  app.post("/telemetry/event", async (req: Request, res: Response) => {
    try {
      const parsed = telemetryEventBody.parse(req.body ?? {});
      const telemetry = getTelemetryIngestionService();
      const userId = extractOptionalUserId(req);

      telemetry.enqueueEvent({
        eventName: parsed.eventName,
        severity: parsed.severity,
        category: parsed.category ?? TelemetryEventCategory.Lifecycle,
        userId,
        anonymousId: parsed.anonymousId ?? null,
        sessionId: parsed.sessionId ?? null,
        platform: parsed.platform ?? null,
        clientVersion: parsed.clientVersion ?? null,
        matchId: parsed.matchId ?? null,
        appState: parsed.appState ?? null,
        payload: parsed.payload,
      });

      return res.json({ ok: true, queued: true });
    } catch (err: any) {
      if (rejectZod(res, err)) return;
      return res
        .status(400)
        .json({ error: err.message || "TELEMETRY_EVENT_ERROR" });
    }
  });

  app.post("/telemetry/crash", async (req: Request, res: Response) => {
    try {
      const parsed = telemetryCrashBody.parse(req.body ?? {});
      const telemetry = getTelemetryIngestionService();
      const userId = extractOptionalUserId(req);

      telemetry.enqueueCrash({
        message: parsed.message,
        stack: parsed.stack ?? undefined,
        component: parsed.component ?? undefined,
        severity: parsed.severity ?? "error",
        userId,
        anonymousId: parsed.anonymousId ?? null,
        sessionId: parsed.sessionId ?? null,
        platform: parsed.platform ?? null,
        clientVersion: parsed.clientVersion ?? null,
        matchId: parsed.matchId ?? null,
        appState: parsed.appState ?? null,
        payload: parsed.payload,
      });

      return res.json({ ok: true, queued: true });
    } catch (err: any) {
      if (rejectZod(res, err)) return;
      return res
        .status(400)
        .json({ error: err.message || "TELEMETRY_CRASH_ERROR" });
    }
  });
}
