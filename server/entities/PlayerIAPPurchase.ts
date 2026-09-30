import {
  Entity,
  PrimaryGeneratedColumn,
  ManyToOne,
  Column,
  CreateDateColumn,
  Index,
} from "typeorm";
import { User } from "./User.js";

/**
 * Records a validated real-money IAP purchase.
 * Used for idempotency (preventing double-fulfillment), auditing, and refund tracking.
 */
@Entity({ name: "player_iap_purchases" })
@Index(["platform", "transactionId"], { unique: true })
@Index(["user", "createdAt"])
export class PlayerIAPPurchase {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  user!: User;

  /** IAP platform: "google" | "apple" | "stripe". */
  @Column({ type: "varchar", length: 32 })
  platform!: string;

  /** Store product ID (e.g. "com.bizachi.clash.gems_500"). */
  @Column({ type: "varchar", length: 255 })
  productId!: string;

  /** Unique transaction/order ID from the store. Used for idempotency. */
  @Column({ type: "varchar", length: 512 })
  transactionId!: string;

  /** Raw receipt data or token sent by the client (for audit/dispute resolution). */
  @Column({ type: "longtext", nullable: true })
  receiptData!: string | null;

  /** JSON-serialized list of granted items (for audit). */
  @Column({ type: "longtext", nullable: true })
  grantedItemsJson!: string | null;

  /** Whether the purchase has been fulfilled (rewards granted). */
  @Column({ type: "boolean", default: false })
  fulfilled!: boolean;

  /** Whether the purchase was refunded. */
  @Column({ type: "boolean", default: false })
  refunded!: boolean;

  /** ISO timestamp of the purchase as reported by the store. */
  @Column({ type: "varchar", length: 64, nullable: true })
  storePurchasedAt!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
