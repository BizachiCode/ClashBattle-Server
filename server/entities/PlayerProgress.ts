import {
  Entity,
  PrimaryGeneratedColumn,
  OneToOne,
  JoinColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  RelationId,
  Index,
} from "typeorm";
import { User } from "./User.js";

@Entity({ name: "player_progress" })
export class PlayerProgress {
  @PrimaryGeneratedColumn()
  id!: number;

  @OneToOne(() => User, (user) => user.progress, { onDelete: "CASCADE" })
  @JoinColumn()
  user!: User;

  /** See {@link PlayerUnit.userId} - exposes the FK so the presence
   * subscriber can always resolve the owner. */
  @RelationId((p: PlayerProgress) => p.user)
  userId!: number;

  // Leaderboard order and rank lookups.
  @Index("IDX_player_progress_trophies")
  @Column({ type: "int", default: 0 })
  trophies!: number;

  @Column({ type: "int", default: 0 })
  bestTrophies!: number;

  @Column({ type: "int", default: 0 })
  wins!: number;

  @Column({ type: "int", default: 0 })
  losses!: number;

  @Column({ type: "int", default: 0 })
  threeCrownWins!: number;

  @Column({ type: "int", default: 0 })
  winStreak!: number;

  @Column({ type: "int", default: 0 })
  bestWinStreak!: number;

  @Column({ type: "longtext", nullable: true })
  battlePassStateJson!: string | null;

  @Column({ type: "longtext", nullable: true })
  trophyRoadStateJson!: string | null;

  @Column({ type: "longtext", nullable: true })
  chestSlotStateJson!: string | null;

  @Column({ type: "longtext", nullable: true })
  victoryGoldStateJson!: string | null;

  /** Today's daily shop rotation (unit ids per section), see DailyShopRotationService. */
  @Column({ type: "longtext", nullable: true })
  dailyShopStateJson!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
