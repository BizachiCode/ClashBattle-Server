import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToOne,
  JoinColumn,
  CreateDateColumn,
  RelationId,
  Index,
} from "typeorm";
import { User } from "./User.js";

@Entity({ name: "player_profiles" })
export class PlayerProfile {
  @PrimaryGeneratedColumn()
  id!: number;

  @OneToOne(() => User, (user) => user.profile, { onDelete: "CASCADE" })
  @JoinColumn()
  user!: User;

  /** See {@link PlayerUnit.userId} - exposes the FK so the presence
   * subscriber can always resolve the owner. */
  @RelationId((p: PlayerProfile) => p.user)
  userId!: number;

  @Column({ type: "varchar", length: 32, unique: true })
  nickname!: string;

  // Friend search matches name prefixes (LIKE 'abc%' can use this index).
  @Index("IDX_player_profiles_display_name")
  @Column({ type: "varchar", length: 32 })
  displayName!: string;

  @Column({ type: "int", default: 1 })
  level!: number;

  @Column({ type: "int", default: 0 })
  exp!: number;

  @Column({ type: "varchar", length: 32, nullable: true })
  clanName!: string | null;

  @Column({ type: "varchar", length: 16, nullable: true })
  clanTag!: string | null;

  /** When the player last left a clan on their own (ClanSettings.rejoinCooldownSeconds). */
  @Column({ type: "datetime", nullable: true })
  lastLeftClanAt!: Date | null;

  /**
   * When the player's presence socket last connected or closed ("last seen"
   * of offline friends). Written with a listener-free UPDATE, so it never
   * triggers the presence profile push.
   */
  @Column({ type: "datetime", nullable: true })
  lastSeenAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;
}
