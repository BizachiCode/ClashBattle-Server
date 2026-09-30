import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  Index,
} from "typeorm";
import { ClanWarRaceClan } from "./ClanWarRaceClan.js";

/**
 * One river race of one war week. Up to clansPerRace clans share a race and
 * compete on fame. Time boundaries are fixed at creation, so the phase
 * (training / war / finished) is derived from the clock, never stored.
 */
@Entity({ name: "clan_war_races" })
export class ClanWarRace {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 64, unique: true })
  raceId!: string;

  @Column({ type: "varchar", length: 32 })
  seasonId!: string;

  @Index()
  @Column({ type: "int" })
  weekIndex!: number;

  @Column({ type: "tinyint", width: 1, default: 0 })
  isColosseum!: boolean;

  /** League bucket used to group clans with similar war trophies. */
  @Column({ type: "int", default: 0 })
  leagueIndex!: number;

  /** Denormalized boat count used to find races with open slots. */
  @Column({ type: "int", default: 0 })
  clanCount!: number;

  @Column({ type: "datetime" })
  startedAt!: Date;

  @Column({ type: "datetime" })
  trainingEndsAt!: Date;

  @Index()
  @Column({ type: "datetime" })
  warEndsAt!: Date;

  /** Set once the week-end standings (ranks, war trophies) were applied. */
  @Column({ type: "datetime", nullable: true })
  settledAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;

  @OneToMany(() => ClanWarRaceClan, (rc) => rc.race)
  raceClans!: ClanWarRaceClan[];
}
