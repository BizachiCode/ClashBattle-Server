// src/modules/DTOs/LootboxDTO.ts

/** Single rolled reward result returned to clients. */
export interface LootboxRewardResultDTO {
  rewardType: "UnitCopies" | "Currency";
  unitId?: string | null;
  currencyId?: string | null;
  amount: number;
}

/** Result of opening a single lootbox instance. */
export interface LootboxRollResultDTO {
  lootboxId: string;
  /** Seed used by the server for this roll (useful for debugging/replay). */
  seed: string;
  rewards: LootboxRewardResultDTO[];
}
