import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Unique,
} from "typeorm";
import { Clan } from "./Clan.js";
import { User } from "./User.js";

@Entity({ name: "clan_members" })
@Unique(["user"])
export class ClanMember {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => Clan, (clan) => clan.members, { onDelete: "CASCADE" })
  @JoinColumn()
  clan!: Clan;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn()
  user!: User;

  @Column({ type: "varchar", length: 16, default: "member" })
  role!: string;

  @Column({ type: "int", default: 0 })
  donationsThisPeriod!: number;

  @Column({ type: "int", default: 0 })
  contributionPoints!: number;

  @Column({ type: "datetime", nullable: true })
  lastDonationResetAt!: Date | null;

  @CreateDateColumn()
  joinedAt!: Date;

  @Column({ type: "datetime", nullable: true })
  lastActiveAt!: Date | null;
}
