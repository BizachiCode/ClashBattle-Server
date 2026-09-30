// src/middleware/requireAuthJwt.ts

import type { NextFunction, Request, Response } from "express";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { extractToken } from "../utils/extractToken.js";

/**
 * @summary Express request augmentation: every route mounted behind
 * {@link requireAuthJwt} can rely on `req.auth` being a valid, verified
 * JWT payload (the middleware bails with 401 otherwise).
 */
declare module "express-serve-static-core" {
  interface Request {
    /**
     * Verified JWT payload set by {@link requireAuthJwt}. Always present on
     * routes behind that middleware.
     */
    auth?: { id: number; email: string };
  }
}

/**
 * @summary Express middleware that requires a valid JWT.
 *
 * Looks for the token in `Authorization: Bearer <jwt>` (or the legacy
 * `x-auth-token` header) and verifies it with {@link AuthService}. On
 * success, populates `req.auth` with the JWT payload and forwards. On
 * failure, returns `401` with a stable error code so the client can map it
 * to a translation id.
 *
 * Mount via `app.use("/player", requireAuthJwt, ...)` (or per-route) on
 * every HTTP gameplay endpoint that mutates per-user state. Colyseus rooms
 * authenticate WebSocket connections separately - this guards the HTTP
 * surface so a leaked token can't be used against the server without going
 * through the lobby first.
 */
export function requireAuthJwt(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: "NO_TOKEN" });
    return;
  }

  const payload = getAuthService().verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: "INVALID_TOKEN" });
    return;
  }

  req.auth = { id: payload.id, email: payload.email };
  next();
}

/**
 * @summary Helper for routes already mounted behind {@link requireAuthJwt}.
 * Returns the verified user id and throws an unmistakable error otherwise
 * - defensive against future refactors that might wire the middleware off.
 */
export function getAuthenticatedUserId(req: Request): number {
  if (!req.auth) {
    throw new Error("NO_TOKEN");
  }
  return req.auth.id;
}
