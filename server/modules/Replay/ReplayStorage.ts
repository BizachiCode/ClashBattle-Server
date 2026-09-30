// src/modules/Replay/ReplayStorage.ts

/**
 * @summary Compression mode applied to the replay payloads.
 * The storage layer is binary-agnostic - only the capture/decoder pair
 * knows how to interpret the bytes. Adding a new mode (e.g. "zstd") just
 * means a new value in this union + a decoder branch in the player.
 */
export type ReplayCompression = "none" | "gzip" | "brotli";

/**
 * @summary A single replay record handed to the storage layer.
 *
 * The three big payloads are kept separate even when they share the same
 * compression so the storage can pick column types appropriate to size
 * (e.g. `mediumblob` for the snapshot stream when MySQL is the backend, or
 * separate S3 objects when the storage is object-based).
 */
export interface ReplayRecord {
  /** Public match id (1:1 with `BattleMatch.matchId`). */
  matchId: string;

  /** Deterministic RNG seed used by the simulation, as decimal string. */
  seed: string;

  /** Simulation tick rate, captured at room creation. */
  tickRate: number;

  /** Total ticks the match ran for. */
  totalTicks: number;

  /** Wall-clock match duration in milliseconds (createdAt -> endedAt). */
  durationMs: number;

  /**
   * Initial-state JSON (decks, levels, mode rules, tower stats, arena id).
   * Always uncompressed - the payload is tiny (~2 KB) and is read first
   * when starting playback.
   */
  initialStateJson: string;

  /** Player inputs (cards / emote / surrender). */
  inputsPayload: Buffer;

  /** Simulation event stream (unit_died, projectile_*, attack_*, etc). */
  eventsPayload: Buffer;

  /**
   * Position/HP delta snapshots taken at the configured snapshot rate.
   * Encoded as JSON arrays of compact field maps - see ReplayDeltaEncoder.
   */
  snapshotsPayload: Buffer;

  /** Compression applied to inputs/events/snapshots payloads. */
  compression: ReplayCompression;

  /** Free-form metadata snapshot (player ids, arena id, mode id). */
  metadata: Record<string, unknown> | null;

  /** User ids of participants - used to gate `/player/replays/:id` access. */
  participantUserIds: number[];
}

/**
 * @summary Header used by the list endpoint. Excludes the heavy payload
 * columns so listing N replays is cheap regardless of their size.
 */
export interface ReplayHeader {
  matchId: string;
  seed: string;
  tickRate: number;
  totalTicks: number;
  durationMs: number;
  participantUserIds: number[];
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

/**
 * @summary Full replay payload returned to the player/admin endpoints.
 * Same shape as {@link ReplayRecord} minus persistence-specific fields.
 */
export interface ReplayFull extends ReplayHeader {
  initialStateJson: string;
  inputsPayload: Buffer;
  eventsPayload: Buffer;
  snapshotsPayload: Buffer;
  compression: ReplayCompression;
}

/**
 * @summary Storage abstraction so the replay layer is decoupled from the
 * concrete backend. Today we ship a MySQL implementation; once volume
 * justifies it, an S3/MinIO adapter can replace the MySQL one without
 * touching capture / endpoints.
 *
 * Implementations MUST be idempotent on `save` keyed by matchId - match
 * end may retry on transient DB failures.
 */
export interface ReplayStorage {
  save(record: ReplayRecord): Promise<void>;
  list(opts: {
    /** Optional user id filter (returns only replays the user participated in). */
    forUserId?: number;
    limit: number;
    offset: number;
  }): Promise<{ total: number; rows: ReplayHeader[] }>;
  get(matchId: string): Promise<ReplayFull | null>;
  /** Removes records older than the cutoff date. Returns number deleted. */
  purgeOlderThan(cutoff: Date): Promise<number>;
}
