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

@Entity({ name: "clan_chat_messages" })
export class ClanChatMessage {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index()
  @ManyToOne(() => Clan, { onDelete: "CASCADE" })
  @JoinColumn()
  clan!: Clan;

  @Column({ type: "int", default: 0 })
  messageType!: number;

  @Column({ type: "varchar", length: 32, default: "" })
  senderName!: string;

  @Column({ type: "int", default: 0 })
  senderRole!: number;

  /** Author of a text/emoji message (0 for system lines); lets clients align their own messages. */
  @Column({ type: "int", default: 0 })
  senderUserId!: number;

  @Column({ type: "varchar", length: 512, nullable: true })
  content!: string | null;

  @Column({ type: "text", nullable: true })
  metadata!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
