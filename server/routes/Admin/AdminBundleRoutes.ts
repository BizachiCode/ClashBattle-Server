// src/routes/Admin/AdminBundleRoutes.ts
//
// Config-bundle upload route. The dashboard's "Push config" feature posts a
// base64-encoded zip containing balance JSON, which the server applies via
// AdminService.importConfigBundle.

import { Express, Request, Response } from "express";
import { getAdminService } from "../../modules/Factories/AdminFactory.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";
import { adminLimiter, extractAdminKey } from "./shared.js";

export function registerAdminBundleRoutes(app: Express): void {
  app.post("/admin/export", adminLimiter, async (req: Request, res: Response) => {
    try {
      const { filename, bundleBase64 } = req.body || {};
      const adminKey = extractAdminKey(req);

      if (!validateAdminKey(adminKey)) {
        return res.status(401).json({ error: "Unauthorized" });
      }

      if (!bundleBase64 || typeof bundleBase64 !== "string") {
        const bodyKeys = req.body ? Object.keys(req.body) : [];
        const contentLength = req.headers["content-length"] ?? "unknown";
        console.error(
          `[AdminExport] Missing bundleBase64. bodyKeys=${JSON.stringify(bodyKeys)} content-length=${contentLength}`,
        );
        return res.status(400).json({ error: "Missing bundleBase64" });
      }

      const admin = getAdminService();
      await admin.importConfigBundle(filename, bundleBase64, req.ip);

      return res.json({ ok: true });
    } catch (error: any) {
      console.error("[AdminExport] Error:", error);
      return res
        .status(500)
        .json({ error: error.message || "Internal server error" });
    }
  });
}
