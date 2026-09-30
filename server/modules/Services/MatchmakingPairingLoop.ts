// src/modules/Services/MatchmakingPairingLoop.ts

import { matchMaker } from "colyseus";
import { AppDataSource } from "../../database.js";
import { matchmakingLoopConfig, scalingConfig } from "../../config.js";
import { withAdvisoryLock } from "../Infra/DistributedLock.js";
import { matchmakingPairingTickHistogram } from "../Metrics/index.js";
import { makeLogger } from "../Logger/index.js";
import type { MatchmakingService } from "./MatchmakingService.js";

const log = makeLogger("MatchmakingPairingLoop");

/**
 * Presence pub/sub channel that wakes the loop from any node. Enqueue runs on
 * whichever gateway got the HTTP request, usually not the tick owner.
 */
const WAKE_CHANNEL = "matchmaking:wake";

/** Only one node in the cluster pairs at a time. */
const TICK_LOCK_KEY = "matchmaking:pairing-tick";
/** Short on purpose: if another node owns this tick we just skip ours. */
const TICK_LOCK_ACQUIRE_TIMEOUT_MS = 100;
/** Above the slowest realistic tick, still freed if the process crashes. */
const TICK_LOCK_TTL_MS = 30_000;
/** Tells a skipped tick apart from a real failure. */
const TICK_LOCK_BUSY = "MATCHMAKING_TICK_LOCK_BUSY";

/** A burst of enqueues collapses into one extra tick. */
const WAKE_DEBOUNCE_MS = 50;

let timer: NodeJS.Timeout | null = null;
let wakeTimer: NodeJS.Timeout | null = null;
let running = false;
let serviceAccessor: (() => MatchmakingService) | null = null;
let wakeSubscriber: ((data: unknown) => void) | null = null;

/**
 * @summary Runs one pairing tick. `running` stops overlap in this process, the
 * advisory lock stops other nodes. Never throws: an escaping exception would
 * kill the interval and silently stop matchmaking.
 */
async function runTick(): Promise<void> {
  const getService = serviceAccessor;
  if (!getService || running) return;

  running = true;
  try {
    await withAdvisoryLock(
      {
        key: TICK_LOCK_KEY,
        dataSource: AppDataSource,
        timeoutError: TICK_LOCK_BUSY,
        acquireTimeoutMs: TICK_LOCK_ACQUIRE_TIMEOUT_MS,
        ttlMs: TICK_LOCK_TTL_MS,
      },
      async () => {
        const startedAt = Date.now();
        const result = await getService().runPairingTick({
          maxPairs: matchmakingLoopConfig.maxPairsPerTick,
          maxBots: matchmakingLoopConfig.maxBotsPerTick,
        });
        matchmakingPairingTickHistogram.observe((Date.now() - startedAt) / 1000);

        if (
          result.humanMatches > 0 ||
          result.botMatches > 0 ||
          result.expiredTickets > 0
        ) {
          log.debug(
            {
              queueDepth: result.queueDepth,
              humanMatches: result.humanMatches,
              botMatches: result.botMatches,
              expiredTickets: result.expiredTickets,
              durationMs: Date.now() - startedAt,
            },
            "pairing tick",
          );
        }
      },
    );
  } catch (err) {
    if ((err as Error)?.message === TICK_LOCK_BUSY) {
      // Another node owns this tick.
      return;
    }
    log.warn({ err: (err as Error)?.message }, "pairing tick failed");
  } finally {
    running = false;
  }
}

/** Schedules a debounced immediate tick, if this process hosts the loop. */
function scheduleImmediateTick(): void {
  if (!timer || wakeTimer) return;

  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    void runTick();
  }, WAKE_DEBOUNCE_MS);
  wakeTimer.unref?.();
}

/**
 * @summary Asks the pairing loop to run as soon as possible. Safe from any
 * process: the publish reaches the loop owner, the local call covers the
 * single-node case without the pub/sub round trip.
 */
export function wakeMatchmakingPairingLoop(): void {
  if (!matchmakingLoopConfig.enabled) return;

  try {
    void Promise.resolve(
      matchMaker.presence.publish(WAKE_CHANNEL, "1"),
    ).catch(() => undefined);
  } catch {
    // Presence not ready yet (early boot); the scheduled tick still runs.
  }

  scheduleImmediateTick();
}

/**
 * @summary Starts the central pairing loop on this process.
 *
 * The service comes in as an accessor so this module never imports the
 * matchmaking factory (import cycle). No-op when MATCHMAKING_LOOP_ENABLED is
 * false or on a battle-role node.
 */
export function startMatchmakingPairingLoop(
  getService: () => MatchmakingService,
): void {
  if (!matchmakingLoopConfig.enabled) {
    log.info("pairing loop disabled (MATCHMAKING_LOOP_ENABLED=false)");
    return;
  }
  if (scalingConfig.nodeRole === "battle") {
    log.info("pairing loop skipped on a battle-role node");
    return;
  }
  if (timer) return;

  serviceAccessor = getService;

  wakeSubscriber = () => scheduleImmediateTick();
  try {
    void Promise.resolve(
      matchMaker.presence.subscribe(WAKE_CHANNEL, wakeSubscriber),
    ).catch((err) => {
      log.warn(
        { err: (err as Error)?.message },
        "wake channel subscribe failed",
      );
    });
  } catch (err) {
    // Without the wake channel pairs just wait for the next interval tick.
    log.warn(
      { err: (err as Error)?.message },
      "wake channel unavailable, running on the timer only",
    );
  }

  timer = setInterval(() => void runTick(), matchmakingLoopConfig.tickMs);
  timer.unref?.();

  log.info(
    {
      tickMs: matchmakingLoopConfig.tickMs,
      maxPairsPerTick: matchmakingLoopConfig.maxPairsPerTick,
      maxBotsPerTick: matchmakingLoopConfig.maxBotsPerTick,
    },
    "pairing loop started",
  );
}

export function stopMatchmakingPairingLoop(): void {
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (wakeSubscriber) {
    try {
      void Promise.resolve(
        matchMaker.presence.unsubscribe(WAKE_CHANNEL, wakeSubscriber),
      ).catch(() => undefined);
    } catch {
      // Presence already gone during shutdown.
    }
    wakeSubscriber = null;
  }
  serviceAccessor = null;
}
