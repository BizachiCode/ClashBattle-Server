import { Repository } from "typeorm";

import { User } from "../../entities/User.js";
import { PlayerIAPPurchase } from "../../entities/PlayerIAPPurchase.js";

import { MonetizationService } from "./MonetizationService.js";
import { LootboxService } from "./LootboxService.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";

import { getPayDriverRegistry } from "../IAP/PayDriverRegistry.js";
import { IAPProductStore } from "../Store/IAPProductStore.js";
import {
  IAPValidationRequest,
  IAPPurchaseResultDTO,
  IAPGrantedItem,
  IAPRewardDefinition,
} from "../IAP/IAPTypes.js";

/**
 * Server-authoritative IAP validation and fulfillment service.
 *
 * Flow:
 * 1. Client completes a purchase on the store (Google/Apple/Stripe)
 * 2. Client sends receipt/token to POST /player/iap/validate
 * 3. This service:
 *    a) Validates the receipt with the appropriate PayDriver
 *    b) Checks for duplicate transactions (idempotency)
 *    c) Looks up the product definition to determine rewards
 *    d) Grants rewards (currencies, lootboxes, unit copies)
 *    e) Records the purchase in PlayerIAPPurchase
 *    f) Returns granted items to the client
 */
export class IAPValidationService {
  private monetization: MonetizationService;
  private lootboxService: LootboxService;

  constructor(
    private readonly userRepo: Repository<User>,
    private readonly iapPurchaseRepo: Repository<PlayerIAPPurchase>,
    private readonly currencyRepo: Repository<PlayerCurrency>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>,
  ) {
    this.monetization = new MonetizationService(currencyRepo);
    this.lootboxService = new LootboxService();
  }

  /**
   * Validates an IAP receipt and fulfills the purchase if valid.
   * Runs in a DB transaction to prevent double-fulfillment.
   */
  async validateAndFulfill(
    userId: number,
    request: IAPValidationRequest,
  ): Promise<IAPPurchaseResultDTO> {
    return this.userRepo.manager.transaction(async (txManager) => {
      const txService = new IAPValidationService(
        txManager.getRepository(User),
        txManager.getRepository(PlayerIAPPurchase),
        txManager.getRepository(PlayerCurrency),
        txManager.getRepository(PlayerUnit),
        txManager.getRepository(PlayerLootboxLog),
      );

      return txService.validateAndFulfillInternal(userId, request);
    });
  }

  private async validateAndFulfillInternal(
    userId: number,
    request: IAPValidationRequest,
  ): Promise<IAPPurchaseResultDTO> {
    // 1. Lock user row to prevent race conditions
    const user = await this.userRepo.findOne({
      where: { id: userId },
      lock: { mode: "pessimistic_write" },
    });
    if (!user) {
      throw new Error("USER_NOT_FOUND");
    }

    // 2. Validate the receipt with the appropriate PayDriver
    const registry = getPayDriverRegistry();
    const driver = registry.getDriver(request.platform);
    if (!driver) {
      throw new Error("IAP_PLATFORM_NOT_SUPPORTED");
    }

    const validation = await driver.validate(request);
    if (!validation.valid) {
      throw new Error(
        validation.errorCode ?? "IAP_VALIDATION_FAILED",
      );
    }

    // 3. Check for duplicate transaction (idempotency)
    const existing = await this.iapPurchaseRepo.findOne({
      where: {
        platform: request.platform,
        transactionId: validation.transactionId,
      },
    });

    if (existing) {
      if (existing.fulfilled) {
        // Already fulfilled - return the same result (idempotent)
        const existingItems: IAPGrantedItem[] = existing.grantedItemsJson
          ? JSON.parse(existing.grantedItemsJson)
          : [];

        return {
          transactionId: existing.transactionId,
          productId: existing.productId,
          platform: request.platform,
          grantedItems: existingItems,
        };
      }
      // Exists but not fulfilled - continue to fulfill
    }

    // 4. Look up product definition
    const product = IAPProductStore.getProduct(request.productId);
    if (!product) {
      throw new Error("IAP_PRODUCT_NOT_FOUND");
    }

    // 5. Grant rewards
    const grantedItems = await this.grantRewards(userId, product.rewards);

    // 6. Record purchase
    if (existing) {
      existing.fulfilled = true;
      existing.grantedItemsJson = JSON.stringify(grantedItems);
      await this.iapPurchaseRepo.save(existing);
    } else {
      const record = this.iapPurchaseRepo.create({
        user: { id: userId } as any,
        platform: request.platform,
        productId: request.productId,
        transactionId: validation.transactionId,
        receiptData: request.receiptData,
        grantedItemsJson: JSON.stringify(grantedItems),
        fulfilled: true,
        refunded: false,
        storePurchasedAt: validation.purchasedAt ?? null,
      });
      await this.iapPurchaseRepo.save(record);
    }

    // 7. Acknowledge purchase on the store (Google Play requires this)
    if (driver.acknowledge) {
      try {
        await driver.acknowledge(validation.transactionId, request.receiptData);
      } catch (err) {
        // Non-fatal - log but don't fail the purchase
        console.error(
          `[IAPValidationService] Failed to acknowledge ${request.platform} purchase:`,
          err,
        );
      }
    }

    return {
      transactionId: validation.transactionId,
      productId: request.productId,
      platform: request.platform,
      grantedItems,
    };
  }

