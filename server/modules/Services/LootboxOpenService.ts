import { Repository } from "typeorm";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";

import { UnitService } from "./UnitService.js";
import { MonetizationService } from "./MonetizationService.js";
import { LootboxService } from "./LootboxService.js";
import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";
import { getPresenceNotifyService } from "./PresenceNotifyService.js";

/**
 * LootboxOpenService:
 * - Rolls lootboxes using LootboxService (seeded RNG)
 * - Applies rewards to PlayerUnit / PlayerCurrency
 * - Persists an audit log entry for rollback and fraud analysis.
 */
export class LootboxOpenService {
  private readonly unitService: UnitService;
  private readonly monetization: MonetizationService;
  private readonly lootbox: LootboxService;

  constructor(
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly currencyRepo: Repository<PlayerCurrency>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>
  ) {
    this.unitService = new UnitService(unitRepo, currencyRepo);
    this.monetization = new MonetizationService(currencyRepo);
    this.lootbox = new LootboxService();
  }

  /**
   * Test-only open:
   * - Rolls the lootbox with a random seed
   * - Applies rewards to the user's account
   * - Saves an audit log with source = "TEST_ROUTE"
   */
  async openTestLootbox(
    userId: number,
    lootboxId: string
  ): Promise<LootboxRollResultDTO> {
    if (!lootboxId || !lootboxId.trim()) {
      throw new Error("INVALID_LOOTBOX_ID");
    }

    const seed = LootboxService.createRandomSeed();
    const roll = this.lootbox.roll(lootboxId.trim(), seed);

    // Apply rewards
    for (const reward of roll.rewards) {
      if (reward.amount <= 0) {
        continue;
      }

      if (
        reward.rewardType === "UnitCopies" &&
        reward.unitId &&
        reward.unitId.trim().length > 0
      ) {
        await this.unitService.addCopies(
          userId,
          reward.unitId.trim(),
          reward.amount
        );
      } else if (
        reward.rewardType === "Currency" &&
        reward.currencyId &&
        reward.currencyId.trim().length > 0
      ) {
        await this.grantCurrencyInternal(
          userId,
          reward.currencyId.trim(),
          reward.amount
        );
      }
    }

    // Persist audit log
    const log = this.lootboxLogRepo.create({
      user: { id: userId } as any,
      lootboxId: roll.lootboxId,
      seed: roll.seed,
      rewardsJson: JSON.stringify(roll.rewards),
      source: "TEST_ROUTE",
    });

    await this.lootboxLogRepo.save(log);

    return roll;
  }

   /**
   * Grants currency using MonetizationService.grantCurrency when available.
   * Falls back to a simple PlayerCurrency increment using the repository.
   */
  private async grantCurrencyInternal(
    userId: number,
    currencyId: string,
    amount: number
  ): Promise<void> {
    if (amount <= 0) {
      return;
    }

    // Preferred path: use MonetizationService if it exposes grantCurrency
    const monetizationAny = this.monetization as any;
    if (typeof monetizationAny.grantCurrency === "function") {
      await monetizationAny.grantCurrency(userId, currencyId, amount);
      return;
    }

    // Fallback: direct repository update (PlayerCurrency amount is stored as string).
    // We always go through MonetizationService.addCurrency above when it's
    // wired, which already triggers a presence push - this branch only
    // runs when the service variant lacks grantCurrency. We push manually
    // here too so the client cache stays in sync.
    let entry: PlayerCurrency | null = await this.currencyRepo.findOne({
      where: { user: { id: userId }, currencyId },
    });

    if (!entry) {
      entry = this.currencyRepo.create({
        user: { id: userId } as any,
        currencyId,
        amount: "0",
      });
    } else {
      // findOne without relations leaves `user` undefined, which would
      // make the PlayerCurrencySubscriber bail out (no userId to push
      // to). Re-attach the shorthand so the subscriber can resolve.
      entry.user = { id: userId } as any;
    }

    const currentAmount = BigInt(entry.amount ?? "0");
    const delta = BigInt(amount);
    const finalAmount = currentAmount + delta;
    entry.amount = finalAmount.toString();

    await this.currencyRepo.save(entry);

    // Defensive - the subscriber should also fire from save() above, but
    // emitting here too is cheap and avoids a silent stale-cache bug if
    // someone refactors the subscriber later.
    const clamped =
      finalAmount > BigInt(Number.MAX_SAFE_INTEGER)
        ? Number.MAX_SAFE_INTEGER
        : Number(finalAmount);
    getPresenceNotifyService()
      .pushCurrency(userId, currencyId, clamped)
      .catch(() => undefined);
  }
}
