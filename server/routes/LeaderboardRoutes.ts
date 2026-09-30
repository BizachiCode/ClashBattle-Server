import { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";

import { rateLimitConfig } from "../config.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getLeaderboardService } from "../modules/Factories/LeaderboardFactory.js";
import { getClanService } from "../modules/Factories/ClanFactory.js";
import { extractUserId } from "../utils/extractUserId.js";

const leaderboardLimiter = rateLimit({
  windowMs: 60_000,
  max: rateLimitConfig.globalMax ?? 100,
  standardHeaders: true,
  legacyHeaders: false,
});

export function registerLeaderboardRoutes(app: Express): void {
  app.use("/leaderboard", leaderboardLimiter);

  // ────────────── PLAYER LEADERBOARD ──────────────
  app.get("/leaderboard/players", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const svc = getLeaderboardService();

      const page = Number(req.query.page ?? 0);
      const limit = Number(req.query.limit ?? 20);

      const result = await svc.getPlayerLeaderboard(page, limit, userId);
      res.json(result);
    } catch (err: any) {
      res
        .status(400)
        .json({ error: err.message || "PLAYER_LEADERBOARD_ERROR" });
    }
  });

  // ────────────── CLAN LEADERBOARD (alias) ──────────────
  // The main clan leaderboard lives at /clan/leaderboard.
  // This alias keeps both leaderboard endpoints under /leaderboard/*.
  app.get("/leaderboard/clans", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const page = Number(req.query.page ?? 0);
      const limit = Number(req.query.limit ?? 20);

      const result = await clan.getLeaderboard(page, limit, userId);
      res.json(result);
    } catch (err: any) {
      res
        .status(400)
        .json({ error: err.message || "CLAN_LEADERBOARD_ERROR" });
    }
  });
}
