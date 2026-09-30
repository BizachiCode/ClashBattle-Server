// src/modules/Replay/MySqlReplayStorage.ts

import { Brackets, LessThan } from "typeorm";
import { AppDataSource } from "../../database.js";
import { BattleReplay } from "../../entities/BattleReplay.js";
import { makeLogger } from "../Logger/index.js";
import type {
  ReplayFull,
  ReplayHeader,
  ReplayRecord,
  ReplayStorage,
} from "./ReplayStorage.js";

const log = makeLogger("MySqlReplayStorage");

/**
 * @summary TypeORM-backed implementation of {@link ReplayStorage}.
 *
 * Why this class is intentionally thin:
 *  - The save path is the hot path (one INSERT per match end); we keep it
 *    to a single `repo.upsert` so transient failures retry cleanly.
 *  - The list path uses a query builder to avoid SELECTing the heavy blob
 *    columns when only the header is needed.
 *  - Cleanup is a single DELETE with the indexed `createdAt` column.
 */
export class MySqlReplayStorage implements ReplayStorage {
  async save(record: ReplayRecord): Promise<void> {
    if (!AppDataSource.isInitialized) {
      log.warn({ matchId: record.matchId }, "skip save - DB not initialized");
      return;
    }

    const repo = AppDataSource.getRepository(BattleReplay);
    // Idempotent on matchId: a transient retry won't blow up with a unique
    // index violation.
    await repo.upsert(
      {
        matchId: record.matchId,
        seed: record.seed,
        tickRate: record.tickRate,
        totalTicks: record.totalTicks,
        durationMs: record.durationMs,
        compression: record.compression,
        initialStateJson: record.initialStateJson,
        inputsBlob: record.inputsPayload,
        eventsBlob: record.eventsPayload,
        snapshotsBlob: record.snapshotsPayload,
        participantUserIds: record.participantUserIds,
        // TypeORM's QueryDeepPartialEntity for simple-json columns can be
        // overly strict about Record<string, unknown>. Cast keeps the call
        // ergonomic without losing the runtime guarantee.
        metadata: record.metadata as any,
      },
      ["matchId"],
    );
  }

  async list(opts: {
    forUserId?: number;
    limit: number;
    offset: number;
  }): Promise<{ total: number; rows: ReplayHeader[] }> {
    if (!AppDataSource.isInitialized) {
      return { total: 0, rows: [] };
    }

    const repo = AppDataSource.getRepository(BattleReplay);
    let qb = repo
      .createQueryBuilder("r")
      .select([
        "r.matchId",
        "r.seed",
        "r.tickRate",
        "r.totalTicks",
        "r.durationMs",
        "r.participantUserIds",
        "r.metadata",
        "r.createdAt",
      ])
      .orderBy("r.createdAt", "DESC");

    if (typeof opts.forUserId === "number" && opts.forUserId > 0) {
      // simple-json column on MariaDB/MySQL ≥ 5.7 - use JSON_CONTAINS to
      // check membership against the participantUserIds array.
      qb = qb.where(
        new Brackets((b) => {
          b.where("JSON_CONTAINS(r.participantUserIds, :uidJson)", {
            uidJson: JSON.stringify(opts.forUserId),
          });
        }),
      );
    }

    qb = qb.skip(opts.offset).take(opts.limit);

    const [rows, total] = await qb.getManyAndCount();
    return {
      total,
      rows: rows.map((row) => ({
        matchId: row.matchId,
        seed: row.seed,
        tickRate: row.tickRate,
        totalTicks: row.totalTicks,
        durationMs: row.durationMs,
        participantUserIds: row.participantUserIds ?? [],
        metadata: row.metadata,
        createdAt: row.createdAt,
      })),
    };
  }

  async get(matchId: string): Promise<ReplayFull | null> {
    if (!AppDataSource.isInitialized) return null;

    const repo = AppDataSource.getRepository(BattleReplay);
    const row = await repo.findOne({ where: { matchId } });
    if (!row) return null;

    return {
      matchId: row.matchId,
      seed: row.seed,
      tickRate: row.tickRate,
      totalTicks: row.totalTicks,
      durationMs: row.durationMs,
      participantUserIds: row.participantUserIds ?? [],
      metadata: row.metadata,
      createdAt: row.createdAt,
      compression: row.compression,
      initialStateJson: row.initialStateJson ?? "{}",
      inputsPayload: row.inputsBlob ?? Buffer.alloc(0),
      eventsPayload: row.eventsBlob ?? Buffer.alloc(0),
      snapshotsPayload: row.snapshotsBlob ?? Buffer.alloc(0),
    };
  }

  async purgeOlderThan(cutoff: Date): Promise<number> {
    if (!AppDataSource.isInitialized) return 0;

    const repo = AppDataSource.getRepository(BattleReplay);
    const result = await repo.delete({ createdAt: LessThan(cutoff) });
    return result.affected ?? 0;
  }
}

/**
 * @summary Process-wide storage singleton. Switch to S3/MinIO by replacing
 * this module's exported instance - the rest of the system depends only
 * on the `ReplayStorage` interface.
 */
let cached: ReplayStorage | null = null;

export function getReplayStorage(): ReplayStorage {
  if (!cached) cached = new MySqlReplayStorage();
  return cached;
}
