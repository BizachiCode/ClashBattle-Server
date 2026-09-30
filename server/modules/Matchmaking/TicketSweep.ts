// src/modules/Matchmaking/TicketSweep.ts

import { In, LessThan } from "typeorm";
import { AppDataSource } from "../../database.js";
import { matchmakingLoopConfig } from "../../config.js";
import {
  MatchmakingTicket,
  MatchmakingTicketStatus,
} from "../../entities/MatchmakingTicket.js";
import { makeLogger } from "../Logger/index.js";

const log = makeLogger("MatchmakingTicketSweep");

/** CANCELLED/EXPIRED rows are never read again; an hour covers a late poll. */
const DEAD_TICKET_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * MATCHED rows can still be polled while a client reconnects, so they get a
 * day. The match row they point at is kept (it is the battle history).
 */
const MATCHED_TICKET_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Lets boot and the first pairing ticks settle first. */
const INITIAL_DELAY_MS = 90_000;

let timer: NodeJS.Timeout | null = null;
let starting: NodeJS.Timeout | null = null;

/**
 * @summary Deletes tickets nothing will read again. Without it the table grows
 * forever and slows down the pairing loop's ordered read of QUEUED rows.
 */
async function sweep(): Promise<void> {
  try {
    const repo = AppDataSource.getRepository(MatchmakingTicket);
    const now = Date.now();

    const deadDeleted = await repo.delete({
      status: In([
        MatchmakingTicketStatus.CANCELLED,
        MatchmakingTicketStatus.EXPIRED,
      ]),
      updatedAt: LessThan(new Date(now - DEAD_TICKET_MAX_AGE_MS)),
    });

    const matchedDeleted = await repo.delete({
      status: MatchmakingTicketStatus.MATCHED,
      updatedAt: LessThan(new Date(now - MATCHED_TICKET_MAX_AGE_MS)),
    });

    const dead = deadDeleted.affected ?? 0;
    const matched = matchedDeleted.affected ?? 0;
    if (dead > 0 || matched > 0) {
      log.debug({ dead, matched }, "matchmaking ticket sweep removed rows");
    }
  } catch (err) {
    log.warn({ err: (err as Error)?.message }, "matchmaking ticket sweep failed");
  }
}

/** @summary Starts the matchmaking ticket cleanup cron. Idempotent. */
export function startMatchmakingTicketSweepCron(): void {
  if (timer || starting) return;

  starting = setTimeout(() => {
    starting = null;
    void sweep();
    timer = setInterval(
      () => void sweep(),
      matchmakingLoopConfig.ticketSweepIntervalMs,
    );
    timer.unref?.();
  }, INITIAL_DELAY_MS);
  starting.unref?.();
}

export function stopMatchmakingTicketSweepCron(): void {
  if (starting) {
    clearTimeout(starting);
    starting = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
