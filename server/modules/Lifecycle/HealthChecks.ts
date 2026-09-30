// src/modules/Lifecycle/HealthChecks.ts

import type { Express, Request, Response } from "express";
import { AppDataSource } from "../../database.js";
import { makeLogger } from "../Logger/index.js";
import { getSharedRedisClient } from "../Infra/RedisClient.js";

const log = makeLogger("HealthChecks");

/**
 * @summary Cached result of a single readiness probe.
 *
 * The DB and Redis pings each cost a network roundtrip. K8s readiness
 * probes can fire every 1-5 seconds across many replicas; under load,
 * polling Redis/MySQL synchronously on every probe is wasteful and would
 * itself contribute to the load. We cache the last result for a few
 * seconds so the actual checks only run a handful of times per minute.
 */
interface ReadinessSnapshot {
  ok: boolean;
  db: "connected" | "disconnected";
  redis: "connected" | "disconnected" | "disabled";
  computedAtMs: number;
}

const READINESS_CACHE_MS = 5_000;
let cachedReadiness: ReadinessSnapshot | null = null;
let inFlight: Promise<ReadinessSnapshot> | null = null;

async function probeDatabase(): Promise<boolean> {
  if (!AppDataSource.isInitialized) return false;
  try {
    // Lightweight roundtrip - confirms the connection is live without
    // touching any application table.
    await AppDataSource.query("SELECT 1");
    return true;
  } catch (err) {
    log.warn({ err: (err as Error)?.message }, "database ping failed");
    return false;
  }
}

async function probeRedis(): Promise<"connected" | "disconnected" | "disabled"> {
  const client = getSharedRedisClient();
  if (!client) return "disabled";
  try {
    const pong = await client.ping();
    return pong === "PONG" ? "connected" : "disconnected";
  } catch (err) {
    log.warn({ err: (err as Error)?.message }, "redis ping failed");
    return "disconnected";
  }
}

async function computeReadiness(): Promise<ReadinessSnapshot> {
  const [dbOk, redisStatus] = await Promise.all([probeDatabase(), probeRedis()]);
  // Redis is optional infra in this template - if disabled, readiness only
  // depends on the database. If enabled but down, we report not-ready so
  // K8s pulls the replica out of rotation.
  const ok = dbOk && redisStatus !== "disconnected";
  return {
    ok,
    db: dbOk ? "connected" : "disconnected",
    redis: redisStatus,
    computedAtMs: Date.now(),
  };
}

async function getReadinessCached(): Promise<ReadinessSnapshot> {
  const now = Date.now();
  if (cachedReadiness && now - cachedReadiness.computedAtMs < READINESS_CACHE_MS) {
    return cachedReadiness;
  }
  // Coalesce concurrent probes - only one IO at a time, the rest wait.
  if (inFlight) return inFlight;
  inFlight = computeReadiness()
    .then((snap) => {
      cachedReadiness = snap;
      return snap;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * @summary Mounts `/health/liveness` and `/health/readiness`.
 *
 * - `/health/liveness`: always 200 while the event loop is responsive.
 *   Used by K8s as a "the process is still alive" probe - flap on this
 *   probe triggers a pod restart, so it should never depend on external
 *   services.
 *
 * - `/health/readiness`: 200 only when DB + Redis are responsive. Used
 *   by K8s/load balancers to decide whether this replica should receive
 *   new traffic. A short DB outage temporarily de-routes the pod without
 *   restarting it.
 *
 * The legacy `/health` endpoint is preserved (aliases liveness) so any
 * existing monitor / probe wired to it keeps working.
 */
export function registerHealthRoutes(app: Express): void {
  app.get("/health/liveness", (_req: Request, res: Response) => {
    res.status(200).json({
      status: "ok",
      uptime: Math.floor(process.uptime()),
    });
  });

  app.get("/health/readiness", async (_req: Request, res: Response) => {
    const snapshot = await getReadinessCached();
    res.status(snapshot.ok ? 200 : 503).json({
      status: snapshot.ok ? "ok" : "degraded",
      db: snapshot.db,
      redis: snapshot.redis,
      uptime: Math.floor(process.uptime()),
      cachedAgeMs: Date.now() - snapshot.computedAtMs,
    });
  });

  // Legacy alias - keep until all probes are migrated to /health/liveness.
  app.get("/health", (_req: Request, res: Response) => {
    res.status(200).json({
      status: "ok",
      uptime: Math.floor(process.uptime()),
    });
  });
}
