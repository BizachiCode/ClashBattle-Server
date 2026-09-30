// src/modules/DTOs/MatchmakingSettingsDTO.ts

/**
 * How the matchmaker pairs players:
 * - "SameArena": both must share the same arenaId.
 * - "TrophyDifference": match by trophy range across arenas;
 *   the battle loads in the arena of the player with the highest trophies.
 */
export type MatchmakingMatchingMode = "SameArena" | "TrophyDifference";

export interface MatchmakingSettingsConfig {
  matchingMode: MatchmakingMatchingMode;
  allowBotFallback: boolean;
  botFallbackTimeoutSeconds: number;
  trophyTolerance: number;
  trophyToleranceExpansionPerSecond: number;
  maxQueueTimeSeconds: number;
}
