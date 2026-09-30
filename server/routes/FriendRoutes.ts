import { Express, NextFunction, Request, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";

import {
  getFriendService,
  getFriendlyBattleService,
} from "../modules/Factories/FriendFactory.js";
import { getMatchmakingService } from "../modules/Factories/MatchmakingFactory.js";
import { toMatchDTO } from "../modules/Mappers/MatchmakingDTOMapper.js";
import { FriendErrors } from "../modules/Friends/FriendErrors.js";
import { getAuthenticatedUserId } from "../middleware/requireAuthJwt.js";

// Budgets are PER ACCOUNT (both prefixes sit behind requireAuthJwt, so
// req.auth is set). Keyed by IP, two players testing on one PC/LAN would share
// one bucket and a friend accept would land on 429. Reads (lists, search,
// refreshes after every push) get their own bigger budget so they can never
// starve the actions.
const keyByUser = (req: Request): string =>
  req.auth?.id != null ? `user:${req.auth.id}` : ipKeyGenerator(req.ip ?? "");

const readLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUser,
  message: { error: FriendErrors.RateLimited },
});

const writeLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyByUser,
  message: { error: FriendErrors.RateLimited },
});

const socialLimiter = (req: Request, res: Response, next: NextFunction): void => {
  (req.method === "GET" ? readLimiter : writeLimiter)(req, res, next);
};

const id = z.coerce.number().int().positive();
const targetBody = z.object({ targetUserId: id });
const requestBody = z.object({ requestId: id });
const challengeBody = z.object({ challengeId: id });
const searchQuery = z.object({
  q: z.string().max(64).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** Known business codes go to the client as is; anything else is logged and generic. */
function sendError(res: Response, err: unknown, fallback: string): void {
  const message = (err as Error)?.message ?? "";
  if (/^[A-Z][A-Z0-9_]{2,63}$/.test(message)) {
    res.status(400).json({ error: message });
    return;
  }
  console.error(`[FriendRoutes] ${fallback}:`, err);
  res.status(500).json({ error: fallback });
}

type Handler = (req: Request, res: Response, userId: number) => Promise<void>;

/**
 * Wraps a handler: authenticated user id, zod failures mapped to the route's
 * "not found" code (a malformed id can only point at nothing), errors mapped.
 */
function route(invalidCode: string, fallback: string, handler: Handler) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = getAuthenticatedUserId(req);
      await handler(req, res, userId);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: invalidCode });
        return;
      }
      sendError(res, err, fallback);
    }
  };
}

