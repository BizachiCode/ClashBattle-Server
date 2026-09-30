import {
  Entity,
  PrimaryGeneratedColumn,
  OneToOne,
  JoinColumn,
  Column,
  UpdateDateColumn,
} from "typeorm";
import { User } from "./User.js";

/**
 * Battle quick-emote loadout owned by a single user. The order of
 * `emojiIds` is preserved exactly as the player arranged them in the UI;
 * empty/duplicate entries are filtered out on the service layer.
 *
 * One row per user (OneToOne). The list lives in a single `simple-json`
 * column to keep the schema flat and to avoid a join just to render the
 * battle wheel.
 */
@Entity({ name: "player_emoji_loadouts" })
export class PlayerEmojiLoadout {
  @PrimaryGeneratedColumn()
  id!: number;

  @OneToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn()
  user!: User;

  @Column({ type: "simple-json" })
  emojiIds!: string[];

  @UpdateDateColumn()
  updatedAt!: Date;
}
