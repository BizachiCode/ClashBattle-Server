import { Express, Request, Response } from "express";
import { z } from "zod";
import { rateLimitConfig } from "../config.js";
import { createDistributedRateLimit } from "../modules/Infra/RateLimitFactory.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { BannedAccountError } from "../modules/Services/AuthService.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../modules/Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../modules/Telemetry/ServerTelemetry.js";
import { extractToken } from "../utils/extractToken.js";

/**
 * Serializes a ban error to the wire shape the Unity client expects.
 * The "{ error, banReason, bannedUntilIso }" envelope keeps backwards
 * compatibility with the older `{ error: "ACCOUNT_BANNED" }` shape - 
 * the extra fields are simply ignored by clients that don't read them.
 */
function sendBannedResponse(res: Response, err: BannedAccountError) {
  return res.status(403).json({
    error: "ACCOUNT_BANNED",
    banReason: err.banReason,
    bannedUntilIso: err.bannedUntilIso,
  });
}

// Only the shape is checked here. The password rules (AccountSettings, exported
// in game_config.json passwordPolicy) are applied by AuthService on register
// and link-email, which answer with PASSWORD_TOO_SHORT and friends. Login
// accepts any non-empty password so a later policy change never locks out
// existing accounts.
const authBodySchema = z.object({
  email: z.string().email(),
  password: z.string().max(1024),
});

function zodErrorToCode(err: z.ZodError): string {
  const paths = new Set(err.issues.map((i) => String(i.path[0] ?? "")));
  if (paths.has("email") && !paths.has("password")) return "INVALID_EMAIL";
  if (paths.has("password") && !paths.has("email")) return "INVALID_PASSWORD";
  return "VALIDATION_ERROR";
}

