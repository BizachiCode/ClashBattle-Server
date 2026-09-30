import { Repository } from "typeorm";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { CurrencyBalanceDto } from "../DTOs/CurrencyDTO.js";
import { getPresenceNotifyService } from "./PresenceNotifyService.js";


/**
 * Centralizes currency operations and validation against the database.
 * Handles balance reads, grants and spends, always persisting changes.
 *
 * <p>Currency writes go through an atomic <code>UPDATE … WHERE
 * amount &gt;= cost</code> via QueryBuilder so concurrent spends can't
 * over-debit the same row. The trade-off is that QueryBuilder updates
 * do NOT fire TypeORM EntitySubscribers - meaning the
 * <code>PlayerCurrencySubscriber</code> would never see these changes
 * and the presence room would never push the new balance to the
 * client. To keep the client cache in sync, every successful mutation
 * here calls <code>PresenceNotifyService.pushCurrency</code> explicitly
 * (fire-and-forget - the push must not delay the HTTP response and an
 * offline player has nothing to push to anyway).</p>
 */
export class MonetizationService {
  constructor(private readonly currencyRepo: Repository<PlayerCurrency>) {}

  /**
   * Dispatches a currency update to the player's presence socket if
   * one is connected. The call is intentionally fire-and-forget - see
   * the class-level comment for why.
   */
  private notifyClient(userId: number, currencyId: string, amount: number): void {
    getPresenceNotifyService()
      .pushCurrency(userId, currencyId, amount)
      .catch(() => undefined);
  }

  // ----------------------------------------------------
  // Public API
  // ----------------------------------------------------

  /** Returns current balance for a given currency, creating the row if missing. */
  async getBalance(userId: number, currencyId: string): Promise<CurrencyBalanceDto> {
    await this.ensureCurrencyRowExists(userId, currencyId);
    const entry = await this.getCurrencyRowOrFail(userId, currencyId);
    return {
      currencyId,
      amount: this.parseAmount(entry.amount),
    };
  }

  /**
   * Grants positive amount of currency to the player.
   *
   * @param opts.skipNotify
   *   Suppresses the presence-room push for this call. Used by batch
   *   flows (shop purchase, lootbox open) that prefer to emit ONE
   *   consolidated push at the end instead of one per mutation - 
   *   otherwise the per-step pushes can race the HTTP response and
   *   briefly flash an intermediate (e.g. post-spend, pre-reward)
   *   value on the client.
   */
  async addCurrency(
    userId: number,
    currencyId: string,
    amount: number,
    opts?: { skipNotify?: boolean },
  ): Promise<CurrencyBalanceDto> {
    const safeAmount = this.normalizePositiveInteger(amount);
    await this.ensureCurrencyRowExists(userId, currencyId);

    await this.currencyRepo
      .createQueryBuilder()
      .update(PlayerCurrency)
      .set({ amount: () => `CAST(amount AS SIGNED) + ${safeAmount}` })
      .where("userId = :userId", { userId })
      .andWhere("currencyId = :currencyId", { currencyId })
      .execute();

    const entry = await this.getCurrencyRowOrFail(userId, currencyId);
    const newAmount = this.parseAmount(entry.amount);

    if (!opts?.skipNotify) {
      this.notifyClient(userId, currencyId, newAmount);
    }

    return {
      currencyId,
      amount: newAmount,
    };
  }

  /**
   * Spends currency from the player.
   * Throws NOT_ENOUGH_CURRENCY if balance is insufficient.
   *
   * @param opts.skipNotify
   *   See {@link addCurrency} for rationale. Same flag - when called
   *   inside a batch flow that pushes a single consolidated update
   *   afterwards, suppress the intermediate push to avoid client-side
   *   value flashing.
   */
  async spendCurrency(
    userId: number,
    currencyId: string,
    cost: number,
    opts?: { skipNotify?: boolean },
  ): Promise<CurrencyBalanceDto> {
    if (cost <= 0) {
      return this.getBalance(userId, currencyId);
    }

    const safeCost = Math.max(1, Math.floor(cost));
    await this.ensureCurrencyRowExists(userId, currencyId);

    const spent = await this.currencyRepo
      .createQueryBuilder()
      .update(PlayerCurrency)
      .set({ amount: () => `CAST(amount AS SIGNED) - ${safeCost}` })
      .where("userId = :userId", { userId })
      .andWhere("currencyId = :currencyId", { currencyId })
      .andWhere("CAST(amount AS SIGNED) >= :cost", { cost: safeCost })
      .execute();

    if (!spent.affected || spent.affected <= 0) {
      throw new Error("NOT_ENOUGH_CURRENCY");
    }

    const entry = await this.getCurrencyRowOrFail(userId, currencyId);
    const newAmount = this.parseAmount(entry.amount);

    if (!opts?.skipNotify) {
      this.notifyClient(userId, currencyId, newAmount);
    }

    return {
      currencyId,
      amount: newAmount,
    };
  }

  /** Returns true if the player has at least the given amount of the currency. */
  async hasEnoughCurrency(
    userId: number,
    currencyId: string,
    cost: number
  ): Promise<boolean> {
    if (cost <= 0) return true;

    const entry = await this.currencyRepo.findOne({
      where: { user: { id: userId }, currencyId },
    });

    if (!entry) {
      return false;
    }

    const current = this.parseAmount(entry.amount);
    return current >= cost;
  }

  // ----------------------------------------------------
  // Internal helpers
  // ----------------------------------------------------

  private normalizePositiveInteger(amount: number): number {
    const safeAmount = Math.floor(amount);
    if (!Number.isFinite(safeAmount) || safeAmount <= 0) {
      throw new Error("INVALID_AMOUNT");
    }
    return safeAmount;
  }

  private async ensureCurrencyRowExists(
    userId: number,
    currencyId: string
  ): Promise<void> {
    await this.currencyRepo
      .createQueryBuilder()
      .insert()
      .into(PlayerCurrency)
      .values({
        user: { id: userId } as any,
        currencyId,
        amount: "0",
      })
      .updateEntity(false)
      // The insert-or-ignore must not reach PlayerCurrencySubscriber: it would push
      // amount "0" to the client even when the row already exists (the real balance
      // is pushed explicitly after each mutation).
      .callListeners(false)
      .orIgnore()
      .execute();
  }

  private async getCurrencyRowOrFail(
    userId: number,
    currencyId: string
  ): Promise<PlayerCurrency> {
    const entry = await this.currencyRepo.findOne({
      where: { user: { id: userId }, currencyId },
    });
    if (!entry) {
      throw new Error("CURRENCY_ROW_NOT_FOUND");
    }
    return entry;
  }

  /** Parses bigint-as-string into a clamped integer number. */
  private parseAmount(value: string | null | undefined): number {
    if (!value) return 0;

    try {
      const parsed = BigInt(value);
      if (parsed <= 0n) return 0;
      if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
        return Number.MAX_SAFE_INTEGER;
      }
      return Number(parsed);
    } catch {
      return 0;
    }
  }
}
