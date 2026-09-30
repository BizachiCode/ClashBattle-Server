import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Index,
} from "typeorm";
import { User } from "./User.js";

export const CHALLENGE_PENDING = "pending";
export const CHALLENGE_ACCEPTED = "accepted";
export const CHALLENGE_DECLINED = "declined";
export const CHALLENGE_CANCELLED = "cancelled";
export const CHALLENGE_EXPIRED = "expired";

/**
 * One friendly battle challenge (friend or clanmate, no progression).
 * A pending challenge expires after FriendSettings.challengeTtlSeconds; an
 * accepted one carries the matchId both clients join.
 */
@Entity({ name: "friendly_challenges" })
@Index("IDX_friendly_challenges_challenger_status", ["challengerId", "status"])
@Index("IDX_friendly_challenges_target_status", ["targetId", "status"])
export class FriendlyChallenge {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int" })
  challengerId!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "challengerId" })
  challenger!: User;

  @Column({ type: "int" })
  targetId!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "targetId" })
  target!: User;

  @Column({ type: "varchar", length: 16, default: CHALLENGE_PENDING })
  status!: string;

  /** Set when the challenge is accepted and the match was created. */
  @Column({ type: "varchar", length: 64, nullable: true })
  matchId!: string | null;

  @Column({ type: "datetime" })
  expiresAt!: Date;

  @CreateDateColumn()
  createdAt!: Date;

  @Column({ type: "datetime", nullable: true })
  respondedAt!: Date | null;
}
