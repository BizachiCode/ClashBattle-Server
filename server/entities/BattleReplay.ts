import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from "typeorm";

/**
 * @summary Replay row: every piece needed to reproduce a finished match.
 *
 * Stored on its own table (not on `battle_matches`) because:
 *  - The payload is large (tens to hundreds of KB) and rarely read - keeping
 *    it apart keeps the hot match table small for matchmaking queries.
 *  - Different storage backends can hold this data (today MySQL, tomorrow
 *    maybe S3/MinIO); the contract is owned by `ReplayStorage`.
 *  - Retention policy is set per-replay and applied by a cron job; the
 *    match record itself survives independently.
 *
 * Payload layout (each is an independent gzipped stream, see {@link compression}):
 *  - `initialStateJson` (uncompressed, ~2 KB): decks, levels, mode rules,
 *    tower stats, arena id. Read first when playback starts.
 *  - `inputsBlob`: chronological list of player actions ({tick, userId, kind, ...}).
 *  - `eventsBlob`: simulation event stream (unit_spawned, unit_died,
 *    projectile_spawned, projectile_impact, tower_destroyed, etc).
 *  - `snapshotsBlob`: position/HP delta frames at ~4 Hz; the playback
 *    engine interpolates between them.
 */
@Entity({ name: "battle_replays" })
export class BattleReplay {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index({ unique: true })
  @Column({ type: "varchar", length: 64 })
  matchId!: string;

  /** Deterministic seed (decimal string from a 64-bit hash). */
  @Column({ type: "varchar", length: 32 })
  seed!: string;

  @Column({ type: "int" })
  tickRate!: number;

  @Column({ type: "int", default: 0 })
  totalTicks!: number;

  /** Wall-clock match duration in ms (room create -> end). */
  @Column({ type: "int", default: 0 })
  durationMs!: number;

  /**
   * Compression applied to {@link inputsBlob} / {@link eventsBlob} /
   * {@link snapshotsBlob}. `initialStateJson` is always uncompressed.
   */
  @Column({ type: "varchar", length: 16, default: "gzip" })
  compression!: "none" | "gzip" | "brotli";

  /** Initial state JSON (~2 KB) - never compressed; read first by player. */
  @Column({ type: "text", nullable: true })
  initialStateJson!: string | null;

  /** Compressed player input timeline. */
  @Column({ type: "mediumblob", nullable: true })
  inputsBlob!: Buffer | null;

  /** Compressed simulation event stream. */
  @Column({ type: "mediumblob", nullable: true })
  eventsBlob!: Buffer | null;

  /** Compressed snapshot/delta stream (~4 Hz position/HP frames). */
  @Column({ type: "mediumblob", nullable: true })
  snapshotsBlob!: Buffer | null;

  /**
   * Indexed list of user ids that participated. Used to filter
   * `/player/replays` cheaply via a JSON membership query. Two indices
   * (player1Id, player2Id) would be even faster, but JSON keeps the
   * schema simpler when bot matches have a null player2.
   */
  @Column({ type: "simple-json", nullable: true })
  participantUserIds!: number[] | null;

  /** Free-form metadata (arena, mode, deck snapshots, bot flag). */
  @Column({ type: "simple-json", nullable: true })
  metadata!: Record<string, unknown> | null;

  @CreateDateColumn()
  @Index("idx_battle_replays_createdAt")
  createdAt!: Date;
}
