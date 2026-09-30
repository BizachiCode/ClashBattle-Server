// src/modules/Infra/RedisClient.ts

import Redis, { type RedisOptions } from "ioredis";
import { redisConfig } from "../../config.js";
import { makeLogger } from "../Logger/index.js";

const log = makeLogger("RedisClient");

/**
 * @summary Lazily-initialized ioredis client shared across the process.
 *
 * Used by:
 *  - `/health/readiness` to ping Redis.
 *  - `rate-limit-redis` to share counters across cluster workers.
 *  - Anything else that needs a *general purpose* client (Colyseus rooms
 *    already own their own RedisPresence/RedisDriver - those stay
 *    independent because they use a different connection lifecycle).
 *
 * The client is created on first access. It survives reconnects via
 * ioredis' built-in retry strategy. We do NOT crash the server when Redis
 * is unavailable - callers are expected to degrade gracefully (e.g. the
 * health probe reports "degraded" instead of failing the whole process).
 */
let cached: Redis | null = null;
let cachedDisabled = false;

function buildOptions(): RedisOptions | string {
  if (redisConfig.url.length > 0) return redisConfig.url;
  return {
    host: redisConfig.host,
    port: redisConfig.port,
    username: redisConfig.username || undefined,
    password: redisConfig.password || undefined,
    db: redisConfig.db,
    tls: redisConfig.useTls ? {} : undefined,
    // Don't block boot when Redis is unreachable; let the consumer choose
    // how to handle it.
    lazyConnect: false,
    maxRetriesPerRequest: 3,
    // Boot-time commands (rate-limit-redis' Lua script load, etc.) fire
    // BEFORE the TCP handshake completes. Without an offline queue ioredis
    // rejects them with "Stream isn't writeable", crashing the init of
    // every limiter. Keeping the queue ON lets those early commands wait
    // a few ms for the connection. Runtime overflow is still bounded by
    // maxRetriesPerRequest above.
    enableOfflineQueue: true,
  };
}

/**
 * @summary Returns the shared Redis client, or null when Redis is disabled
 * (the operator left it off for local dev). Callers MUST handle null - 
 * never assume the client is up.
 */
export function getSharedRedisClient(): Redis | null {
  if (cachedDisabled) return null;
  if (cached) return cached;

  if (!redisConfig.enabled) {
    cachedDisabled = true;
    return null;
  }

  const opts = buildOptions();
  const client = typeof opts === "string" ? new Redis(opts) : new Redis(opts);

  client.on("error", (err) => {
    log.warn({ err: err.message }, "redis client error");
  });
  client.on("ready", () => {
    log.info("redis client ready");
  });

  cached = client;
  return client;
}

/**
 * @summary Tears down the shared Redis client on shutdown. Safe to call
 * multiple times (no-op when no client was created).
 */
export async function disposeSharedRedisClient(): Promise<void> {
  if (!cached) return;
  try {
    await cached.quit();
  } catch (err) {
    log.warn({ err: (err as Error)?.message }, "redis client quit failed");
  }
  cached = null;
}
