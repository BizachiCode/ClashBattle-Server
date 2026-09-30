import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Index,
  Unique,
} from "typeorm";
import { User } from "./User.js";

export const FRIENDSHIP_PENDING = "pending";
export const FRIENDSHIP_ACCEPTED = "accepted";

/**
 * One directed friendship edge: requester asked addressee. While status is
 * "pending" the row is a friend request; once "accepted" it is the friendship
 * itself. A single row covers both players, so every lookup checks both
 * directions.
 *
 * `pairKey` ("<lowerId>:<higherId>") is unique, so two players can never end
 * up with two rows (e.g. both sending a request at the same moment).
 */
@Entity({ name: "friendships" })
@Unique("UQ_friendships_pair", ["pairKey"])
@Index("IDX_friendships_requester_status", ["requesterId", "status"])
@Index("IDX_friendships_addressee_status", ["addresseeId", "status"])
export class Friendship {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int" })
  requesterId!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "requesterId" })
  requester!: User;

  @Column({ type: "int" })
  addresseeId!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "addresseeId" })
  addressee!: User;

  @Column({ type: "varchar", length: 32 })
  pairKey!: string;

  @Column({ type: "varchar", length: 16, default: FRIENDSHIP_PENDING })
  status!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @Column({ type: "datetime", nullable: true })
  respondedAt!: Date | null;
}

/** Order-independent key of a pair of users. */
export function friendshipPairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}
