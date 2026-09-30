import { Express } from "express";
import path from "path";
import fs from "fs";
import { env, featureFlags, isProduction } from "../config.js";

export function registerDebugRoutes(app: Express) {
  if (!featureFlags.enableDebugRoutes) {
    return;
  }

  const debugToken = env.DEBUG_ROUTES_TOKEN.trim();
  if (isProduction && debugToken.length === 0) {
    console.error("[DebugRoutes] DEBUG_ROUTES_TOKEN is required in production. Debug routes BLOCKED.");
    return;
  }
  if (isProduction && debugToken.length < 16) {
    console.error("[DebugRoutes] DEBUG_ROUTES_TOKEN must be at least 16 characters in production. Debug routes BLOCKED.");
    return;
  }

  const filePath = path.resolve(__dirname, "../../Data/generated/grid_maps_view.html");

  app.get("/debug/grid", (req, res) => {
    if (debugToken.length > 0) {
      const provided = String(
        req.header("x-debug-token") ??
          (featureFlags.debugAllowQueryToken ? req.query.token : "") ??
          "",
      ).trim();

      if (provided !== debugToken) {
        return res.status(403).send("Forbidden");
      }
    }

    if (!fs.existsSync(filePath)) {
      return res
        .status(404)
        .send("The grid visualizer has not yet been generated. Run `npm run debug:grid` inside Clash-Battle-Server first.");
    }

    return res.sendFile(filePath);
  });
}
