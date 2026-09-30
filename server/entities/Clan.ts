import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  Index,
} from "typeorm";
import { ClanMember } from "./ClanMember.js";

@Entity({ name: "clans" })
export class Clan {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 32 })
  name!: string;

  @Column({ type: "varchar", length: 16, unique: true })
  tag!: string;

  @Column({ type: "varchar", length: 256, default: "" })
  description!: string;

  @Column({ type: "varchar", length: 32, default: "" })
  badgeId!: string;

  @Column({ type: "varchar", length: 16, default: "open" })
  clanType!: string;

  @Column({ type: "int", default: 0 })
  requiredTrophies!: number;

  @Column({ type: "varchar", length: 32, nullable: true })
  region!: string | null;

  // Clan leaderboard order and rank lookups.
  @Index("IDX_clans_total_score")
  @Column({ type: "int", default: 0 })
  totalScore!: number;

  @Column({ type: "int", default: 0 })
  memberCount!: number;

  // Clan war trophies (war league + war leaderboard order).
  @Index("IDX_clans_war_trophies")
  @Column({ type: "int", default: 0 })
  warTrophies!: number;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;

  @OneToMany(() => ClanMember, (m) => m.clan)
  members!: ClanMember[];
}
