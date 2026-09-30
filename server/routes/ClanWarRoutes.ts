import { Express, Request, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

import { rateLimitConfig } from "../config.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getClanWarService } from "../modules/Factories/ClanWarFactory.js";
import { getMatchmakingService } from "../modules/Factories/MatchmakingFactory.js";
import {
  toTicketDTO,
  toMatchDTO,
} from "../modules/Mappers/MatchmakingDTOMapper.js";
import { extractUserId } from "../utils/extractUserId.js";

// Counted per player (the /clanwar JWT gate runs first). The war panel reads
// state + log on every open and the clan screen refreshes its countdown.
const clanWarLimiter = rateLimit({
  windowMs: 60_000,
  max: Math.max(60, rateLimitConfig.clanMax ?? 60),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) =>
    req.auth?.id ? `user:${req.auth.id}` : ipKeyGenerator(req.ip ?? ""),
});

export function registerClanWarRoutes(app: Express): void {
  app.use("/clanwar", clanWarLimiter);

  // ────────────── CURRENT RACE STATE ──────────────
  app.get("/clanwar/state", async (req: Request, res: Response) => {
    try {
      const userId = extractUserId(req, getAuthService());
      const state = await getClanWarService().getStateForUser(userId);
      res.json(state);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CLAN_WAR_STATE_ERROR" });
    }
  });

  // ────────────── START WAR BATTLE ──────────────
  // Queues the player with the war mode id. The response has the same shape
  // as POST /matchmaking/enqueue, so the client reuses the normal
  // status poll + join flow.
  app.post("/clanwar/battle/start", async (req: Request, res: Response) => {
    try {
      const userId = extractUserId(req, getAuthService());
      const mm = getMatchmakingService();

      const preferredRegion =
        typeof req.body?.preferredRegion === "string"
          ? req.body.preferredRegion
          : undefined;

      const { ticket, match } = await getClanWarService().startWarBattle(
        userId,
        preferredRegion,
      );
      const fullMatch = match
        ? await mm.getMatchForUserByMatchId(userId, match.matchId)
        : null;

      res.json({
        ticket: ticket ? toTicketDTO(ticket) : null,
        match: fullMatch ? toMatchDTO(fullMatch, userId) : null,
      });
    } catch (err: any) {
      res
        .status(400)
        .json({ error: err.message || "CLAN_WAR_BATTLE_START_ERROR" });
    }
  });

  // ────────────── WAR LOG (past races of my clan) ──────────────
  app.get("/clanwar/log", async (req: Request, res: Response) => {
    try {
      const userId = extractUserId(req, getAuthService());
      const limit = Number(req.query.limit ?? 10);
      const result = await getClanWarService().getWarLog(userId, limit);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CLAN_WAR_LOG_ERROR" });
    }
  });

  // ────────────── WAR TROPHY LEADERBOARD ──────────────
  app.get("/clanwar/leaderboard", async (req: Request, res: Response) => {
    try {
      extractUserId(req, getAuthService());
      const page = Number(req.query.page ?? 0);
      const limit = Number(req.query.limit ?? 20);
      const result = await getClanWarService().getLeaderboard(page, limit);
      res.json(result);
    } catch (err: any) {
      res
        .status(400)
        .json({ error: err.message || "CLAN_WAR_LEADERBOARD_ERROR" });
    }
  });
}
