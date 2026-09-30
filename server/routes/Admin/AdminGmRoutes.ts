// src/routes/Admin/AdminGmRoutes.ts
//
// Game Master endpoints - search players, grant items, set trophies,
// ban/unban, rename. Every endpoint is gated by the admin key and rate-
// limited by the shared admin limiter. All writes flow through
// {@link GmService} so the clamping rules and audit logging stay in one
// place.
//
// Routes registered here:
//   GET  /admin/gm              - static HTML panel (operator UI)
//   GET  /admin/gm/search       - find players by email / nickname / id
//   GET  /admin/gm/player/:id   - full player detail
//   POST /admin/gm/grant-currency
//   POST /admin/gm/grant-unit
//   POST /admin/gm/set-unit-level
//   POST /admin/gm/set-trophies
//   POST /admin/gm/set-nickname
//   POST /admin/gm/ban
//   POST /admin/gm/unban
//   POST /admin/gm/kick

import { Express, Request, Response } from "express";
import { getGmService } from "../../modules/Factories/GmFactory.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";
import { adminLimiter, extractAdminKey } from "./shared.js";
import { adminGmCsp, renderAdminGmHtml } from "./AdminGmHtml.js";

function requireAdmin(req: Request, res: Response): boolean {
  const key = extractAdminKey(req);
  if (!validateAdminKey(key)) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

function asPositiveInt(raw: unknown): number | null {
  const n = typeof raw === "string" ? Number(raw) : (raw as number);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

function asInteger(raw: unknown): number | null {
  const n = typeof raw === "string" ? Number(raw) : (raw as number);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  return n;
}

function logAudit(req: Request, action: string, payload: object): void {
  const adminIp = req.ip || req.socket.remoteAddress || "unknown";
  console.log(
    `[GM] AUDIT ${action} | ip=${adminIp} | ${JSON.stringify(payload)} | at=${new Date().toISOString()}`,
  );
}

export function registerAdminGmRoutes(app: Express): void {
  // ---------------------------------------------------------------------
  // HTML panel
  // ---------------------------------------------------------------------

  app.get("/admin/gm", adminLimiter, async (_req: Request, res: Response) => {
    return res
      .status(200)
      .setHeader("Content-Type", "text/html; charset=utf-8")
      .setHeader("Cache-Control", "no-store")
      .setHeader("Content-Security-Policy", adminGmCsp)
      .send(renderAdminGmHtml());
  });

  // ---------------------------------------------------------------------
  // Search & detail
  // ---------------------------------------------------------------------

  app.get("/admin/gm/search", adminLimiter, async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    try {
      const query = typeof req.query.q === "string" ? req.query.q : "";
      const hits = await getGmService().searchPlayers(query);
      return res.json({ hits });
    } catch (error: any) {
      console.error("[GM] /search error:", error);
      return res.status(500).json({ error: error.message || "Internal error" });
    }
  });

  app.get("/admin/gm/player/:id", adminLimiter, async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    const id = asPositiveInt(req.params.id);
    if (id === null) return res.status(400).json({ error: "INVALID_USER_ID" });

    try {
      const detail = await getGmService().getPlayerDetail(id);
      if (!detail) return res.status(404).json({ error: "USER_NOT_FOUND" });
      return res.json({ player: detail });
    } catch (error: any) {
      console.error("[GM] /player error:", error);
      return res.status(500).json({ error: error.message || "Internal error" });
    }
  });

  // ---------------------------------------------------------------------
  // Grants
  // ---------------------------------------------------------------------

  app.post(
    "/admin/gm/grant-currency",
    adminLimiter,
    async (req: Request, res: Response) => {
      if (!requireAdmin(req, res)) return;

      const userId = asPositiveInt(req.body?.userId);
      const delta = asInteger(req.body?.delta);
      const currencyId = (req.body?.currencyId ?? "").toString().trim();
      if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });
      if (delta === null || delta === 0) return res.status(400).json({ error: "INVALID_DELTA" });
      if (!currencyId) return res.status(400).json({ error: "INVALID_CURRENCY" });

      try {
        const result = await getGmService().grantCurrency(userId, currencyId, delta);
        logAudit(req, "grantCurrency", result);
        return res.json(result);
      } catch (error: any) {
        return res.status(400).json({ error: error.message || "Failed" });
      }
    },
  );

  app.post(
    "/admin/gm/grant-unit",
    adminLimiter,
    async (req: Request, res: Response) => {
      if (!requireAdmin(req, res)) return;

      const userId = asPositiveInt(req.body?.userId);
      const delta = asInteger(req.body?.delta);
      const unitId = (req.body?.unitId ?? "").toString().trim();
      if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });
      if (delta === null || delta === 0) return res.status(400).json({ error: "INVALID_DELTA" });
      if (!unitId) return res.status(400).json({ error: "INVALID_UNIT" });

      try {
        const result = await getGmService().grantUnitCopies(userId, unitId, delta);
        logAudit(req, "grantUnit", result);
        return res.json(result);
      } catch (error: any) {
        return res.status(400).json({ error: error.message || "Failed" });
      }
    },
  );

  app.post(
    "/admin/gm/set-unit-level",
    adminLimiter,
    async (req: Request, res: Response) => {
      if (!requireAdmin(req, res)) return;

      const userId = asPositiveInt(req.body?.userId);
      const level = asPositiveInt(req.body?.level);
      const unitId = (req.body?.unitId ?? "").toString().trim();
      if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });
      if (level === null) return res.status(400).json({ error: "INVALID_LEVEL" });
      if (!unitId) return res.status(400).json({ error: "INVALID_UNIT" });

      try {
        const result = await getGmService().setUnitLevel(userId, unitId, level);
        logAudit(req, "setUnitLevel", result);
        return res.json(result);
      } catch (error: any) {
        return res.status(400).json({ error: error.message || "Failed" });
      }
    },
  );

  // ---------------------------------------------------------------------
  // Progress
  // ---------------------------------------------------------------------

  app.post(
    "/admin/gm/set-trophies",
    adminLimiter,
    async (req: Request, res: Response) => {
      if (!requireAdmin(req, res)) return;

      const userId = asPositiveInt(req.body?.userId);
      const trophies = asInteger(req.body?.trophies);
      if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });
      if (trophies === null || trophies < 0)
        return res.status(400).json({ error: "INVALID_TROPHIES" });

      try {
        const result = await getGmService().setTrophies(userId, trophies);
        logAudit(req, "setTrophies", result);
        return res.json(result);
      } catch (error: any) {
        return res.status(400).json({ error: error.message || "Failed" });
      }
    },
  );

  app.post(
    "/admin/gm/set-nickname",
    adminLimiter,
    async (req: Request, res: Response) => {
      if (!requireAdmin(req, res)) return;

      const userId = asPositiveInt(req.body?.userId);
      const nickname = (req.body?.nickname ?? "").toString().trim();
      if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });
      if (!nickname) return res.status(400).json({ error: "INVALID_NICKNAME" });

      try {
        await getGmService().setNickname(userId, nickname);
        logAudit(req, "setNickname", { userId, nickname });
        return res.json({ ok: true });
      } catch (error: any) {
        return res.status(400).json({ error: error.message || "Failed" });
      }
    },
  );

  // ---------------------------------------------------------------------
  // Moderation
  // ---------------------------------------------------------------------

  app.post("/admin/gm/ban", adminLimiter, async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    const userId = asPositiveInt(req.body?.userId);
    const reason = (req.body?.reason ?? "").toString().trim();
    const untilIso =
      typeof req.body?.untilIso === "string" && req.body.untilIso.length > 0
        ? req.body.untilIso
        : null;
    if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });

    try {
      const result = await getGmService().banUser(userId, reason, untilIso);
      logAudit(req, "ban", result);
      return res.json(result);
    } catch (error: any) {
      return res.status(400).json({ error: error.message || "Failed" });
    }
  });

  app.post("/admin/gm/unban", adminLimiter, async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    const userId = asPositiveInt(req.body?.userId);
    if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });

    try {
      const result = await getGmService().unbanUser(userId);
      logAudit(req, "unban", result);
      return res.json(result);
    } catch (error: any) {
      return res.status(400).json({ error: error.message || "Failed" });
    }
  });

  app.post("/admin/gm/kick", adminLimiter, async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    const userId = asPositiveInt(req.body?.userId);
    const reason = (req.body?.reason ?? "").toString().trim() || "Kicked by GM";
    if (userId === null) return res.status(400).json({ error: "INVALID_USER_ID" });

    try {
      const result = await getGmService().kickUser(userId, reason);
      logAudit(req, "kick", result);
      return res.json(result);
    } catch (error: any) {
      return res.status(400).json({ error: error.message || "Failed" });
    }
  });
}
