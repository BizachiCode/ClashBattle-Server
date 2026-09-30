import { Express, Request } from "express";
import rateLimit from "express-rate-limit";
import { rateLimitConfig } from "../config.js";
import { requireAuthJwt } from "../middleware/requireAuthJwt.js";
import { validateAdminKey } from "../utils/validateAdminKey.js";
import { registerAuthRoutes } from "./AuthRoutes.js";
import { registerAdminRoutes } from "./AdminRoutes.js";
import { registerPlayerRoutes } from "./PlayerRoutes.js";
import { registerPlayerReplayRoutes } from "./PlayerReplayRoutes.js";
import { registerMatchmakingRoutes } from "./MatchmakingRoutes.js";
import { registerUnitRoutes } from "./UnitRoutes.js";
import { registerDeckRoutes } from "./DeckRoutes.js";
import { registerLootboxRoutes } from "./LootboxRoutes.js";
import { registerShopRoutes } from "./ShopRoutes.js";
import { registerDebugRoutes } from "./DebugRoutes.js";
import { registerIAPRoutes } from "./IAPRoutes.js";
import { registerClanRoutes } from "./ClanRoutes.js";
import { registerTelemetryRoutes } from "./TelemetryRoutes.js";
import { registerLeaderboardRoutes } from "./LeaderboardRoutes.js";
import { registerProgressionRoutes } from "./ProgressionRoutes.js";
import { registerEmojiLoadoutRoutes } from "./EmojiLoadoutRoutes.js";
import { registerMatchHistoryRoutes } from "./MatchHistoryRoutes.js";
import { registerClanWarRoutes } from "./ClanWarRoutes.js";
import { registerFriendRoutes } from "./FriendRoutes.js";

function extractAdminKeyForRateLimit(req: Request): string | undefined {
  const headerKey = req.header("x-admin-key")?.trim();
  if (headerKey) return headerKey;

  const auth = req.header("authorization")?.trim() ?? "";
  if (auth.startsWith("Bearer ")) {
    const bearer = auth.substring("Bearer ".length).trim();
    if (bearer) return bearer;
  }

  const bodyKey =
    typeof req.body?.adminKey === "string" ? req.body.adminKey.trim() : "";
  return bodyKey.length > 0 ? bodyKey : undefined;
}

const globalLimiter = rateLimit({
  windowMs: rateLimitConfig.globalWindowMs,
  max: rateLimitConfig.globalMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) =>
    req.path.startsWith("/admin") &&
    validateAdminKey(extractAdminKeyForRateLimit(req)),
});

export function registerRoutes(app: Express): void {
  // Global rate limit: 100 req/min per IP
  app.use(globalLimiter);

  // ---------------------------------------------------------------------
  // Path-mounted JWT gates.
  //
  // Every HTTP endpoint that mutates per-user state goes through
  // requireAuthJwt before reaching its handler. This way a leaked JWT can
  // only be used by going through the lobby like a normal client - there
  // is no HTTP-only side door.
  //
  // Auth/admin/debug/leaderboard are intentionally NOT gated here:
  //   - /auth: login/register/guest produce the token, they cannot require it.
  //   - /admin: protected by validateAdminKey (different credential model).
  //   - /debug: gated by DEBUG_ROUTES_TOKEN.
  //   - /leaderboard: read-only public data.
  //   - /shop/config, /lootboxes/config: read-only catalog data.
  // ---------------------------------------------------------------------
  app.use("/player", requireAuthJwt);
  app.use("/matchmaking", requireAuthJwt);
  app.use("/clan", requireAuthJwt);
  app.use("/clanwar", requireAuthJwt);
  app.use("/progression", requireAuthJwt);
  app.use("/friends", requireAuthJwt);
  app.use("/friendly", requireAuthJwt);

  registerAuthRoutes(app);
  registerAdminRoutes(app);
  registerPlayerRoutes(app);
  registerPlayerReplayRoutes(app);
  registerUnitRoutes(app);
  registerDeckRoutes(app);
  registerMatchmakingRoutes(app);
  registerLootboxRoutes(app);
  registerShopRoutes(app);
  registerIAPRoutes(app);
  registerClanRoutes(app);
  registerClanWarRoutes(app);
  registerFriendRoutes(app);
  registerLeaderboardRoutes(app);
  registerProgressionRoutes(app);
  registerEmojiLoadoutRoutes(app);
  registerMatchHistoryRoutes(app);
  registerTelemetryRoutes(app);
  registerDebugRoutes(app);
}
