import { EntityManager, Repository } from "typeorm";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import {
  BattlePassRewardEntryConfig,
  BattlePassSettingsStore,
  ResolvedBattlePassSeasonConfig,
} from "../Store/BattlePassSettingsStore.js";
import { CurrencyStore } from "../Store/CurrencyStore.js";
import { MonetizationService } from "./MonetizationService.js";
import { UnitService } from "./UnitService.js";
import { LootboxService } from "./LootboxService.js";
import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";
import { RewardBalancesSnapshot, snapshotRewardBalances } from "./ProgressionRewardService.js";

export interface BattlePassSeasonProgressState {
  seasonId: string;
  premiumUnlocked: boolean;
  passPoints: number;
  claimedFreeTiers: number[];
  claimedPremiumTiers: number[];
  createdAtUnix: number;
  lastUpdatedUnix: number;
}

export interface BattlePassSaveState {
  currentSeasonId: string;
  seasons: BattlePassSeasonProgressState[];
  processedMatchRewardIds: string[];
  lastSeasonCheckUnix: number;
}

export interface BattlePassGrantedRewardDTO {
  rewardType: string;
  itemId: string;
  amount: number;
}

export interface BattlePassClaimTierResultDTO extends RewardBalancesSnapshot {
  save: BattlePassSaveState;
  grantedRewards: BattlePassGrantedRewardDTO[];
  lootboxRolls: LootboxRollResultDTO[];
}

export interface BattlePassUnlockPremiumResultDTO {
  save: BattlePassSaveState;
  premiumCurrencyId: string;
  premiumCost: number;
  premiumNewBalance: number;
}

export interface BattlePassAwardPersistenceResult {
  seasonId: string;
  passPointsAwarded: number;
  appliedPassPoints: number;
  isWin: boolean;
  isThreeCrownWin: boolean;
}

interface RewardApplyResult {
  directRewards: BattlePassGrantedRewardDTO[];
  lootboxRolls: LootboxRollResultDTO[];
}

const PROCESSED_MATCH_REWARD_HISTORY_LIMIT = 20;

export class BattlePassProgressService {
  private readonly monetization: MonetizationService;
  private readonly unitService: UnitService;
  private readonly lootboxService: LootboxService;

  constructor(
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly currencyRepo: Repository<PlayerCurrency>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>,
  ) {
    this.monetization = new MonetizationService(currencyRepo);
    this.unitService = new UnitService(unitRepo, currencyRepo);
    this.lootboxService = new LootboxService();
  }

  async getSaveData(userId: number): Promise<BattlePassSaveState> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const utcNow = new Date();
      const season = BattlePassSettingsStore.resolveActiveSeason(utcNow);
      const { progress, save, changed } = await service.loadSaveState(
        userId,
        season,
        utcNow,
      );

      if (changed) {
        await service.persistSaveState(progress, save);
      }

