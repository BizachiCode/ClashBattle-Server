import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  OneToOne,
  OneToMany,
} from "typeorm";
import { PlayerCurrency } from "./PlayerCurrency.js";
import { PlayerUnit } from "./PlayerUnit.js";
import { PlayerDeck } from "./PlayerDeck.js";
import { PlayerProgress } from "./PlayerProgress.js";
import { PlayerProfile } from "./PlayerProfile.js";

@Entity({ name: "users" })
export class User {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 190, unique: true })
  email!: string;

  @Column({ type: "varchar", length: 255 })
  passwordHash!: string;

  @Column({ type: "tinyint", width: 1, default: 0 })
  isGuest!: boolean;

  /**
   * Stable identifier the client sends on first guest login. The server
   * reuses the same {@link User} row on subsequent guest logins from the
   * same device, so reconnects / token expirations don't spawn a fresh
   * account and wipe progress. Null for registered accounts.
   */
  @Column({ type: "varchar", length: 64, nullable: true, unique: true })
  guestDeviceId!: string | null;

  @Column({ type: "tinyint", width: 1, default: 0 })
  isBanned!: boolean;

  @Column({ type: "datetime", nullable: true })
  bannedUntil!: Date | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  banReason!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @OneToOne(() => PlayerProfile, (profile) => profile.user)
  profile!: PlayerProfile;

  @OneToMany(() => PlayerCurrency, (c) => c.user)
  currencies!: PlayerCurrency[];

  @OneToMany(() => PlayerUnit, (u) => u.user)
  units!: PlayerUnit[];

  @OneToMany(() => PlayerDeck, (d) => d.user)
  decks!: PlayerDeck[];

  @OneToOne(() => PlayerProgress, (p) => p.user)
  progress!: PlayerProgress;
}
