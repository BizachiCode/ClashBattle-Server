import { Repository } from "typeorm";
import { PlayerProgress } from "../../entities/PlayerProgress.js";

import { ProgressDto } from "../DTOs/ProgressDTO.js";
import { toProgressDTO } from "../Mappers/ProgressDTOMapper.js";
import { applySeasonRollover, currentTrophyRoadSeasonId } from "./TrophyRoadSeason.js";

export class ProgressService {
  constructor(
    private progressRepo: Repository<PlayerProgress>
  ) {}

  // ----------------------------------------------------
  // Public API
  // ----------------------------------------------------

  /** Returns user's progress, creating one if missing */
  async get(userId: number): Promise<ProgressDto> {
    const progress = await this.getOrCreate(userId);
    return toProgressDTO(progress);
  }

  /**
   * Applies a battle result to player progress.
   * Validates trophy changes and streak rules.
   */
  async registerBattleResult(
    userId: number,
    opts: {
      isWin: boolean;
      isThreeCrownWin: boolean;
      resultingTrophies: number;
      isDraw?: boolean;
    }
  ): Promise<ProgressDto> {

    // Basic validation
    if (!Number.isFinite(opts.resultingTrophies) || opts.resultingTrophies < 0) {
      throw new Error("INVALID_TROPHIES");
    }

    const progress = await this.getOrCreate(userId);
    this.normalizeProgress(progress);

    // Prevent impossible trophy jumps (anti-cheat)
    const beforeTrophies = progress.trophies;
    const resultingTrophies = Math.max(0, Math.floor(opts.resultingTrophies));
    const delta = Math.abs(resultingTrophies - beforeTrophies);

    if (delta > 1000) {
      throw new Error("INVALID_TROPHY_DELTA");
    }

    // Apply trophy update
    progress.trophies = resultingTrophies;

    // Apply battle statistics
    if (opts.isDraw) {
      // Draws do not increment wins/losses.
      progress.winStreak = 0;
    } else if (opts.isWin) {
      progress.wins += 1;
      progress.winStreak += 1;

      if (opts.isThreeCrownWin) {
        progress.threeCrownWins += 1;
      }
    } else {
      progress.losses += 1;
      progress.winStreak = 0;
    }

    // Update best values
    if (progress.trophies > progress.bestTrophies) {
      progress.bestTrophies = progress.trophies;
    }

    // Season best trophies (unlock seasonal trophy road milestones).
    applySeasonRollover(progress, currentTrophyRoadSeasonId());

    if (progress.winStreak > progress.bestWinStreak) {
      progress.bestWinStreak = progress.winStreak;
    }

    await this.progressRepo.save(progress);
    return toProgressDTO(progress);
  }

  // ----------------------------------------------------
  // Private Helpers
  // ----------------------------------------------------

  /** Ensures a progress record exists for the user */
  private async getOrCreate(userId: number): Promise<PlayerProgress> {
    let progress = await this.progressRepo.findOne({
      where: { user: { id: userId } }
    });

    if (!progress) {
      progress = this.progressRepo.create({
        user: { id: userId } as any,
        trophies: 0,
        bestTrophies: 0,
        wins: 0,
        losses: 0,
        threeCrownWins: 0,
        winStreak: 0,
        bestWinStreak: 0
      });

      await this.progressRepo.save(progress);
      return progress;
    }

    const wasNormalized = this.normalizeProgress(progress);
    // Season change: trophy reset above TrophyRoadSettings.seasonResetAboveTrophies
    // (applied lazily on the first read of the new season, before any match result).
    const rolledOver = applySeasonRollover(progress, currentTrophyRoadSeasonId());
    if (wasNormalized || rolledOver) {
      await this.progressRepo.save(progress);
    }

    return progress;
  }

  private normalizeProgress(progress: PlayerProgress): boolean {
    let changed = false;

    const normalizeField = (key: keyof PlayerProgress) => {
      const value = Number(progress[key] as unknown);
      const normalized = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
      if ((progress[key] as unknown as number) !== normalized) {
        (progress[key] as unknown as number) = normalized;
        changed = true;
      }
    };

    normalizeField("trophies");
    normalizeField("bestTrophies");
    normalizeField("wins");
    normalizeField("losses");
    normalizeField("threeCrownWins");
    normalizeField("winStreak");
    normalizeField("bestWinStreak");

    return changed;
  }
}
