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

@Entity({ name: "player_currencies" })
@Index(["user", "currencyId"], { unique: true })
export class PlayerCurrency {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, (user) => user.currencies, { onDelete: "CASCADE" })
  user!: User;

  /** See {@link PlayerUnit.userId} - same defensive @RelationId so the
   * presence-push subscriber can always resolve the owner without
   * having to load the `user` relation at every callsite. */
  @RelationId((cur: PlayerCurrency) => cur.user)
  userId!: number;

  @Column({ type: "varchar", length: 64 })
  currencyId!: string;

  @Column({ type: "bigint", default: 0 })
  amount!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
