// src/modules/Replay/ReplayRetention.ts

import { DataStore } from "../Store/DataStore.js";
import { makeLogger } from "../Logger/index.js";
import { getReplayStorage } from "./MySqlReplayStorage.js";

const log = makeLogger("ReplayRetention");

/** How often we sweep for expired replays. Once per day is plenty. */
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Initial delay before the first sweep (lets the boot phase finish). */
const INITIAL_DELAY_MS = 60_000;

let timer: NodeJS.Timeout | null = null;

/**
 * @summary Reads the replay retention window from the gameplay settings
 * (exported by Unity). Zero or negative means "no automatic cleanup".
 */
function getRetentionDays(): number {
  const gs = DataStore.getGameplaySettings?.();
  const days = Number(gs?.replayRetentionDays ?? 0);
  if (!Number.isFinite(days) || days <= 0) return 0;
  return Math.floor(days);
}

/** Master toggle from the Unity scriptable. */
function replaysEnabledByDesign(): boolean {
  const gs = DataStore.getGameplaySettings?.();
  // Default to enabled when the flag is missing (legacy bundles).
  return (gs as any)?.enableReplays !== false;
}

async function sweep(): Promise<void> {
  if (!replaysEnabledByDesign()) {
    log.debug("replays disabled by gameplay settings - skipping sweep");
    return;
  }
  const days = getRetentionDays();
  if (days <= 0) {
    log.debug("retention disabled - skipping sweep");
    return;
  }
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  try {
    const deleted = await getReplayStorage().purgeOlderThan(cutoff);
    if (deleted > 0) {
      log.info({ deleted, days, cutoff: cutoff.toISOString() }, "replay sweep removed expired rows");
    } else {
      log.debug({ days, cutoff: cutoff.toISOString() }, "replay sweep ran (nothing to delete)");
    }
  } catch (err) {
    log.warn({ err: (err as Error)?.message }, "replay sweep failed");
  }
}

/**
 * @summary Starts the daily cron that deletes replays older than the
 * `replayRetentionDays` value configured by the design team in the Unity
 * `GameplaySettings` scriptable.
 *
 * Idempotent: calling start() twice keeps a single timer running.
 */
export function startReplayRetentionCron(): void {
  if (timer) return;

  // Defer the first sweep so the server has time to finish booting (DB
  // pool warm, store loaded). After that, run every 24h.
  setTimeout(() => {
    void sweep();
    timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
    timer.unref?.();
  }, INITIAL_DELAY_MS);
}

/** Stops the cron. Used by graceful shutdown so the timer doesn't leak. */
export function stopReplayRetentionCron(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
