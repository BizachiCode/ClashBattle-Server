// src/modules/DTOs/LootboxConfigDTO.ts

/**
 * Reward entry inside a lootbox definition as exported to lootboxes.json.
 */
export interface LootboxRewardConfig {
  /** Reward type: "UnitCopies" or "Currency". */
  rewardType: "UnitCopies" | "Currency";

  /** Unit ID granted when rewardType is "UnitCopies". */
  unitId?: string | null;

  /** Currency ID granted when rewardType is "Currency". */
  currencyId?: string | null;

  /** Inclusive minimum amount that can be rolled. */
  minAmount: number;

  /** Inclusive maximum amount that can be rolled. */
  maxAmount: number;

  /** Relative weight used for random selection. Higher = more likely. */
  weight: number;
}

/**
 * Lootbox (chest) definition as exported to lootboxes.json.
 */
export interface LootboxDefinition {
  /** Unique identifier used by client and server. */
  lootboxId: string;

  /** Optional localization key for display name. */
  displayNameKey?: string | null;

  /** Tier or visual category, e.g. "Wooden", "Common", "Epic". */
  tier: string;

  /** Minimum number of reward rolls when opening this lootbox. */
  minRolls: number;

  /** Maximum number of reward rolls when opening this lootbox. */
  maxRolls: number;

  /** All possible rewards that can be rolled from this lootbox. */
  rewards: LootboxRewardConfig[];
}

/**
 * Root payload of lootboxes.json.
 */
export interface LootboxesConfig {
  lootboxes: LootboxDefinition[];
}
