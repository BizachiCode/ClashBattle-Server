import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  JoinColumn,
} from "typeorm";
import { User } from "./User.js";
import { BattleMatch } from "./BattleMatch.js";

/**
 * Ticket for matchmaking queue.
 * One ticket represents a single user searching for a match in a specific arena.
 */
export enum MatchmakingTicketStatus {
  QUEUED = "queued",
  MATCHED = "matched",
  CANCELLED = "cancelled",
  EXPIRED = "expired",
}

@Entity({ name: "matchmaking_tickets" })
@Index(["status", "arenaId", "modeId"])
@Index(["status", "trophies"])
// Enqueue / status / cancel all look up the caller's live ticket by (user, status).
@Index(["user", "status"])
export class MatchmakingTicket {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "userId" })
  user!: User;

  @Column({ type: "varchar", length: 32 })
  arenaId!: string;

  @Column({ type: "varchar", length: 64, default: "classic_1v1" })
  modeId!: string;

  @Column({ type: "int" })
  trophies!: number;

  @Column({ type: "int" })
  playerLevel!: number;

  @Column({ type: "varchar", length: 16, nullable: true })
  clanTag!: string | null;

  @Column({ type: "int", nullable: true })
  activeDeckIndex!: number | null;

  /**
   * Snapshot of the deck used for this matchmaking.
   * List of unit IDs from the active deck.
   */
  @Column({ type: "simple-json", nullable: true })
  deckCardIds!: string[] | null;

  /**
   * Normalized region the player asked for (lower-case, max 32 chars, null
   * when none). The pairing loop commits pairs long after the HTTP request,
   * so the preference has to live on the row.
   */
  @Column({ type: "varchar", length: 32, nullable: true })
  preferredRegion!: string | null;

  /**
   * Clan war context captured when a war battle is queued (null for ladder
   * tickets). Fame is credited to this race/clan at settlement, and only if
   * the player is still a member of that clan by then.
   */
  @Column({ type: "int", nullable: true })
  clanWarRaceId!: number | null;

  @Column({ type: "int", nullable: true })
  clanWarClanId!: number | null;

  @Column({
    type: "enum",
    enum: MatchmakingTicketStatus,
    default: MatchmakingTicketStatus.QUEUED,
  })
  status!: MatchmakingTicketStatus;

  /**
   * Optional link to the created match once this ticket is matched.
   */
  @ManyToOne(() => BattleMatch, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "matchId" })
  match!: BattleMatch | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
