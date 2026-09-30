import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Index,
} from "typeorm";
import { Clan } from "./Clan.js";
import { User } from "./User.js";

@Entity({ name: "clan_donation_requests" })
export class ClanDonationRequest {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index()
  @ManyToOne(() => Clan, { onDelete: "CASCADE" })
  @JoinColumn()
  clan!: Clan;

  @Index()
  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn()
  user!: User;

  @Column({ type: "varchar", length: 64 })
  unitId!: string;

  @Column({ type: "int" })
  amountRequested!: number;

  @Column({ type: "int", default: 0 })
  amountReceived!: number;

  @Column({ type: "tinyint", width: 1, default: 0 })
  fulfilled!: boolean;

  @CreateDateColumn()
  createdAt!: Date;
}
