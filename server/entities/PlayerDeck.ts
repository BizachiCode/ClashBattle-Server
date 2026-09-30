import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from "typeorm";
import { User } from "./User.js";

@Entity({ name: "player_decks" })
@Index(["user", "index"], { unique: true })
export class PlayerDeck {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, (user) => user.decks, { onDelete: "CASCADE" })
  user!: User;

  @Column({ type: "int" })
  index!: number;

  @Column({ type: "varchar", length: 64 })
  name!: string;

  @Column({ type: "simple-json" })
  cardIds!: string[];

  @Column({ type: "tinyint", width: 1, default: 0 })
  isActive!: boolean;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
