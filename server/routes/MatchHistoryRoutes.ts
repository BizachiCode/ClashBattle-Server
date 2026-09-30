import { Express, Request, Response } from "express";
import { getAuthenticatedUserId } from "../middleware/requireAuthJwt.js";
import { getMatchHistoryService } from "../modules/Factories/MatchHistoryFactory.js";

/**
 * @summary Match history endpoints for the profile screen.
 *
 * Distinct from `/player/replays`: this returns *every* finished match
 * the player participated in (with replay availability as a boolean
 * column) so the UI can still render battles whose replay capture
 * failed or was disabled.
 *
 * JWT-gated via `/player/*` mount in routes/index.ts.
 */
export function registerMatchHistoryRoutes(app: Express): void {
  app.get("/player/match-history", async (req: Request, res: Response) => {
    try {
      const userId = getAuthenticatedUserId(req);

      const limit = Number(req.query.limit ?? 10);
      const offset = Number(req.query.offset ?? 0);

      const service = getMatchHistoryService();
      const result = await service.getHistory(userId, limit, offset);

      return res.json(result);
    } catch (err: any) {
      return res
        .status(400)
        .json({ error: err.message || "MATCH_HISTORY_ERROR" });
    }
  });
}
