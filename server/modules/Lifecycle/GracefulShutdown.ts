// src/modules/Lifecycle/GracefulShutdown.ts

import { matchMaker } from "@colyseus/core";
import { AppDataSource } from "../../database.js";
import { makeLogger } from "../Logger/index.js";
import { disposeSharedRedisClient } from "../Infra/RedisClient.js";

const log = makeLogger("GracefulShutdown");

/**
 * @summary Maximum time (ms) we wait for in-flight matches to finish
 * naturally before forcing the process down. K8s sends SIGKILL after
 * `terminationGracePeriodSeconds` regardless, so this should be less than
 * whatever you set there (typically 60s in K8s). 45s gives us a safe
 * margin to also flush DB and Redis after the rooms close.
 */
const MAX_DRAIN_MS = 45_000;

/** Polling interval used while waiting for rooms to drain. */
const DRAIN_POLL_INTERVAL_MS = 500;

let shutdownInProgress = false;

interface ShutdownStep {
  name: string;
  /** Returns a promise that resolves when the step is done. */
  run: () => Promise<void>;
}

const teardownSteps: ShutdownStep[] = [];
const preDrainSteps: ShutdownStep[] = [];

/**
 * @summary Registers an extra teardown step (e.g. telemetry flush).
 * Steps run sequentially in the order they were registered, AFTER the
 * room drain phase. Use this for in-memory queues that need flushing.
 */
export function registerShutdownStep(step: ShutdownStep): void {
  teardownSteps.push(step);
}

/**
 * @summary Registers a step that runs BEFORE the room drain phase.
 * Use it for anything that creates new rooms/matches (the matchmaking
 * pairing loop): as a post-drain step it would keep spawning rooms for the
 * whole drain window.
 */
export function registerPreDrainStep(step: ShutdownStep): void {
  preDrainSteps.push(step);
}

/**
 * @summary Counts active rooms in this process via Colyseus' matchMaker.
 *
 * `matchMaker.stats.local` (when available) is the cheapest source. If a
 * future Colyseus version removes it, fall back to `getLocalRoomCount`
 * (heavier but documented).
 */
function getLocalRoomCount(): number {
  const stats = (matchMaker as any).stats?.local;
  if (stats && typeof stats.roomCount === "number") {
    return stats.roomCount as number;
  }
  // Fallback - older Colyseus exposes the room map directly.
  const rooms = (matchMaker as any).getRoomById
    ? (matchMaker as any).rooms
    : null;
  if (rooms && typeof rooms === "object") {
    return Object.keys(rooms).length;
  }
  return 0;
}

/**
 * @summary Awaits every active battle/clan/lobby room in this process to
 * complete naturally, polling until the room count reaches zero or the
 * grace deadline is hit.
 *
 * We intentionally do NOT kick clients out - that would cancel ongoing
 * matches and discard battle results. Instead we stop accepting *new*
 * rooms (via Colyseus' built-in disposal) and let the matches end on
 * their own clocks. If a match is taking too long (e.g. the catastrophic
 * 5-minute timeout case), the grace period elapses and we force the
 * server down anyway - the match will be rolled back by its own DB
 * cleanup or replayed by the matchmaking layer.
 */
async function drainRooms(): Promise<void> {
  const deadline = Date.now() + MAX_DRAIN_MS;

  while (Date.now() < deadline) {
    const count = getLocalRoomCount();
    if (count <= 0) {
      log.info("all rooms drained");
      return;
    }

    log.info({ activeRooms: count, remainingMs: deadline - Date.now() }, "draining rooms");
    await new Promise((r) => setTimeout(r, DRAIN_POLL_INTERVAL_MS));
  }

  log.warn(
    { activeRooms: getLocalRoomCount() },
    "drain deadline reached, forcing shutdown - affected matches may be aborted",
  );
}

async function runWithTimeout<T>(label: string, p: Promise<T>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      p,
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } catch (err) {
    log.warn({ err: (err as Error)?.message, step: label }, "shutdown step failed");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function performShutdown(signal: string, exitCode: number): Promise<void> {
  if (shutdownInProgress) {
    log.warn({ signal }, "shutdown already in progress, ignoring duplicate signal");
    return;
  }
  shutdownInProgress = true;

  log.info({ signal, pid: process.pid }, "shutdown requested");

  // 1) Stop everything that creates new rooms/matches (pairing loop) so the
  //    drain below only waits for matches that already exist. Client-initiated
  //    joins stop when the framework closes the HTTP server on signal.
  for (const step of preDrainSteps) {
    log.info({ step: step.name }, "running pre-drain step");
    await runWithTimeout(step.name, step.run(), 5_000);
  }

  // 2) Wait for active matches to finish naturally.
  await runWithTimeout("drainRooms", drainRooms(), MAX_DRAIN_MS + 1_000);

  // 3) Run any extra cleanup (telemetry queues, replay flushes, etc).
  for (const step of teardownSteps) {
    log.info({ step: step.name }, "running teardown step");
    await runWithTimeout(step.name, step.run(), 10_000);
  }

  // 4) Close shared infra.
  if (AppDataSource.isInitialized) {
    await runWithTimeout("db.destroy", AppDataSource.destroy(), 5_000);
  }
  await runWithTimeout("redis.dispose", disposeSharedRedisClient(), 2_000);

  log.info({ exitCode }, "shutdown complete");

  // Allow pino to flush its buffer before the process exits.
  setImmediate(() => process.exit(exitCode));
}

/**
 * @summary Wires SIGTERM/SIGINT handlers that perform a graceful shutdown.
 * Must be called once at boot. Subsequent signals after the first one are
 * ignored - the in-progress shutdown is allowed to complete.
 */
export function installSignalHandlers(): void {
  const onSignal = (signal: NodeJS.Signals) => {
    void performShutdown(signal, 0);
  };

  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  // Uncaught exceptions / unhandled rejections shouldn't crash hard - give
  // the shutdown sequence a chance to flush DB state first.
  process.on("uncaughtException", (err) => {
    log.error({ err: err.stack ?? err.message }, "uncaught exception");
    void performShutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (reason) => {
    log.error({ err: String(reason) }, "unhandled rejection");
  });
}
