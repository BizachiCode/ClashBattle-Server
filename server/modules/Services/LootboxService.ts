// src/modules/LootboxService.ts

import { LootboxStore } from "../Store/LootboxStore.js";
import {
  LootboxDefinition,
  LootboxRewardConfig,
} from "../DTOs/LootboxConfigDTO.js";
import {
  LootboxRollResultDTO,
  LootboxRewardResultDTO,
} from "../DTOs/LootboxDTO.js";
import { SeededRng } from "../../utils/SeededRng.js";
import { UnitStore } from "../Store/UnitStore.js";
import { CurrencyStore } from "../Store/CurrencyStore.js";

/**
 * LootboxService:
 * Performs server-side rolls based on lootboxes.json using a seeded RNG.
 * This class does not touch the database; it only returns the rolled rewards.
 * Another service can later apply the rewards into PlayerUnit/PlayerCurrency.
 */
export class LootboxService {
  /**
   * Rolls rewards for the given lootboxId using an optional external seed.
   * If seed is not provided, a random seed string is generated.
   */
  roll(lootboxId: string, seed?: string | number): LootboxRollResultDTO {
    const lootbox = LootboxStore.findById(lootboxId);
    if (!lootbox) {
      throw new Error("INVALID_LOOTBOX");
    }

    // Same rules as the Offline roller (OfflineLootboxHandler): the table must be
    // valid before anything is rolled, so a broken chest never grants half a roll.
    LootboxService.validateTable(lootbox);

    const normalizedSeed = seed ?? LootboxService.createRandomSeed();
    const rng = new SeededRng(normalizedSeed);
    const rewards = LootboxService.rollRewards(lootbox, rng);

    return {
      lootboxId: lootbox.lootboxId,
      seed: String(normalizedSeed),
      rewards,
    };
  }

  /**
   * Generates a random seed string using current time and Math.random.
   * This is only used when the caller does not provide a deterministic seed.
   */
  static createRandomSeed(): string {
    return `${Date.now()}-${Math.floor(Math.random() * 1_000_000_000)}`;
  }

  /**
   * Throws when the lootbox cannot be opened: no rows (LOOTBOX_EMPTY_TABLE), no
   * positive weight (LOOTBOX_INVALID_WEIGHTS), or a row with a unit / currency id
   * that is not in units.json / currencies.json (INVALID_LOOTBOX_UNIT /
   * INVALID_LOOTBOX_CURRENCY). Every grant path (shop, IAP, chest slots, trophy
   * road, battle pass, clan war) goes through roll(), so they all share this rule.
   */
  static validateTable(lootbox: LootboxDefinition): void {
    const table = lootbox.rewards ?? [];
    if (!table.length) {
      throw new Error("LOOTBOX_EMPTY_TABLE");
    }

    let totalWeight = 0;
    for (const entry of table) {
      if (!entry || !(entry.weight > 0)) continue;
      totalWeight += entry.weight;

      if (entry.rewardType === "UnitCopies") {
        const unitId = (entry.unitId ?? "").trim();
        if (!unitId || !UnitStore.findById(unitId)) throw new Error("INVALID_LOOTBOX_UNIT");
      } else if (entry.rewardType === "Currency") {
        const currencyId = (entry.currencyId ?? "").trim();
        if (!currencyId || !CurrencyStore.findById(currencyId)) throw new Error("INVALID_LOOTBOX_CURRENCY");
      } else {
        throw new Error("UNSUPPORTED_LOOTBOX_REWARD_TYPE");
      }
    }

    if (totalWeight <= 0) {
      throw new Error("LOOTBOX_INVALID_WEIGHTS");
    }
  }

  // ----------------------------------------------------
  // Internal roll logic (mirrors client-side behavior)
  // ----------------------------------------------------

  private static rollRewards(
  lootbox: LootboxDefinition,
  rng: SeededRng
    ): LootboxRewardResultDTO[] {
    const results: LootboxRewardResultDTO[] = [];

    const table = lootbox.rewards ?? [];
    if (!table.length) {
        return results;
    }

    // A chest always gives at least one roll (same as Offline).
    const minRolls = Math.max(1, Math.floor(Number(lootbox.minRolls) || 0));
    const maxRolls = Math.max(minRolls, Math.floor(Number(lootbox.maxRolls) || 0));

    const rolls =
        minRolls === maxRolls ? minRolls : rng.nextInt(minRolls, maxRolls);

    for (let i = 0; i < rolls; i++) {
        const def = LootboxService.pickWeightedReward(table, rng);
        if (!def) {
        continue;
        }

        const minAmount = Math.max(0, Math.min(def.minAmount, def.maxAmount));
        const maxAmount = Math.max(minAmount, Math.max(def.minAmount, def.maxAmount));

        if (maxAmount <= 0) {
        continue;
        }

        const amount =
        minAmount === maxAmount
            ? minAmount
            : rng.nextInt(minAmount, maxAmount);

        if (amount <= 0) {
        continue;
        }

        results.push({
        rewardType: def.rewardType,
        unitId: def.rewardType === "UnitCopies" ? def.unitId ?? null : null,
        currencyId: def.rewardType === "Currency" ? def.currencyId ?? null : null,
        amount,
        });
    }

    return results;
    }

  /**
   * Picks a reward entry based on its weight field.
   * Entries with weight <= 0 are ignored.
   */
  private static pickWeightedReward(
    rewardTable: LootboxRewardConfig[],
    rng: SeededRng
  ): LootboxRewardConfig | null {
    let totalWeight = 0;

    for (const entry of rewardTable) {
      if (!entry || entry.weight <= 0) {
        continue;
      }
      totalWeight += entry.weight;
    }

    if (totalWeight <= 0) {
      return null;
    }

    let roll = rng.nextInt(0, totalWeight - 1);

    for (const entry of rewardTable) {
      if (!entry || entry.weight <= 0) {
        continue;
      }

      if (roll < entry.weight) {
        return entry;
      }

      roll -= entry.weight;
    }

    return null;
  }

}
