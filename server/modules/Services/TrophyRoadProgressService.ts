import { EntityManager, Repository } from "typeorm";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { TrophyRoadSettingsStore } from "../Store/TrophyRoadSettingsStore.js";
import {
  TrophyRoadSaveState,
  applySeasonRollover,
  currentTrophyRoadSeasonId,
  parseTrophyRoadState,
  refreshLegacyIndices,
  resolveMilestoneIds,
  serializeTrophyRoadState,
  unlockTrophiesFor,
} from "./TrophyRoadSeason.js";
import {
  ProgressionGrantedRewardDTO,
  ProgressionRewardService,
  RewardBalancesSnapshot,
} from "./ProgressionRewardService.js";
import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";

export type { TrophyRoadSaveState } from "./TrophyRoadSeason.js";

export interface TrophyRoadClaimResultDTO extends RewardBalancesSnapshot {
  save: TrophyRoadSaveState;
  grantedRewards: ProgressionGrantedRewardDTO[];
  lootboxRolls: LootboxRollResultDTO[];
}

export class TrophyRoadProgressService {
  private readonly rewards: ProgressionRewardService;

  constructor(
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly currencyRepo: Repository<PlayerCurrency>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>,
  ) {
    this.rewards = new ProgressionRewardService(
      currencyRepo,
      unitRepo,
      lootboxLogRepo,
    );
  }

  async getSaveData(userId: number): Promise<TrophyRoadSaveState> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const progress = await service.getOrCreateProgress(userId);
      if (applySeasonRollover(progress, currentTrophyRoadSeasonId())) {
        await service.progressRepo.save(progress);
      }

      return parseTrophyRoadState(progress.trophyRoadStateJson);
    });
  }

  /**
   * Claims a milestone by its id (preferred) or by its list index (older
   * clients). Unlock rule and season handling: see TrophyRoadSeason.
   */
  async claimMilestone(
    userId: number,
    milestoneIndex: number | null | undefined,
    milestoneId?: string | null,
  ): Promise<TrophyRoadClaimResultDTO> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const settings = TrophyRoadSettingsStore.get();
      const milestones = Array.isArray(settings.milestones) ? settings.milestones : [];
      const ids = resolveMilestoneIds(milestones);

      let index = -1;
      const wantedId = typeof milestoneId === "string" ? milestoneId.trim() : "";
      if (wantedId.length > 0) {
        index = ids.indexOf(wantedId);
      } else if (typeof milestoneIndex === "number" && Number.isInteger(milestoneIndex)) {
        index = milestoneIndex;
      }
      if (index < 0 || index >= milestones.length) {
        throw new Error("INVALID_MILESTONE");
      }

      const progress = await service.getOrCreateProgress(userId, true);
      applySeasonRollover(progress, currentTrophyRoadSeasonId(), settings);
      const save = parseTrophyRoadState(progress.trophyRoadStateJson, ids);
      const milestone = milestones[index];

      // One-time milestones unlock by the best trophies ever; seasonal ones by
      // the best trophies of this season (see TrophyRoadSeason).
      const unlockTrophies = unlockTrophiesFor(milestone, settings, progress, save);
      if (unlockTrophies < Math.max(0, Math.floor(milestone.trophiesRequired || 0))) {
        throw new Error("NOT_ENOUGH_TROPHIES");
      }

      if (save.claimedMilestoneIds.includes(ids[index])) {
        throw new Error("ALREADY_CLAIMED");
      }

      const appliedRewards = await service.rewards.grantConfiguredRewards(
        userId,
        milestone.rewards,
        "TROPHYROAD",
      );

      save.claimedMilestoneIds.push(ids[index]);
      refreshLegacyIndices(save, ids);
      progress.trophyRoadStateJson = serializeTrophyRoadState(save);
      await service.progressRepo.save(progress);

      const snapshot = await service.rewards.snapshotBalances(
        userId,
        appliedRewards.grantedRewards,
        appliedRewards.lootboxRolls,
      );

      return {
        save,
        grantedRewards: appliedRewards.grantedRewards,
        lootboxRolls: appliedRewards.lootboxRolls,
        balances: snapshot.balances,
        units: snapshot.units,
      };
    });
  }

  private async getOrCreateProgress(
    userId: number,
    lockForUpdate = false,
  ): Promise<PlayerProgress> {
    const findOptions: any = { where: { user: { id: userId } } };
    if (lockForUpdate) {
      // Needs the surrounding transaction (the claim path has one). The row lock
      // serializes concurrent claims, so two identical requests can't both pass
      // the "already claimed" check and pay the reward twice.
      findOptions.lock = { mode: "pessimistic_write" };
    }

    let progress = await this.progressRepo.findOne(findOptions);

    if (progress) {
      return progress;
    }

    progress = this.progressRepo.create({
      user: { id: userId } as any,
      trophies: 0,
      bestTrophies: 0,
      wins: 0,
      losses: 0,
      threeCrownWins: 0,
      winStreak: 0,
      bestWinStreak: 0,
      trophyRoadStateJson: null,
    });

    await this.progressRepo.save(progress);

    if (lockForUpdate) {
      // The INSERT does not hold the FOR UPDATE lock; re-read the row with it.
      const locked = await this.progressRepo.findOne(findOptions);
      if (locked) progress = locked;
    }

    return progress;
  }

  private fork(manager: EntityManager): TrophyRoadProgressService {
    return new TrophyRoadProgressService(
      manager.getRepository(PlayerProgress),
      manager.getRepository(PlayerCurrency),
      manager.getRepository(PlayerUnit),
      manager.getRepository(PlayerLootboxLog),
    );
  }
}
