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

@Entity({ name: "clan_join_requests" })
export class ClanJoinRequest {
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

  @Column({ type: "varchar", length: 128, nullable: true })
  message!: string | null;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
