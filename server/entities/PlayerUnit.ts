import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  RelationId,
} from "typeorm";
import { User } from "./User.js";

@Entity({ name: "player_units" })
@Index(["user", "unitId"], { unique: true })
export class PlayerUnit {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, (user) => user.units, { onDelete: "CASCADE" })
  user!: User;

  /**
   * Auto-populated mirror of the {@link user} FK column. Exposes the
   * userId on the entity even when callers load PlayerUnit without
   * requesting the `user` relation (which is most service code, for
   * performance). Without this, {@link PlayerUnitSubscriber} can't
   * resolve the userId after a save() and silently skips the presence
   * push, leaving the client's schema stuck on stale data - which then
   * overwrites the local `PlayerSave` next time any unrelated field
   * (currency, profile) syncs.
   */
  @RelationId((unit: PlayerUnit) => unit.user)
  userId!: number;

  @Column({ type: "varchar", length: 128 })
  unitId!: string;

  @Column({ type: "int", default: 1 })
  level!: number;

  @Column({ type: "int", default: 0 })
  copies!: number;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
