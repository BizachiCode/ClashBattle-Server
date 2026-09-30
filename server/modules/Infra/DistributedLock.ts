// src/modules/Infra/DistributedLock.ts

import type { DataSource } from "typeorm";
import { getSharedRedisClient } from "./RedisClient.js";
import { makeLogger } from "../Logger/index.js";

const log = makeLogger("DistributedLock");

/**
 * @summary Cross-process lock for short critical sections (matchmaking
 * enqueue/cancel, the pairing tick, clan war enrollment).
 *
 * With Redis: `SET key token NX PX ttl` plus a compare-and-delete release, so
 * it works across every node and expires on its own if the holder dies.
 *
 * Without Redis (single process): MySQL `GET_LOCK`/`RELEASE_LOCK` on ONE
 * pinned QueryRunner connection. MySQL advisory locks belong to the
 * connection, so acquiring and releasing through `repo.query()` (a different
 * pool connection per call) never frees the lock.
 */
export interface AdvisoryLockOptions {
  /** Lock name, e.g. "matchmaking:user:42". */
  key: string;
  /** TypeORM DataSource for the MySQL fallback path. */
  dataSource: DataSource;
  /** Error message thrown when the lock cannot be acquired in time. */
  timeoutError: string;
  /** How long to keep trying to acquire (default 5000ms). */
  acquireTimeoutMs?: number;
  /**
   * Redis only: lock auto-expiry. Must exceed the longest critical section,
   * while still freeing the lock if the holder crashes. Default 10s.
   */
  ttlMs?: number;
}

const RETRY_BASE_DELAY_MS = 40;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withAdvisoryLock<T>(
  opts: AdvisoryLockOptions,
  work: () => Promise<T>,
): Promise<T> {
  const redis = getSharedRedisClient();
  if (redis) {
    return withRedisLock(redis, opts, work);
  }
  return withDbLock(opts, work);
}

// ---------------------------------------------------------------------------
// Redis path (multi-process)
// ---------------------------------------------------------------------------

async function withRedisLock<T>(
  redis: NonNullable<ReturnType<typeof getSharedRedisClient>>,
  opts: AdvisoryLockOptions,
  work: () => Promise<T>,
): Promise<T> {
  const key = `lock:${opts.key}`;
  const ttlMs = Math.max(1000, opts.ttlMs ?? 10_000);
  const deadline = Date.now() + Math.max(100, opts.acquireTimeoutMs ?? 5_000);
  // Unique token so the release only deletes OUR lock, never one that another
  // holder acquired after ours expired.
  const token = `${process.pid}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;

  let acquired = false;
  for (;;) {
    const res = await redis.set(key, token, "PX", ttlMs, "NX");
    if (res === "OK") {
      acquired = true;
      break;
    }
    if (Date.now() >= deadline) break;
    // Jittered backoff so contenders on the same key don't retry in lockstep.
    await sleep(RETRY_BASE_DELAY_MS + Math.floor(Math.random() * 40));
  }

  if (!acquired) {
    throw new Error(opts.timeoutError);
  }

  try {
    return await work();
  } finally {
    try {
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        token,
      );
    } catch (err) {
      // The TTL frees it shortly.
      log.warn(
        { key, err: (err as Error)?.message },
        "redis lock release failed; TTL will expire it",
      );
    }
  }
}

// ---------------------------------------------------------------------------
// MySQL fallback (single process, Redis disabled)
// ---------------------------------------------------------------------------

async function withDbLock<T>(
  opts: AdvisoryLockOptions,
  work: () => Promise<T>,
): Promise<T> {
  const timeoutSeconds = Math.max(
    1,
    Math.round((opts.acquireTimeoutMs ?? 5_000) / 1000),
  );

  // One pinned connection for GET_LOCK, the critical section and RELEASE_LOCK.
  const runner = opts.dataSource.createQueryRunner();
  try {
    await runner.connect();

    const result = await runner.query(
      "SELECT GET_LOCK(?, ?) AS lockAcquired",
      [opts.key, timeoutSeconds],
    );
    if (Number(result?.[0]?.lockAcquired ?? 0) !== 1) {
      throw new Error(opts.timeoutError);
    }

    try {
      return await work();
    } finally {
      try {
        await runner.query("SELECT RELEASE_LOCK(?)", [opts.key]);
      } catch (err) {
        log.warn(
          { key: opts.key, err: (err as Error)?.message },
          "db lock release failed; connection release below frees it",
        );
      }
    }
  } finally {
    // MySQL also frees advisory locks when the connection is recycled.
    await runner.release();
  }
}
