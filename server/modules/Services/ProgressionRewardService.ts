import { Repository } from "typeorm";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { CurrencyStore } from "../Store/CurrencyStore.js";
import { MonetizationService } from "./MonetizationService.js";
import { UnitService } from "./UnitService.js";
import { LootboxService } from "./LootboxService.js";
import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";
import { CurrencyBalanceDto } from "../DTOs/CurrencyDTO.js";
import { UnitDto } from "../DTOs/UnitDTO.js";

export interface ProgressionRewardConfig {
  rewardType: string;
  itemId: string;
  amount: number;
}

export interface ProgressionGrantedRewardDTO {
  rewardType: string;
  itemId: string;
  amount: number;
}

export interface ProgressionRewardGrantResult {
  grantedRewards: ProgressionGrantedRewardDTO[];
  lootboxRolls: LootboxRollResultDTO[];
}

/** Absolute balances of what a claim touched (currencies and unit copies). */
export interface RewardBalancesSnapshot {
  balances: CurrencyBalanceDto[];
  units: UnitDto[];
}

/**
 * Reads, inside the claim's transaction, the final balance of every currency and
 * unit a claim granted (directly or through chest rolls). The client sets these
 * absolute values instead of adding the granted amounts, so it can't count a
 * reward twice when the presence push for the same change arrives first.
 */
export async function snapshotRewardBalances(
  monetization: MonetizationService,
  unitService: UnitService,
  userId: number,
  granted: { rewardType?: string; itemId?: string }[] | null | undefined,
  rolls: LootboxRollResultDTO[] | null | undefined,
): Promise<RewardBalancesSnapshot> {
  const currencyIds = new Set<string>();
  const unitIds = new Set<string>();
  const kind = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

  for (const reward of granted ?? []) {
    if (!reward?.itemId) continue;
    if (kind(reward.rewardType) === "currency") currencyIds.add(reward.itemId);
    else if (kind(reward.rewardType) === "unitcopies") unitIds.add(reward.itemId);
  }
  for (const roll of rolls ?? []) {
    for (const reward of roll?.rewards ?? []) {
      if (kind(reward?.rewardType) === "currency" && reward.currencyId) currencyIds.add(reward.currencyId);
      else if (kind(reward?.rewardType) === "unitcopies" && reward.unitId) unitIds.add(reward.unitId);
    }
  }

  const balances: CurrencyBalanceDto[] = [];
  for (const currencyId of currencyIds) {
    balances.push(await monetization.getBalance(userId, currencyId));
  }

  const units = unitIds.size > 0
    ? (await unitService.getUnits(userId)).filter((unit) => unitIds.has(unit.unitId))
    : [];

  return { balances, units };
}

export class ProgressionRewardService {
  private readonly monetization: MonetizationService;
  private readonly unitService: UnitService;
  private readonly lootboxService: LootboxService;

  constructor(
    private readonly currencyRepo: Repository<PlayerCurrency>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>,
  ) {
    this.monetization = new MonetizationService(currencyRepo);
    this.unitService = new UnitService(unitRepo, currencyRepo);
    this.lootboxService = new LootboxService();
  }

  /** See {@link snapshotRewardBalances}. */
  snapshotBalances(
    userId: number,
    granted: ProgressionGrantedRewardDTO[],
    rolls: LootboxRollResultDTO[],
  ): Promise<RewardBalancesSnapshot> {
    return snapshotRewardBalances(this.monetization, this.unitService, userId, granted, rolls);
  }