export function registerAuthRoutes(app: Express): void {
  const authLimiter = createDistributedRateLimit("auth", {
    windowMs: rateLimitConfig.globalWindowMs,
    max: rateLimitConfig.authMax,
  });

  app.post("/auth/register", authLimiter, async (req: Request, res: Response) => {
    try {
      const { email, password } = authBodySchema.parse(req.body ?? {});
      const auth = getAuthService();
      const result = await auth.registerWithEmail(email, password);

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.AuthRegisterSuccess,
          category: TelemetryEventCategory.Auth,
          severity: "info",
          userId: result.userId,
          payload: {
            isGuest: false,
          },
        },
        req,
      );

      res.json(result);
    } catch (err: any) {
      trackServerTelemetryEvent(
        {
          eventName: "auth_register_failed",
          category: TelemetryEventCategory.Auth,
          severity: "warn",
          payload: {
            reason: err instanceof z.ZodError ? "VALIDATION_ERROR" : err?.message ?? "UNKNOWN",
          },
        },
        req,
      );

      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: zodErrorToCode(err), details: err.issues });
      }
      if (err instanceof BannedAccountError) {
        return sendBannedResponse(res, err);
      }
      res.status(400).json({ error: err.message || "REGISTER_FAILED" });
    }
  });

  app.post("/auth/login", authLimiter, async (req: Request, res: Response) => {
    try {
      const { email, password } = authBodySchema.parse(req.body ?? {});
      const auth = getAuthService();
      const result = await auth.loginWithEmail(email, password);

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.AuthLoginSuccess,
          category: TelemetryEventCategory.Auth,
          severity: "info",
          userId: result.userId,
          payload: {
            isGuest: false,
          },
        },
        req,
      );

      res.json(result);
    } catch (err: any) {
      trackServerTelemetryEvent(
        {
          eventName: "auth_login_failed",
          category: TelemetryEventCategory.Auth,
          severity: "warn",
          payload: {
            reason: err instanceof z.ZodError ? "VALIDATION_ERROR" : err?.message ?? "UNKNOWN",
          },
        },
        req,
      );

      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: zodErrorToCode(err), details: err.issues });
      }
      if (err instanceof BannedAccountError) {
        return sendBannedResponse(res, err);
      }
      res.status(400).json({ error: err.message || "LOGIN_FAILED" });
    }
  });

  app.post("/auth/guest", authLimiter, async (_req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      const deviceId =
        typeof _req.body?.deviceId === "string"
          ? _req.body.deviceId.trim()
          : null;
      const result = await auth.loginAsGuest(deviceId);
      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.AuthGuestLoginSuccess,
          category: TelemetryEventCategory.Auth,
          severity: "info",
          userId: result.userId,
          payload: {
            isGuest: true,
          },
        },
        _req,
      );
      res.json(result);
    } catch (err: any) {
      trackServerTelemetryEvent(
        {
          eventName: "auth_guest_login_failed",
          category: TelemetryEventCategory.Auth,
          severity: "warn",
          payload: {
            reason: err?.message ?? "UNKNOWN",
          },
        },
        _req,
      );
      if (err instanceof BannedAccountError) {
        return sendBannedResponse(res, err);
      }
      res.status(400).json({ error: err.message || "GUEST_LOGIN_FAILED" });
    }
  });

  // Turns the current GUEST session into an email/password account (same user id,
  // progress kept). Authenticated with the guest's token; answers with a new AuthResult.
  app.post("/auth/link-email", authLimiter, async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();

      const token = extractToken(req);
      if (!token) return res.status(401).json({ error: "NO_TOKEN" });

      const payload = auth.verifyToken(token);
      if (!payload) return res.status(401).json({ error: "INVALID_TOKEN" });

      const { email, password } = authBodySchema.parse(req.body ?? {});
      const result = await auth.linkEmailToGuest(payload.id, email, password);

      trackServerTelemetryEvent(
        {
          eventName: "auth_link_email_success",
          category: TelemetryEventCategory.Auth,
          severity: "info",
          userId: result.userId,
        },
        req,
      );

      return res.json(result);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: zodErrorToCode(err), details: err.issues });
      }
      if (err instanceof BannedAccountError) {
        return sendBannedResponse(res, err);
      }
      return res.status(400).json({ error: err.message || "LINK_EMAIL_FAILED" });
    }
  });

  app.get("/auth/bootstrap", authLimiter, async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();

      const token = extractToken(req);
      if (!token) return res.status(401).json({ error: "NO_TOKEN" });

      const payload = auth.verifyToken(token);
      if (!payload) return res.status(401).json({ error: "INVALID_TOKEN" });

      const result = await auth.bootstrapByUserId(payload.id);
      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.AuthBootstrapSuccess,
          category: TelemetryEventCategory.Auth,
          severity: "info",
          userId: payload.id,
        },
        req,
      );
      return res.json(result);

    } catch (err: any) {
      console.error("[/auth/bootstrap] error", err);
      if (err instanceof BannedAccountError) {
        return sendBannedResponse(res, err);
      }
      return res.status(400).json({ error: err.message || "BOOTSTRAP_FAILED" });
    }
  });

  // Auto-login without a stored password: the client sends the long-lived
  // refresh token from its last auth result ({ refreshToken }) and receives a
  // new access + refresh pair with the full bootstrap payload. A still valid
  // Bearer access token is also accepted (extends the session).
  app.post("/auth/refresh", authLimiter, async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();

      let result;
      const refreshToken =
        typeof req.body?.refreshToken === "string" ? req.body.refreshToken.trim() : "";
      if (refreshToken.length > 0) {
        result = await auth.refreshSession(refreshToken);
      } else {
        const token = extractToken(req);
        if (!token) return res.status(401).json({ error: "NO_TOKEN" });

        const payload = auth.verifyToken(token);
        if (!payload) return res.status(401).json({ error: "INVALID_TOKEN" });

        result = await auth.bootstrapByUserId(payload.id);
      }

      trackServerTelemetryEvent(
        {
          eventName: TelemetryEventName.AuthBootstrapSuccess,
          category: TelemetryEventCategory.Auth,
          severity: "info",
          userId: result.userId,
          payload: {
            via: "refresh",
          },
        },
        req,
      );
      return res.json(result);

    } catch (err: any) {
      if (err instanceof BannedAccountError) {
        return sendBannedResponse(res, err);
      }
      return res.status(401).json({ error: err.message || "REFRESH_FAILED" });
    }
  });
}
