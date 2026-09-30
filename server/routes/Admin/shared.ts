// src/routes/Admin/shared.ts
//
// Shared helpers used by every Admin subdomain router (dashboard, bundle,
// stress, insights). Kept in one place so they cannot drift across files
// and so the per-subdomain modules read like simple route tables.

import { Request } from "express";
import { featureFlags, rateLimitConfig } from "../../config.js";
import { createDistributedRateLimit } from "../../modules/Infra/RateLimitFactory.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";

/**
 * @summary Per-IP rate limit for the entire `/admin/*` surface.
 *
 * Requests carrying a valid admin key bypass the limit so legitimate
 * operators (or the dashboard polling) are never throttled. The limit
 * still protects against unauthenticated brute-force probes.
 */
export const adminLimiter = createDistributedRateLimit("admin", {
  windowMs: rateLimitConfig.globalWindowMs,
  max: rateLimitConfig.adminMax,
  skip: (req: Request) => validateAdminKey(extractAdminKey(req)),
});

/**
 * @summary Extracts the admin key from the most secure source available:
 * `x-admin-key` header > `Authorization: Bearer` > optional request body.
 *
 * The body channel is only honored when `ALLOW_ADMIN_KEY_IN_BODY=1` because
 * it can leak the key to upstream proxies / access logs. config.ts already
 * disables it in production by default.
 */
export function extractAdminKey(req: Request): string | undefined {
  const headerKey = req.header("x-admin-key")?.trim();
  if (headerKey) return headerKey;

  const auth = req.header("authorization")?.trim() ?? "";
  if (auth.startsWith("Bearer ")) {
    const bearer = auth.substring("Bearer ".length).trim();
    if (bearer) return bearer;
  }

  if (!featureFlags.allowAdminKeyInBody) return undefined;
  const bodyKey =
    typeof req.body?.adminKey === "string" ? req.body.adminKey.trim() : "";
  return bodyKey.length > 0 ? bodyKey : undefined;
}

/**
 * @summary Normalizes a query-string value that may be a comma-separated
 * string or a repeated key (`?foo=a&foo=b`) into a clean string array.
 * Returns `undefined` when the input is neither - callers fall back to
 * their own defaults instead of getting an empty array.
 */
export function readQueryStringArray(raw: unknown): string[] | undefined {
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }

  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const value = item.trim();
      if (!value) continue;
      out.push(value);
    }
    return out;
  }

  return undefined;
}
