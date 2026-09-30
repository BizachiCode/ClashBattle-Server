import { Express, Request, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

import { rateLimitConfig } from "../config.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getClanService } from "../modules/Factories/ClanFactory.js";
import { extractUserId } from "../utils/extractUserId.js";

// Counted per player (the /clan JWT gate runs first), so players behind one
// NAT/carrier IP don't share a budget. The clan screen fires several reads per
// open (my clan, chat history, donations, requests), hence the floor of 60.
const clanLimiter = rateLimit({
  windowMs: 60_000,
  max: Math.max(60, rateLimitConfig.clanMax ?? 60),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) =>
    req.auth?.id ? `user:${req.auth.id}` : ipKeyGenerator(req.ip ?? ""),
});

export function registerClanRoutes(app: Express): void {
  // Apply rate limit to all clan routes
  app.use("/clan", clanLimiter);

  // ────────────── CREATE ──────────────
  app.post("/clan/create", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const {
        name,
        tag,
        description,
        badgeId,
        clanType,
        requiredTrophies,
        region,
      } = req.body || {};

      const result = await clan.createClan(
        userId,
        String(name ?? ""),
        String(tag ?? ""),
        String(description ?? ""),
        String(badgeId ?? ""),
        String(clanType ?? "open"),
        Number(requiredTrophies ?? 0),
        String(region ?? "")
      );

      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CREATE_CLAN_ERROR" });
    }
  });

  // ────────────── SEARCH ──────────────
  app.get("/clan/search", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      extractUserId(req, auth); // Auth required
      const clan = getClanService();

      const q = String(req.query.q ?? "");
      const minTrophies = req.query.minTrophies
        ? Number(req.query.minTrophies)
        : undefined;
      const region = req.query.region
        ? String(req.query.region)
        : undefined;
      const page = Number(req.query.page ?? 0);
      const limit = Number(req.query.limit ?? 20);

      const result = await clan.searchClans(q, minTrophies, region, page, limit);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "SEARCH_CLAN_ERROR" });
    }
  });

  // ────────────── INFO BY TAG ──────────────
  app.get("/clan/info/:tag", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      extractUserId(req, auth);
      const clan = getClanService();

      const result = await clan.getClanByTag(String(req.params.tag ?? ""));
      if (!result) {
        return res.status(404).json({ error: "CLAN_NOT_FOUND" });
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CLAN_INFO_ERROR" });
    }
  });

  // ────────────── MY CLAN ──────────────
  app.get("/clan/my", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const result = await clan.getMyClan(userId);
      res.json(result ?? { info: null, members: [] });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "MY_CLAN_ERROR" });
    }
  });

  // ────────────── JOIN ──────────────
  app.post("/clan/join", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { clanId } = req.body || {};
      const result = await clan.joinClan(userId, Number(clanId));
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "JOIN_CLAN_ERROR" });
    }
  });

  // ────────────── LEAVE ──────────────
  app.post("/clan/leave", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      await clan.leaveClan(userId);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "LEAVE_CLAN_ERROR" });
    }
  });

  // ────────────── KICK ──────────────
  app.post("/clan/kick", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { targetUserId } = req.body || {};
      await clan.kickMember(userId, Number(targetUserId));
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "KICK_ERROR" });
    }
  });

  // ────────────── PROMOTE ──────────────
  app.post("/clan/promote", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { targetUserId } = req.body || {};
      const result = await clan.promoteMember(userId, Number(targetUserId));
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "PROMOTE_ERROR" });
    }
  });

  // ────────────── DEMOTE ──────────────
  app.post("/clan/demote", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { targetUserId } = req.body || {};
      const result = await clan.demoteMember(userId, Number(targetUserId));
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "DEMOTE_ERROR" });
    }
  });

  // ────────────── TRANSFER LEADERSHIP ──────────────
  app.post("/clan/transfer-leadership", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { targetUserId } = req.body || {};
      await clan.transferLeadership(userId, Number(targetUserId));
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "TRANSFER_ERROR" });
    }
  });

  // ────────────── UPDATE SETTINGS ──────────────
  app.post("/clan/update-settings", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { description, badgeId, clanType, requiredTrophies } =
        req.body || {};

      const result = await clan.updateClanSettings(userId, {
        description:
          description !== undefined ? String(description) : undefined,
        badgeId: badgeId !== undefined ? String(badgeId) : undefined,
        clanType: clanType !== undefined ? String(clanType) : undefined,
        requiredTrophies:
          requiredTrophies !== undefined
            ? Number(requiredTrophies)
            : undefined,
      });

      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "UPDATE_SETTINGS_ERROR" });
    }
  });

  // ────────────── JOIN REQUESTS ──────────────
  app.post("/clan/join-request/accept", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { requestId } = req.body || {};
      await clan.acceptJoinRequest(userId, Number(requestId));
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "ACCEPT_REQUEST_ERROR" });
    }
  });

  app.post("/clan/join-request/reject", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { requestId } = req.body || {};
      await clan.rejectJoinRequest(userId, Number(requestId));
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "REJECT_REQUEST_ERROR" });
    }
  });

  app.get("/clan/join-requests", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const result = await clan.getPendingJoinRequests(userId);
      res.json({ requests: result });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "JOIN_REQUESTS_ERROR" });
    }
  });

  // ────────────── CHAT ──────────────
  app.get("/clan/chat/history", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const clanId = await clan.getMyClanId(userId);
      if (!clanId)
        return res.status(400).json({ error: "NOT_IN_CLAN" });

      const before = req.query.before ? Number(req.query.before) : undefined;
      const limit = Number(req.query.limit ?? 50);

      const messages = await clan.getChatHistory(clanId, before, limit);
      res.json({ messages });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CHAT_HISTORY_ERROR" });
    }
  });

  // ────────────── DONATIONS ──────────────
  app.post("/clan/donation/request", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { unitId } = req.body || {};
      const result = await clan.requestDonation(userId, String(unitId ?? ""));
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "DONATION_REQUEST_ERROR" });
    }
  });

  app.post("/clan/donation/donate", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const { requestId, amount } = req.body || {};
      const result = await clan.donate(userId, Number(requestId), Number(amount ?? 1));
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "DONATE_ERROR" });
    }
  });

  app.get("/clan/donations/pending", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const clanId = await clan.getMyClanId(userId);
      if (!clanId)
        return res.status(400).json({ error: "NOT_IN_CLAN" });

      const result = await clan.getPendingDonations(clanId);
      res.json({ donations: result });
    } catch (err: any) {
      res
        .status(400)
        .json({ error: err.message || "PENDING_DONATIONS_ERROR" });
    }
  });

  // ────────────── LEADERBOARD ──────────────
  app.get("/clan/leaderboard", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const userId = extractUserId(req, auth);
      const clan = getClanService();

      const page = Number(req.query.page ?? 0);
      const limit = Number(req.query.limit ?? 20);

      const result = await clan.getLeaderboard(page, limit, userId);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "LEADERBOARD_ERROR" });
    }
  });
}
