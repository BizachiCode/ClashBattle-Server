import { Express, Request, Response } from "express";
import { rateLimitConfig } from "../config.js";
import { createDistributedRateLimit } from "../modules/Infra/RateLimitFactory.js";
import { extractUserId } from "../utils/extractUserId.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getMatchmakingService } from "../modules/Factories/MatchmakingFactory.js";
import { findLiveFriendlyMatchId } from "../modules/Factories/FriendFactory.js";
import {
  toTicketDTO,
  toMatchDTO,
  toMatchDetailsDTO,
} from "../modules/Mappers/MatchmakingDTOMapper.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../modules/Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../modules/Telemetry/ServerTelemetry.js";

const matchmakingLimiter = createDistributedRateLimit("matchmaking", {
  windowMs: rateLimitConfig.globalWindowMs,
  max: rateLimitConfig.matchmakingMax,
});

export function registerMatchmakingRoutes(app: Express): void {
  // Enqueue (stricter limit: 10 req/min)
  app.post("/matchmaking/enqueue", matchmakingLimiter, async (req: Request, res: Response) => {
    const auth = getAuthService();
    const mm = getMatchmakingService();

    try {
      const userId = extractUserId(req, auth);
      const modeId =
        typeof req.body?.modeId === "string" ? req.body.modeId : undefined;
      const preferredRegion =
        typeof req.body?.preferredRegion === "string"
          ? req.body.preferredRegion
          : typeof req.query?.preferredRegion === "string"
          ? req.query.preferredRegion
          : undefined;

      const { ticket, match } = await mm.enqueue(userId, modeId, preferredRegion);
      const fullMatch = match
        ? await mm.getMatchForUserByMatchId(userId, match.matchId)
        : null;

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.MatchmakingEnqueue,
          category: TelemetryEventCategory.Matchmaking,
          severity: "info",
          userId,
          matchId: fullMatch?.matchId ?? null,
          payload: {
            modeId: modeId ?? null,
            ticketStatus: ticket?.status ?? null,
            matchedImmediately: !!fullMatch,
          },
        },
        req,
      );

      if (fullMatch) {
        trackServerTelemetryEvent(
          {
            eventName: TelemetryEventName.MatchmakingMatched,
            category: TelemetryEventCategory.Matchmaking,
            severity: "info",
            userId,
            matchId: fullMatch.matchId,
            payload: {
              modeId: fullMatch.modeId,
              arenaId: fullMatch.arenaId,
              isBotMatch: !!fullMatch.isBotMatch,
            },
          },
          req,
        );
      }

      res.json({
        ticket: ticket ? toTicketDTO(ticket) : null,
        match: fullMatch ? toMatchDTO(fullMatch, userId) : null,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "MATCHMAKING_ENQUEUE_ERROR" });
    }
  });

  // Status
  app.get("/matchmaking/status", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const mm = getMatchmakingService();

    try {
      const userId = extractUserId(req, auth);
      const preferredRegion =
        typeof req.query?.preferredRegion === "string"
          ? req.query.preferredRegion
          : undefined;
      const { ticket, match } = await mm.getStatusByUserId(
        userId,
        preferredRegion,
      );
      // Friendly battles have no ticket: a live one is reported here too, so a
      // restarted client rejoins it through the same resume path.
      const friendlyMatchId =
        !ticket && !match
          ? await findLiveFriendlyMatchId(userId).catch(() => null)
          : null;
      const resumeMatchId = match?.matchId ?? friendlyMatchId;
      const fullMatch = resumeMatchId
        ? await mm.getMatchForUserByMatchId(userId, resumeMatchId)
        : null;

      res.json({
        ticket: ticket ? toTicketDTO(ticket) : null,
        match: fullMatch ? toMatchDTO(fullMatch, userId) : null,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "MATCHMAKING_STATUS_ERROR" });
    }
  });

  // Cancel (stricter limit: 10 req/min)
  app.post("/matchmaking/cancel", matchmakingLimiter, async (req: Request, res: Response) => {
    const auth = getAuthService();
    const mm = getMatchmakingService();

    try {
      const userId = extractUserId(req, auth);
      const cancelled = await mm.cancelForUser(userId);

      if (cancelled) {
        trackServerTelemetryEvent(
          {
            eventName: TelemetryEventName.MatchmakingCancel,
            category: TelemetryEventCategory.Matchmaking,
            severity: "info",
            userId,
          },
          req,
        );
      }

      res.json({ cancelled });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "MATCHMAKING_CANCEL_ERROR" });
    }
  });

  app.get(
    "/matchmaking/match/:matchId",
    async (req: Request, res: Response) => {
      const auth = getAuthService();
      const mm = getMatchmakingService();

      try {
        const userId = extractUserId(req, auth);
        const { matchId } = req.params;

        const match = await mm.getMatchForUserByMatchId(userId, matchId);
        if (!match) {
          return res
            .status(404)
            .json({ error: "MATCH_NOT_FOUND" });
        }

        return res.json({
          match: toMatchDetailsDTO(match, userId),
        });
      } catch (err: any) {
        const message =
          err?.message === "MATCH_ACCESS_DENIED"
            ? "MATCH_ACCESS_DENIED"
            : "MATCH_DETAILS_ERROR";

        const statusCode =
          err?.message === "MATCH_ACCESS_DENIED" ? 403 : 400;

        return res.status(statusCode).json({ error: message });
      }
    }
  );
}
