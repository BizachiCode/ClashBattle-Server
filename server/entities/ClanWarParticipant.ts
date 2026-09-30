import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Unique,
  Index,
} from "typeorm";
import { ClanWarRace } from "./ClanWarRace.js";
import { Clan } from "./Clan.js";
import { User } from "./User.js";

/**
 * One player's contribution to one clan's boat in one race. Created on the
 * first settled war battle. Keyed by (race, clan, user) so a player who
 * changes clans mid-week never mixes contributions of two boats.
 * decksUsedToday resets when lastDeckDayIndex differs from the current day.
 */
@Entity({ name: "clan_war_participants" })
@Unique(["race", "clan", "user"])
@Index(["rewardsGranted"])
export class ClanWarParticipant {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => ClanWarRace, { onDelete: "CASCADE" })
  @JoinColumn()
  race!: ClanWarRace;

  @ManyToOne(() => Clan, { onDelete: "CASCADE" })
  @JoinColumn()
  clan!: Clan;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn()
  user!: User;

  @Column({ type: "int", default: 0 })
  fame!: number;

  @Column({ type: "int", default: 0 })
  decksUsedToday!: number;

  /** 0-based day-of-week index the decksUsedToday counter belongs to. */
  @Column({ type: "int", default: -1 })
  lastDeckDayIndex!: number;

  @Column({ type: "int", default: 0 })
  decksUsedTotal!: number;

  @Column({ type: "int", default: 0 })
  battlesPlayed!: number;

  @Column({ type: "int", default: 0 })
  battlesWon!: number;

  /** Idempotency flag for week-end rewards. */
  @Column({ type: "tinyint", width: 1, default: 0 })
  rewardsGranted!: boolean;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
