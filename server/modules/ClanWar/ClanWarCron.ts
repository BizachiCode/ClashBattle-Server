// src/modules/ClanWar/ClanWarCron.ts

import { getClanWarService } from "../Factories/ClanWarFactory.js";

// Races are also settled lazily when a member opens the war tab; this sweep
// covers races nobody looks at and retries rewards whose grant failed.
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_DELAY_MS = 30_000;

let timer: NodeJS.Timeout | null = null;
let starting: NodeJS.Timeout | null = null;

async function sweep(): Promise<void> {
  try {
    const settled = await getClanWarService().settleDueRaces();
    if (settled > 0) {
      console.log(`[ClanWarCron] settled ${settled} due race(s).`);
    }
  } catch (error) {
    console.warn("[ClanWarCron] sweep failed", error);
  }
}

export function startClanWarCron(): void {
  if (timer || starting) return;

  starting = setTimeout(() => {
    starting = null;
    void sweep();
    timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
    timer.unref?.();
  }, INITIAL_DELAY_MS);
  starting.unref?.();
}

export function stopClanWarCron(): void {
  if (starting) {
    clearTimeout(starting);
    starting = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