      return save;
    });
  }

  async registerMatchReward(
    userId: number,
    matchId: string,
    opts: {
      isWin: boolean;
      isThreeCrownWin: boolean;
    },
  ): Promise<BattlePassAwardPersistenceResult> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      return service.registerMatchRewardInternal(userId, matchId, opts);
    });
  }

  async unlockPremiumPass(
    userId: number,
  ): Promise<BattlePassUnlockPremiumResultDTO> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const utcNow = new Date();
      const season = BattlePassSettingsStore.resolveActiveSeason(utcNow);
      const { progress, save } = await service.loadSaveState(userId, season, utcNow);
      const seasonProgress = service.getSeasonProgress(
        save,
        season.seasonId,
        true,
        utcNow,
      );

      if (seasonProgress.premiumUnlocked) {
        throw new Error("ALREADY_UNLOCKED");
      }

      const settings = BattlePassSettingsStore.get();
      const premiumCost = Math.max(0, Math.floor(settings.premiumCost || 0));
      const premiumCurrencyId = service.normalizeNonEmpty(
        settings.premiumCurrencyId,
        "DM",
      );

      let premiumNewBalance = 0;
      if (premiumCost > 0) {
        if (!CurrencyStore.findById(premiumCurrencyId)) {
          throw new Error("INVALID_PREMIUM_CURRENCY");
        }

        const balance = await service.monetization.spendCurrency(
          userId,
          premiumCurrencyId,
          premiumCost,
        );
        premiumNewBalance = balance.amount;
      }

      seasonProgress.premiumUnlocked = true;
      seasonProgress.lastUpdatedUnix = service.toUnixSeconds(utcNow);
      save.lastSeasonCheckUnix = seasonProgress.lastUpdatedUnix;

      await service.persistSaveState(progress, save);

      return {
        save,
        premiumCurrencyId,
        premiumCost,
        premiumNewBalance,
      };
    });
  }

  async claimTier(
    userId: number,
    tier: number,
    premiumTrack: boolean,
  ): Promise<BattlePassClaimTierResultDTO> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const utcNow = new Date();
      const season = BattlePassSettingsStore.resolveActiveSeason(utcNow);
      const { progress, save } = await service.loadSaveState(userId, season, utcNow);
      const seasonProgress = service.getSeasonProgress(
        save,
        season.seasonId,
        true,
        utcNow,
      );

      if (!Number.isFinite(tier) || tier < 1 || tier > season.maxTier) {
        throw new Error("INVALID_TIER");
      }

      const unlockedTier = service.getCurrentTier(
        seasonProgress.passPoints,
        season.passPointsPerTier,
        season.maxTier,
      );
      if (tier > unlockedTier) {
        throw new Error("TIER_LOCKED");
      }

      if (premiumTrack && !seasonProgress.premiumUnlocked) {
        throw new Error("PREMIUM_LOCKED");
      }

      const claimedList = premiumTrack
        ? seasonProgress.claimedPremiumTiers
        : seasonProgress.claimedFreeTiers;
      if (claimedList.includes(tier)) {
        throw new Error("ALREADY_CLAIMED");
      }

      const tierRewards = season.tierRewards.find((entry) => entry?.tier === tier);
      if (!tierRewards) {
        throw new Error("REWARD_NOT_CONFIGURED");
      }

      const rewards = premiumTrack
        ? tierRewards.premiumTrackRewards
        : tierRewards.freeTrackRewards;

      const appliedRewards = await service.applyRewards(userId, rewards);

      claimedList.push(tier);
      service.sortAndDedupeNumbers(claimedList);
      seasonProgress.lastUpdatedUnix = service.toUnixSeconds(utcNow);
      save.lastSeasonCheckUnix = seasonProgress.lastUpdatedUnix;

      await service.persistSaveState(progress, save);

      const snapshot = await snapshotRewardBalances(
        service.monetization,
        service.unitService,
        userId,
        appliedRewards.directRewards,
        appliedRewards.lootboxRolls,
      );

      return {
        save,
        grantedRewards: appliedRewards.directRewards,
        lootboxRolls: appliedRewards.lootboxRolls,
        balances: snapshot.balances,
        units: snapshot.units,
      };
    });
  }

  private async registerMatchRewardInternal(
    userId: number,
    matchId: string,
    opts: {
      isWin: boolean;
      isThreeCrownWin: boolean;
    },
  ): Promise<BattlePassAwardPersistenceResult> {
    const utcNow = new Date();
    const season = BattlePassSettingsStore.resolveActiveSeason(utcNow);
    const award = BattlePassSettingsStore.calculateBattlePassPoints(opts, utcNow);
    const { progress, save } = await this.loadSaveState(userId, season, utcNow);
    const seasonProgress = this.getSeasonProgress(save, season.seasonId, true, utcNow);

    let changed = false;
    let appliedPassPoints = 0;

    if (!this.isMatchRewardProcessed(save, matchId)) {
      appliedPassPoints = this.applyPointsToSeason(
        seasonProgress,
        season,
        award.passPointsAwarded,
        utcNow,
      );
      changed = this.markMatchRewardProcessed(save, matchId) || appliedPassPoints > 0;
    }

    if (changed) {
      save.lastSeasonCheckUnix = this.toUnixSeconds(utcNow);
      await this.persistSaveState(progress, save);
    }

    return {
      seasonId: award.seasonId,
      passPointsAwarded: award.passPointsAwarded,
      appliedPassPoints,
      isWin: award.isWin,
      isThreeCrownWin: award.isThreeCrownWin,
    };
  }

  private async applyRewards(
    userId: number,
    rewards: BattlePassRewardEntryConfig[] | null | undefined,
  ): Promise<RewardApplyResult> {
    const rewardList = Array.isArray(rewards) ? rewards : [];
    const directRewards: BattlePassGrantedRewardDTO[] = [];
    const lootboxRolls: LootboxRollResultDTO[] = [];

    for (const reward of rewardList) {
      const amount = Math.max(0, Math.floor(Number(reward?.amount ?? 0)));
      if (amount <= 0) {
        continue;
      }

      const rewardType = this.normalizeNonEmpty(reward?.rewardType, "");
      const itemId = this.normalizeNonEmpty(reward?.itemId, "");
      if (!rewardType || !itemId) {
        throw new Error("INVALID_REWARD_ID");
      }

      if (this.isCurrencyReward(rewardType)) {
        if (!CurrencyStore.findById(itemId)) {
          throw new Error("INVALID_REWARD_CURRENCY");
        }

        await this.monetization.addCurrency(userId, itemId, amount);
        directRewards.push({
          rewardType: "Currency",
          itemId,
          amount,
        });
        continue;
      }

      if (this.isUnitCopiesReward(rewardType)) {
        await this.unitService.addCopies(userId, itemId, amount);
        directRewards.push({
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
        const roll = this.lootboxService.roll(
          itemId,
          LootboxService.createRandomSeed(),
        );
        await this.applyLootboxRollRewards(userId, roll);

        const log = this.lootboxLogRepo.create({
          user: { id: userId } as any,
          lootboxId: roll.lootboxId,
          seed: roll.seed,
          rewardsJson: JSON.stringify(roll.rewards ?? []),
          source: "BATTLEPASS",
        });
        await this.lootboxLogRepo.save(log);
        lootboxRolls.push(roll);
      }
    }

    return {
      directRewards,
      lootboxRolls,
    };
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

      const rewardType = this.normalizeNonEmpty(reward?.rewardType, "");

      if (this.isCurrencyReward(rewardType)) {
        const currencyId = this.normalizeNonEmpty(reward?.currencyId, "");
        if (!currencyId || !CurrencyStore.findById(currencyId)) {
          throw new Error("INVALID_LOOTBOX_CURRENCY");
        }

        await this.monetization.addCurrency(userId, currencyId, amount);
        continue;
      }

      if (this.isUnitCopiesReward(rewardType)) {
        const unitId = this.normalizeNonEmpty(reward?.unitId, "");
        if (!unitId) {
          throw new Error("INVALID_LOOTBOX_UNIT");
        }

        await this.unitService.addCopies(userId, unitId, amount);
        continue;
      }

      throw new Error("UNSUPPORTED_LOOTBOX_REWARD_TYPE");
    }
  }

  private async loadSaveState(
    userId: number,
    season: ResolvedBattlePassSeasonConfig,
    utcNow: Date,
  ): Promise<{
    progress: PlayerProgress;
    save: BattlePassSaveState;
    changed: boolean;
  }> {
    // Every caller runs inside a transaction and may write the save back, so the row is
    // locked: concurrent claims / premium unlocks / match settlements run one at a time
    // instead of paying a reward twice or overwriting each other's save.
    const progress = await this.getOrCreateProgress(userId, true);
    const save = this.deserializeSaveState(progress.battlePassStateJson);
    const changed = this.ensureSeasonState(save, season, utcNow);

    return {
      progress,
      save,
      changed,
    };
  }

  private async persistSaveState(
    progress: PlayerProgress,
    save: BattlePassSaveState,
  ): Promise<void> {
    progress.battlePassStateJson = JSON.stringify(save);
    await this.progressRepo.save(progress);
  }

  private async getOrCreateProgress(
    userId: number,
    lockForUpdate = false,
  ): Promise<PlayerProgress> {
    const findOptions: any = { where: { user: { id: userId } } };
    if (lockForUpdate) {
      // Needs the surrounding transaction; see loadSaveState.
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
      battlePassStateJson: JSON.stringify(this.createEmptySaveState()),
    });

    await this.progressRepo.save(progress);

    if (lockForUpdate) {
      // The INSERT does not hold the FOR UPDATE lock; re-read the row with it.
      const locked = await this.progressRepo.findOne(findOptions);
      if (locked) progress = locked;
    }

    return progress;
  }

  private deserializeSaveState(raw: string | null | undefined): BattlePassSaveState {
    if (!raw || !raw.trim()) {
      return this.createEmptySaveState();
    }

    try {
      const parsed = JSON.parse(raw) as Partial<BattlePassSaveState> | null;
      const save = this.createEmptySaveState();
      save.currentSeasonId = this.normalizeNonEmpty(parsed?.currentSeasonId, "");
      save.lastSeasonCheckUnix = Math.max(
        0,
        Math.floor(Number(parsed?.lastSeasonCheckUnix ?? 0)),
      );
      save.processedMatchRewardIds = Array.isArray(parsed?.processedMatchRewardIds)
        ? parsed!.processedMatchRewardIds
            .map((id) => this.normalizeNonEmpty(id, ""))
            .filter((id) => id.length > 0)
        : [];

      save.seasons = Array.isArray(parsed?.seasons)
        ? parsed!.seasons
            .filter((season) => !!season)
            .map((season) => ({
              seasonId: this.normalizeNonEmpty(season.seasonId, ""),
              premiumUnlocked: !!season.premiumUnlocked,
              passPoints: Math.max(
                0,
                Math.floor(Number(season.passPoints ?? 0)),
              ),
              claimedFreeTiers: this.normalizeNumberArray(season.claimedFreeTiers),
              claimedPremiumTiers: this.normalizeNumberArray(
                season.claimedPremiumTiers,
              ),
              createdAtUnix: Math.max(
                0,
                Math.floor(Number(season.createdAtUnix ?? 0)),
              ),
              lastUpdatedUnix: Math.max(
                0,
                Math.floor(Number(season.lastUpdatedUnix ?? 0)),
              ),
            }))
            .filter((season) => season.seasonId.length > 0)
        : [];

      return save;
    } catch {
      return this.createEmptySaveState();
    }
  }

  private createEmptySaveState(): BattlePassSaveState {
    return {
      currentSeasonId: "",
      seasons: [],
      processedMatchRewardIds: [],
      lastSeasonCheckUnix: 0,
    };
  }

  private ensureSeasonState(
    save: BattlePassSaveState,
    season: ResolvedBattlePassSeasonConfig,
    utcNow: Date,
  ): boolean {
    let changed = false;

    if (!Array.isArray(save.seasons)) {
      save.seasons = [];
      changed = true;
    }

    if (!Array.isArray(save.processedMatchRewardIds)) {
      save.processedMatchRewardIds = [];
      changed = true;
    }

    if (save.currentSeasonId !== season.seasonId) {
      save.currentSeasonId = season.seasonId;
      changed = true;
    }

    const hadSeasonProgress = save.seasons.some(
      (entry) => entry?.seasonId === season.seasonId,
    );
    const seasonProgress = this.getSeasonProgress(
      save,
      season.seasonId,
      true,
      utcNow,
    );
    if (!hadSeasonProgress) {
      changed = true;
    }
    changed = this.clampProgressToSeason(seasonProgress, season, utcNow) || changed;
    changed =
      this.pruneSeasonHistory(
        save,
        Math.max(1, Math.floor(BattlePassSettingsStore.get().keepSeasonHistoryCount || 1)),
      ) || changed;

    if (changed) {
      save.lastSeasonCheckUnix = this.toUnixSeconds(utcNow);
    }

    return changed;
  }

  private getSeasonProgress(
    save: BattlePassSaveState,
    seasonId: string,
    createIfMissing: boolean,
    utcNow: Date,
  ): BattlePassSeasonProgressState {
    for (const season of save.seasons) {
      if (season && season.seasonId === seasonId) {
        return season;
      }
    }

    if (!createIfMissing) {
      throw new Error("SEASON_PROGRESS_NOT_FOUND");
    }

    const nowUnix = this.toUnixSeconds(utcNow);
    const created: BattlePassSeasonProgressState = {
      seasonId,
      premiumUnlocked: false,
      passPoints: 0,
      claimedFreeTiers: [],
      claimedPremiumTiers: [],
      createdAtUnix: nowUnix,
      lastUpdatedUnix: nowUnix,
    };

    save.seasons.push(created);
    return created;
  }

  private clampProgressToSeason(
    progress: BattlePassSeasonProgressState,
    season: ResolvedBattlePassSeasonConfig,
    utcNow: Date,
  ): boolean {
    let changed = false;
    const cap = this.getPointsCap(season.maxTier, season.passPointsPerTier);
    const clampedPoints = Math.max(0, Math.min(progress.passPoints, cap));
    if (clampedPoints !== progress.passPoints) {
      progress.passPoints = clampedPoints;
      changed = true;
    }

    if (!Array.isArray(progress.claimedFreeTiers)) {
      progress.claimedFreeTiers = [];
      changed = true;
    }

    if (!Array.isArray(progress.claimedPremiumTiers)) {
      progress.claimedPremiumTiers = [];
      changed = true;
    }

    changed =
      this.removeInvalidTierClaims(progress.claimedFreeTiers, season.maxTier) ||
      changed;
    changed =
      this.removeInvalidTierClaims(progress.claimedPremiumTiers, season.maxTier) ||
      changed;

    if (progress.createdAtUnix <= 0) {
      progress.createdAtUnix = this.toUnixSeconds(utcNow);
      changed = true;
    }

    if (progress.lastUpdatedUnix <= 0) {
      progress.lastUpdatedUnix = this.toUnixSeconds(utcNow);
      changed = true;
    }

    return changed;
  }

  private removeInvalidTierClaims(claims: number[], maxTier: number): boolean {
    const before = claims.length;
    const filtered = claims
      .map((value) => Math.floor(Number(value)))
      .filter((value) => Number.isFinite(value) && value >= 1 && value <= maxTier)
      .sort((a, b) => a - b);

    this.sortAndDedupeNumbers(filtered);

    if (filtered.length === before && filtered.every((value, index) => value === claims[index])) {
      return false;
    }

    claims.splice(0, claims.length, ...filtered);
    return true;
  }

  private pruneSeasonHistory(
    save: BattlePassSaveState,
    keepHistoryCount: number,
  ): boolean {
    const keepCount = Math.max(1, keepHistoryCount);
    if (save.seasons.length <= keepCount) {
      return false;
    }

    const currentSeasonId = save.currentSeasonId;
    const ordered = [...save.seasons].sort(
      (a, b) => (b?.lastUpdatedUnix ?? 0) - (a?.lastUpdatedUnix ?? 0),
    );

    const keep: BattlePassSeasonProgressState[] = [];
    const current = ordered.find((season) => season?.seasonId === currentSeasonId);
    if (current) {
      keep.push(current);
    }

    for (const item of ordered) {
      if (!item || keep.includes(item)) {
        continue;
      }

      keep.push(item);
      if (keep.length >= keepCount) {
        break;
      }
    }

    if (keep.length === save.seasons.length && keep.every((item, index) => item === save.seasons[index])) {
      return false;
    }

    save.seasons = keep;
    return true;
  }

  private isMatchRewardProcessed(save: BattlePassSaveState, matchId: string): boolean {
    const trimmed = this.normalizeNonEmpty(matchId, "");
    if (!trimmed) {
      return false;
    }

    return save.processedMatchRewardIds.includes(trimmed);
  }

  private markMatchRewardProcessed(save: BattlePassSaveState, matchId: string): boolean {
    const trimmed = this.normalizeNonEmpty(matchId, "");
    if (!trimmed || save.processedMatchRewardIds.includes(trimmed)) {
      return false;
    }

    save.processedMatchRewardIds.push(trimmed);
    const overflow =
      save.processedMatchRewardIds.length - PROCESSED_MATCH_REWARD_HISTORY_LIMIT;
    if (overflow > 0) {
      save.processedMatchRewardIds.splice(0, overflow);
    }

    return true;
  }

  private applyPointsToSeason(
    progress: BattlePassSeasonProgressState,
    season: ResolvedBattlePassSeasonConfig,
    requestedPoints: number,
    utcNow: Date,
  ): number {
    const gain = Math.max(0, Math.floor(requestedPoints));
    if (gain <= 0) {
      return 0;
    }

    const cap = this.getPointsCap(season.maxTier, season.passPointsPerTier);
    const before = Math.max(0, Math.min(progress.passPoints, cap));
    const after = Math.max(0, Math.min(before + gain, cap));
    progress.passPoints = after;
    progress.lastUpdatedUnix = this.toUnixSeconds(utcNow);

    return Math.max(0, after - before);
  }

  private getCurrentTier(
    points: number,
    pointsPerTier: number,
    maxTier: number,
  ): number {
    const safePointsPerTier = Math.max(1, Math.floor(pointsPerTier));
    const safeMaxTier = Math.max(1, Math.floor(maxTier));
    const tier = Math.floor(Math.max(0, points) / safePointsPerTier) + 1;
    return Math.max(1, Math.min(tier, safeMaxTier));
  }

  private getPointsCap(maxTier: number, pointsPerTier: number): number {
    return Math.max(1, Math.floor(maxTier)) * Math.max(1, Math.floor(pointsPerTier));
  }

  private normalizeNumberArray(values: unknown): number[] {
    if (!Array.isArray(values)) {
      return [];
    }

    return values
      .map((value) => Math.floor(Number(value)))
      .filter((value) => Number.isFinite(value) && value > 0);
  }

  private normalizeNonEmpty(value: unknown, fallback: string): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed.length > 0 ? trimmed : fallback;
  }

  private sortAndDedupeNumbers(values: number[]): void {
    values.sort((a, b) => a - b);
    let write = 0;
    let previous = Number.NaN;

    for (let i = 0; i < values.length; i += 1) {
      const value = values[i];
      if (write > 0 && value === previous) {
        continue;
      }

      values[write] = value;
      previous = value;
      write += 1;
    }

    if (write < values.length) {
      values.splice(write);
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

  private toUnixSeconds(value: Date): number {
    return Math.max(0, Math.floor(value.getTime() / 1000));
  }

  private fork(manager: EntityManager): BattlePassProgressService {
    return new BattlePassProgressService(
      manager.getRepository(PlayerProgress),
      manager.getRepository(PlayerCurrency),
      manager.getRepository(PlayerUnit),
      manager.getRepository(PlayerLootboxLog),
    );
  }
}