  private async grantRewards(
    userId: number,
    rewards: IAPRewardDefinition[],
  ): Promise<IAPGrantedItem[]> {
    const granted: IAPGrantedItem[] = [];

    for (const reward of rewards) {
      switch (reward.type) {
        case "currency": {
          const balance = await this.monetization.addCurrency(
            userId,
            reward.id,
            reward.amount,
          );
          granted.push({
            type: "currency",
            id: reward.id,
            amount: reward.amount,
            newBalance: balance.amount,
          });
          break;
        }

        case "lootbox": {
          const lootboxRolls = [];
          for (let i = 0; i < reward.amount; i++) {
            const roll = this.lootboxService.roll(reward.id);
            lootboxRolls.push(roll);

            // Apply lootbox rewards
            for (const r of roll.rewards) {
              if (r.rewardType === "Currency" && r.currencyId) {
                await this.monetization.addCurrency(userId, r.currencyId, r.amount);
              } else if (r.rewardType === "UnitCopies" && r.unitId) {
                await this.addCardCopies(userId, r.unitId, r.amount);
              }
            }

            // Log lootbox opening
            const log = this.lootboxLogRepo.create({
              user: { id: userId } as any,
              lootboxId: roll.lootboxId,
              seed: roll.seed,
              source: "IAP",
              rewardsJson: JSON.stringify(roll.rewards),
            });
            await this.lootboxLogRepo.save(log);
          }

          granted.push({
            type: "lootbox",
            id: reward.id,
            amount: reward.amount,
            lootboxRolls,
          });
          break;
        }

        case "unit_copies": {
          const totalCopies = await this.addCardCopies(userId, reward.id, reward.amount);
          granted.push({
            type: "unit_copies",
            id: reward.id,
            amount: reward.amount,
            totalCopies,
          });
          break;
        }
      }
    }

    return granted;
  }

  private async addCardCopies(
    userId: number,
    unitId: string,
    amount: number,
  ): Promise<number> {
    if (amount <= 0) {
      const existing = await this.unitRepo.findOne({ where: { user: { id: userId } as any, unitId } });
      return existing?.copies ?? 0;
    }

    let entry = await this.unitRepo.findOne({
      where: { user: { id: userId } as any, unitId },
    });

    if (!entry) {
      entry = this.unitRepo.create({
        user: { id: userId } as any,
        unitId,
        level: 1,
        copies: amount,
      });
    } else {
      entry.copies = (entry.copies ?? 0) + amount;
    }

    await this.unitRepo.save(entry);
    return entry.copies ?? 0;
  }
}
