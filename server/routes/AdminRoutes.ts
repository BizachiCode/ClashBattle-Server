// src/routes/AdminRoutes.ts
//
// Thin orchestrator that wires the Admin route subdomains together. All
// actual handlers live under `server/routes/Admin/*` - split by concern so
// changes touch the smallest possible file:
//   - Admin/AdminDashboardRoutes  - dashboard HTML + auth check + summary
//   - Admin/AdminBundleRoutes     - config bundle upload
//   - Admin/AdminStressRoutes     - bot-vs-bot load-test control
//   - Admin/AdminInsightsRoutes   - read-only analytics endpoints
//   - Admin/AdminReplayRoutes     - operator-side replay tooling
//   - Admin/AdminGmRoutes         - GM panel (search players, grants, ban)
//
// Shared helpers (admin rate limiter, key extraction, query parsing) live
// in Admin/shared.ts and are imported by each subdomain.

import { Express } from "express";
import { registerAdminBundleRoutes } from "./Admin/AdminBundleRoutes.js";
import { registerAdminDashboardRoutes } from "./Admin/AdminDashboardRoutes.js";
import { registerAdminGmRoutes } from "./Admin/AdminGmRoutes.js";
import { registerAdminInsightsRoutes } from "./Admin/AdminInsightsRoutes.js";
import { registerAdminReplayRoutes } from "./Admin/AdminReplayRoutes.js";
import { registerAdminStressRoutes } from "./Admin/AdminStressRoutes.js";

export function registerAdminRoutes(app: Express): void {
  registerAdminDashboardRoutes(app);
  registerAdminBundleRoutes(app);
  registerAdminStressRoutes(app);
  registerAdminInsightsRoutes(app);
  registerAdminReplayRoutes(app);
  registerAdminGmRoutes(app);
}