export function registerFriendRoutes(app: Express): void {
  app.use("/friends", socialLimiter);
  app.use("/friendly", socialLimiter);

  // ════════════════════════════════════════════
  //  FRIENDS
  // ════════════════════════════════════════════

  app.get(
    "/friends/list",
    route(FriendErrors.PlayerNotFound, "FRIEND_LIST_ERROR", async (_req, res, userId) => {
      res.json(await getFriendService().getFriends(userId));
    }),
  );

  app.get(
    "/friends/requests",
    route(FriendErrors.RequestNotFound, "FRIEND_REQUESTS_ERROR", async (_req, res, userId) => {
      res.json(await getFriendService().getRequests(userId));
    }),
  );

  app.get(
    "/friends/blocked",
    route(FriendErrors.PlayerNotFound, "BLOCKED_LIST_ERROR", async (_req, res, userId) => {
      res.json(await getFriendService().getBlocked(userId));
    }),
  );

  app.get(
    "/friends/search",
    route(FriendErrors.QueryTooShort, "FRIEND_SEARCH_ERROR", async (req, res, userId) => {
      const { q, limit } = searchQuery.parse(req.query ?? {});
      res.json(await getFriendService().searchPlayers(userId, q, limit));
    }),
  );

  app.post(
    "/friends/request",
    route(FriendErrors.PlayerNotFound, "FRIEND_REQUEST_ERROR", async (req, res, userId) => {
      const { targetUserId } = targetBody.parse(req.body ?? {});
      res.json(await getFriendService().sendRequest(userId, targetUserId));
    }),
  );

  app.post(
    "/friends/request/accept",
    route(FriendErrors.RequestNotFound, "FRIEND_ACCEPT_ERROR", async (req, res, userId) => {
      const { requestId } = requestBody.parse(req.body ?? {});
      await getFriendService().acceptRequest(userId, requestId);
      res.json({ success: true });
    }),
  );

  app.post(
    "/friends/request/reject",
    route(FriendErrors.RequestNotFound, "FRIEND_REJECT_ERROR", async (req, res, userId) => {
      const { requestId } = requestBody.parse(req.body ?? {});
      await getFriendService().rejectRequest(userId, requestId);
      res.json({ success: true });
    }),
  );

  app.post(
    "/friends/request/cancel",
    route(FriendErrors.RequestNotFound, "FRIEND_CANCEL_ERROR", async (req, res, userId) => {
      const { requestId } = requestBody.parse(req.body ?? {});
      await getFriendService().cancelRequest(userId, requestId);
      res.json({ success: true });
    }),
  );

  app.post(
    "/friends/remove",
    route(FriendErrors.NotFriends, "FRIEND_REMOVE_ERROR", async (req, res, userId) => {
      const { targetUserId } = targetBody.parse(req.body ?? {});
      await getFriendService().removeFriend(userId, targetUserId);
      res.json({ success: true });
    }),
  );

  app.post(
    "/friends/block",
    route(FriendErrors.PlayerNotFound, "BLOCK_ERROR", async (req, res, userId) => {
      const { targetUserId } = targetBody.parse(req.body ?? {});
      await getFriendService().blockUser(userId, targetUserId);
      await getFriendlyBattleService()
        .dropChallengesBetween(userId, targetUserId)
        .catch(() => undefined);
      res.json({ success: true });
    }),
  );

  app.post(
    "/friends/unblock",
    route(FriendErrors.PlayerNotFound, "UNBLOCK_ERROR", async (req, res, userId) => {
      const { targetUserId } = targetBody.parse(req.body ?? {});
      await getFriendService().unblockUser(userId, targetUserId);
      res.json({ success: true });
    }),
  );

  // ════════════════════════════════════════════
  //  FRIENDLY BATTLES (no progression)
  // ════════════════════════════════════════════

  app.post(
    "/friendly/challenge",
    route(FriendErrors.PlayerNotFound, "CHALLENGE_ERROR", async (req, res, userId) => {
      const { targetUserId } = targetBody.parse(req.body ?? {});
      const challenge = await getFriendlyBattleService().createChallenge(userId, targetUserId);
      res.json({ challenge });
    }),
  );

  app.get(
    "/friendly/challenges",
    route(FriendErrors.ChallengeNotFound, "CHALLENGE_LIST_ERROR", async (_req, res, userId) => {
      res.json(await getFriendlyBattleService().getChallenges(userId));
    }),
  );

  app.post(
    "/friendly/accept",
    route(FriendErrors.ChallengeNotFound, "CHALLENGE_ACCEPT_ERROR", async (req, res, userId) => {
      const { challengeId } = challengeBody.parse(req.body ?? {});
      const { challenge, matchId } = await getFriendlyBattleService().acceptChallenge(userId, challengeId);
      const match = await getMatchmakingService().getMatchForUserByMatchId(userId, matchId);
      res.json({ challenge, match: match ? toMatchDTO(match, userId) : null });
    }),
  );

  // Challenger side: the match of an accepted challenge (after the push or a poll).
  app.get(
    "/friendly/match",
    route(FriendErrors.ChallengeNotFound, "CHALLENGE_MATCH_ERROR", async (req, res, userId) => {
      const { challengeId } = challengeBody.parse(req.query ?? {});
      const matchId = await getFriendlyBattleService().getAcceptedMatchId(userId, challengeId);
      const match = await getMatchmakingService().getMatchForUserByMatchId(userId, matchId);
      if (!match) throw new Error(FriendErrors.ChallengeNotFound);
      res.json({ match: toMatchDTO(match, userId) });
    }),
  );

  app.post(
    "/friendly/decline",
    route(FriendErrors.ChallengeNotFound, "CHALLENGE_DECLINE_ERROR", async (req, res, userId) => {
      const { challengeId } = challengeBody.parse(req.body ?? {});
      await getFriendlyBattleService().declineChallenge(userId, challengeId);
      res.json({ success: true });
    }),
  );

  app.post(
    "/friendly/cancel",
    route(FriendErrors.ChallengeNotFound, "CHALLENGE_CANCEL_ERROR", async (req, res, userId) => {
      const { challengeId } = challengeBody.parse(req.body ?? {});
      await getFriendlyBattleService().cancelChallenge(userId, challengeId);
      res.json({ success: true });
    }),
  );
}
