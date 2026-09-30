import {
  Entity,
  PrimaryGeneratedColumn,
  ManyToOne,
  Column,
  CreateDateColumn,
  Index,
} from "typeorm";
import { User } from "./User.js";

@Entity({ name: "player_lootbox_logs" })
@Index(["user", "createdAt"])
export class PlayerLootboxLog {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  user!: User;

  @Column({ type: "varchar", length: 128 })
  lootboxId!: string;

  @Column({ type: "varchar", length: 255 })
  seed!: string;

  /** Source of the lootbox open (TEST_ROUTE, SHOP, BATTLEPASS, etc). */
  @Column({ type: "varchar", length: 64, default: "TEST_ROUTE" })
  source!: string;

  /**
   * JSON string storing the rewards array
   * (LootboxRewardResultDTO[] as JSON).
   */
  @Column({ type: "longtext" })
  rewardsJson!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