  async grantConfiguredRewards(
    userId: number,
    rewards: ProgressionRewardConfig[] | null | undefined,
    source: string,
  ): Promise<ProgressionRewardGrantResult> {
    const rewardList = Array.isArray(rewards) ? rewards : [];
    const grantedRewards: ProgressionGrantedRewardDTO[] = [];
    const lootboxRolls: LootboxRollResultDTO[] = [];

    for (const reward of rewardList) {
      const amount = Math.max(0, Math.floor(Number(reward?.amount ?? 0)));
      if (amount <= 0) {
        continue;
      }

      const rewardType = this.normalizeNonEmpty(reward?.rewardType);
      const itemId = this.normalizeNonEmpty(reward?.itemId);
      if (!rewardType || !itemId) {
        throw new Error("INVALID_REWARD_ID");
      }

      if (this.isCurrencyReward(rewardType)) {
        if (!CurrencyStore.findById(itemId)) {
          throw new Error("INVALID_REWARD_CURRENCY");
        }

        await this.monetization.addCurrency(userId, itemId, amount);
        grantedRewards.push({
          rewardType: "Currency",
          itemId,
          amount,
        });
        continue;
      }

      if (this.isUnitCopiesReward(rewardType)) {
        await this.unitService.addCopies(userId, itemId, amount);
        grantedRewards.push({
          rewardType: "UnitCopies",
          itemId,
          amount,
        });
        continue;
      }

      if (!this.isLootboxReward(rewardType)) {
        throw new Error("UNSUPPORTED_REWARD_TYPE");
      }

      for (let i = 0; i < amount; i += 1) {
        const roll = await this.openLootboxAndGrant(userId, itemId, source);
        lootboxRolls.push(roll);
      }
    }

    return {
      grantedRewards,
      lootboxRolls,
    };
  }

  async openLootboxAndGrant(
    userId: number,
    lootboxId: string,
    source: string,
  ): Promise<LootboxRollResultDTO> {
    const normalizedLootboxId = this.normalizeNonEmpty(lootboxId);
    if (!normalizedLootboxId) {
      throw new Error("INVALID_LOOTBOX_ID");
    }

    const roll = this.lootboxService.roll(
      normalizedLootboxId,
      LootboxService.createRandomSeed(),
    );

    await this.applyLootboxRollRewards(userId, roll);

    const log = this.lootboxLogRepo.create({
      user: { id: userId } as any,
      lootboxId: roll.lootboxId,
      seed: roll.seed,
      rewardsJson: JSON.stringify(roll.rewards ?? []),
      source: this.normalizeNonEmpty(source, "PROGRESSION"),
    });
    await this.lootboxLogRepo.save(log);

    return roll;
  }

  async grantCurrency(
    userId: number,
    currencyId: string,
    amount: number,
  ): Promise<number> {
    if (!CurrencyStore.findById(currencyId)) {
      throw new Error("INVALID_REWARD_CURRENCY");
    }

    const balance = await this.monetization.addCurrency(userId, currencyId, amount);
    return balance.amount;
  }

  private async applyLootboxRollRewards(
    userId: number,
    roll: LootboxRollResultDTO,
  ): Promise<void> {
    const rewards = Array.isArray(roll?.rewards) ? roll.rewards : [];
    for (const reward of rewards) {
      const amount = Math.max(0, Math.floor(Number(reward?.amount ?? 0)));
      if (amount <= 0) {
        continue;
      }

      const rewardType = this.normalizeNonEmpty(reward?.rewardType);
      if (this.isCurrencyReward(rewardType)) {
        const currencyId = this.normalizeNonEmpty(reward?.currencyId);
        if (!currencyId || !CurrencyStore.findById(currencyId)) {
          throw new Error("INVALID_LOOTBOX_CURRENCY");
        }

        await this.monetization.addCurrency(userId, currencyId, amount);
        continue;
      }

      if (this.isUnitCopiesReward(rewardType)) {
        const unitId = this.normalizeNonEmpty(reward?.unitId);
        if (!unitId) {
          throw new Error("INVALID_LOOTBOX_UNIT");
        }

        await this.unitService.addCopies(userId, unitId, amount);
        continue;
      }

      throw new Error("UNSUPPORTED_LOOTBOX_REWARD_TYPE");
    }
  }

  private isCurrencyReward(rewardType: string): boolean {
    return rewardType.trim().toLowerCase() === "currency";
  }

  private isUnitCopiesReward(rewardType: string): boolean {
    return rewardType.trim().toLowerCase() === "unitcopies";
  }

  private isLootboxReward(rewardType: string): boolean {
    return rewardType.trim().toLowerCase() === "lootbox";
  }

  private normalizeNonEmpty(value: unknown, fallback = ""): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed.length > 0 ? trimmed : fallback;
  }
}
