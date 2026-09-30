import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Unique,
} from "typeorm";
import { ClanWarRace } from "./ClanWarRace.js";
import { Clan } from "./Clan.js";

/**
 * One clan's boat inside a race: accumulated fame, finish data and the final
 * placement written at settlement.
 */
@Entity({ name: "clan_war_race_clans" })
@Unique(["race", "clan"])
export class ClanWarRaceClan {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => ClanWarRace, (race) => race.raceClans, { onDelete: "CASCADE" })
  @JoinColumn()
  race!: ClanWarRace;

  @ManyToOne(() => Clan, { onDelete: "CASCADE" })
  @JoinColumn()
  clan!: Clan;

  @Column({ type: "int", default: 0 })
  fame!: number;

  /** When the boat crossed the finish line (non-colosseum weeks only). */
  @Column({ type: "datetime", nullable: true })
  finishedAt!: Date | null;

  /** 1..N order of crossing the finish line, 0 while racing. */
  @Column({ type: "int", default: 0 })
  finishRank!: number;

  /** Final placement written at settlement, 0 while racing. */
  @Column({ type: "int", default: 0 })
  finalRank!: number;

  /** War trophy change applied at settlement. */
  @Column({ type: "int", default: 0 })
  warTrophyDelta!: number;

  /**
   * League reward multiplier captured at settlement (league of the clan
   * before the trophy change), so late reward retries pay the same amounts.
   */
  @Column({ type: "float", default: 1 })
  rewardMultiplier!: number;

  @CreateDateColumn()
  createdAt!: Date;
}
