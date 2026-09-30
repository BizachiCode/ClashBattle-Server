import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";

/** Lootboxes opened per shop purchase (offer.quantity, at least 1). */
export function shopLootboxQuantity(quantity: unknown): number {
  const n = Math.floor(Number(quantity));
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/**
 * Joins the rolls of a multi-chest purchase into one result (rewards in
 * opening order, seeds joined with ","), so the client plays one opening.
 */
export function mergeLootboxRolls(lootboxId: string, rolls: LootboxRollResultDTO[]): LootboxRollResultDTO {
  if (rolls.length === 1) return rolls[0];
  return {
    lootboxId: rolls[0]?.lootboxId ?? lootboxId,
    seed: rolls.map((r) => r.seed).join(","),
    rewards: rolls.flatMap((r) => r.rewards ?? []),
  };
}
