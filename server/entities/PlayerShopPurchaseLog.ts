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
 * Logs a single shop purchase performed by a player.
 * Used to enforce per-offer purchase limits and for analytics.
 */
@Entity({ name: "player_shop_purchases" })
@Index(["user", "createdAt"])
export class PlayerShopPurchaseLog {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  user!: User;

  /** Section where this offer was purchased (e.g. "daily_shop"). */
  @Column({ type: "varchar", length: 64 })
  sectionId!: string;

  /** Offer type: "Card" | "Lootbox" | "CurrencyPack". */
  @Column({ type: "varchar", length: 32 })
  offerType!: string;

  /** Unit id for card offers (nullable for other types). */
  @Column({ type: "varchar", length: 128, nullable: true })
  unitId!: string | null;

  /** Lootbox id for lootbox offers (nullable for other types). */
  @Column({ type: "varchar", length: 128, nullable: true })
  lootboxId!: string | null;

  /** Currency id for currency pack offers (nullable for other types). */
  @Column({ type: "varchar", length: 128, nullable: true })
  currencyId!: string | null;

  /** Amount of the currency pack (when offerType is CurrencyPack). */
  @Column({ type: "int", nullable: true })
  packAmount!: number | null;

  /** Currency id used to pay (soft/premium). Null for real-money purchases. */
  @Column({ type: "varchar", length: 128, nullable: true })
  priceCurrencyId!: string | null;

  /** Amount of currency spent for this purchase (0 for real-money-only). */
  @Column({ type: "int", default: 0 })
  priceAmount!: number;

  /** Real-money product id when applicable (IAP product). */
  @Column({ type: "varchar", length: 255, nullable: true })
  realMoneyProductId!: string | null;

  /**
   * Optional JSON context for debugging:
   * can store serialized offer snapshot, client-side ids, etc.
   */
  @Column({ type: "longtext", nullable: true })
  contextJson!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
