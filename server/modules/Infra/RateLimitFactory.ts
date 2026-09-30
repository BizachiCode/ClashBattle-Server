// src/modules/Infra/RateLimitFactory.ts

import rateLimit, {
  type Options as RateLimitOptions,
  type RateLimitRequestHandler,
} from "express-rate-limit";
import RedisStore from "rate-limit-redis";
import { getSharedRedisClient } from "./RedisClient.js";
import { makeLogger } from "../Logger/index.js";

const log = makeLogger("RateLimitFactory");

/**
 * @summary Builds an Express rate limiter that uses Redis as the shared
 * counter store when available, falling back to per-process memory.
 *
 * Why this matters in multi-room / multi-worker deployments:
 *  - With 8 cluster workers (see LOCAL_CLUSTER_WORKERS) and the default
 *    memory store, a single attacker effectively gets `8 × limit` requests
 *    per window because each worker counts independently. Redis store
 *    moves the counter to one shared place so the limit is real.
 *
 * Performance note: each `limit()` call adds one Redis roundtrip. We only
 * use it on EXTERNAL endpoints (auth, admin, matchmaking, telemetry).
 * Routes already behind `requireAuthJwt` keep the in-memory store to save
 * the roundtrip per request - the JWT check already costs CPU and is the
 * actual gate.
 *
 * @param prefix Stable string baked into Redis keys to namespace counters.
 * @param options Standard express-rate-limit options. `windowMs` and
 *   `max` are required.
 */
export function createDistributedRateLimit(
  prefix: string,
  options: Partial<RateLimitOptions> & Pick<RateLimitOptions, "windowMs" | "max">,
): RateLimitRequestHandler {
  const client = getSharedRedisClient();

  if (!client) {
    log.debug({ prefix }, "redis unavailable - using in-memory rate limit");
    return rateLimit({
      standardHeaders: true,
      legacyHeaders: false,
      ...options,
    });
  }

  return rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    ...options,
    store: new RedisStore({
      // Cast to keep types simple - ioredis is compatible with the legacy
      // node-redis signature `rate-limit-redis` expects.
      sendCommand: (...args: string[]) =>
        (client as unknown as { call: (cmd: string, ...a: string[]) => Promise<unknown> }).call(
          args[0],
          ...args.slice(1),
        ) as unknown as Promise<any>,
      prefix: `rl:${prefix}:`,
    }),
  });
}
