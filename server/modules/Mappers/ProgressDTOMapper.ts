import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { ProgressDto } from "../DTOs/ProgressDTO.js";

/**
 * Converts PlayerProgress entity into a DTO.
 */
export function toProgressDTO(progress: PlayerProgress): ProgressDto {
  return {
    trophies: progress.trophies,
    bestTrophies: progress.bestTrophies,
    wins: progress.wins,
    losses: progress.losses,
    threeCrownWins: progress.threeCrownWins,
    winStreak: progress.winStreak,
    bestWinStreak: progress.bestWinStreak,
  };
}
