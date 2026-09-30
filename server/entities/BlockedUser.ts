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

/**
 * One block edge: the blocker never gets friend requests or friendly
 * challenges from the blocked player. Checks run in both directions, and
 * blocking also removes the friendship / pending requests between the two.
 */
@Entity({ name: "blocked_users" })
@Unique("UQ_blocked_users_pair", ["blockerId", "blockedId"])
@Index("IDX_blocked_users_blocked", ["blockedId"])
export class BlockedUser {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int" })
  blockerId!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "blockerId" })
  blocker!: User;

  @Column({ type: "int" })
  blockedId!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "blockedId" })
  blocked!: User;

  @CreateDateColumn()
  createdAt!: Date;
}
