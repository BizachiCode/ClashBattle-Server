import { EntityManager, Repository } from "typeorm";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import {
  VICTORY_GOLD_DEFAULTS,
  VictoryGoldSettingsStore,
} from "../Store/VictoryGoldSettingsStore.js";
import { MonetizationService } from "./MonetizationService.js";

interface VictoryGoldPersistedState {
  dailyWinsClaimed: number;
  lastResetAtUnix: number;
  nextResetAtUnix: number;
  processedMatchRewardIds: string[];
  lastUpdatedUnix: number;
}

export interface VictoryGoldSaveState {
  dailyWinsClaimed: number;
  lastResetAtUnix: number;
  nextResetAtUnix: number;
}

export interface VictoryGoldAwardPersistenceResult {
  matchId: string;
  currencyId: string;
  awardedAmount: number;
  appliedAmount: number;
  dailyWinsClaimed: number;
  dailyLimit: number;
  nextResetAtUnix: number;
  newCurrencyBalance: number;
}

const PROCESSED_MATCH_REWARD_HISTORY_LIMIT = 30;

export class VictoryGoldProgressService {
  private readonly monetization: MonetizationService;

  constructor(
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly currencyRepo: Repository<PlayerCurrency>,
  ) {
    this.monetization = new MonetizationService(currencyRepo);
  }

  async getSaveData(userId: number): Promise<VictoryGoldSaveState> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const progress = await service.getOrCreateProgress(userId);
      const save = service.deserializeSaveState(progress.victoryGoldStateJson);
      const changed = service.ensureResetWindow(save, new Date());

      if (changed) {
        await service.persistSaveState(progress, save);
      }

      return service.toPublicSaveState(save);
    });
  }

  async registerMatchReward(
    userId: number,
    matchId: string,
    opts: {
      isWin: boolean;
      arenaId?: string | null;
    },
  ): Promise<VictoryGoldAwardPersistenceResult> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const utcNow = new Date();
      const normalizedMatchId = service.normalizeNonEmpty(matchId);
      const arenaId = service.normalizeNonEmpty(opts.arenaId, "");
      const progress = await service.getOrCreateProgress(userId);
      const save = service.deserializeSaveState(progress.victoryGoldStateJson);
      let changed = service.ensureResetWindow(save, utcNow);
      const config = VictoryGoldSettingsStore.getConfigForArena(arenaId);
      const currencyId = service.normalizeNonEmpty(
        VictoryGoldSettingsStore.getCurrencyId(),
        VICTORY_GOLD_DEFAULTS.currencyId,
      );
      const awardedAmount = opts.isWin
        ? Math.max(0, Math.floor(Number(config.goldPerWin ?? 0)))
        : 0;
      const dailyLimit = Math.max(0, Math.floor(Number(config.dailyLimit ?? 0)));
      let appliedAmount = 0;
      let newCurrencyBalance = 0;

      if (opts.isWin && normalizedMatchId && !service.isMatchRewardProcessed(save, normalizedMatchId)) {
        if (save.dailyWinsClaimed < dailyLimit && awardedAmount > 0) {
          const balance = await service.monetization.addCurrency(
            userId,
            currencyId,
            awardedAmount,
          );
          appliedAmount = awardedAmount;
          newCurrencyBalance = balance.amount;
          save.dailyWinsClaimed += 1;
        } else {
          const balance = await service.monetization.getBalance(userId, currencyId);
          newCurrencyBalance = balance.amount;
        }

        changed = service.markProcessedMatchReward(save, normalizedMatchId) || changed;
        service.touchSave(save);
      } else {
        const balance = await service.monetization.getBalance(userId, currencyId);
        newCurrencyBalance = balance.amount;
      }

      if (changed) {
        await service.persistSaveState(progress, save);
      }

      return {
        matchId: normalizedMatchId,
        currencyId,
        awardedAmount,
        appliedAmount,
        dailyWinsClaimed: Math.max(0, Math.floor(Number(save.dailyWinsClaimed ?? 0))),
        dailyLimit,
        nextResetAtUnix: Math.max(0, Math.floor(Number(save.nextResetAtUnix ?? 0))),
        newCurrencyBalance,
      };
    });
  }

  private ensureResetWindow(
    save: VictoryGoldPersistedState,
    utcNow: Date,
  ): boolean {
    const window = this.resolveResetWindow(utcNow);
    let changed = false;

    if (save.lastResetAtUnix !== window.lastResetAtUnix) {
      save.dailyWinsClaimed = 0;
      save.lastResetAtUnix = window.lastResetAtUnix;
      save.nextResetAtUnix = window.nextResetAtUnix;
      changed = true;
    } else if (save.nextResetAtUnix !== window.nextResetAtUnix) {
      save.nextResetAtUnix = window.nextResetAtUnix;
      changed = true;
    }

    if (changed) {
      this.touchSave(save);
    }

    return changed;
  }

  private resolveResetWindow(utcNow: Date): {
    lastResetAtUnix: number;
    nextResetAtUnix: number;
  } {
    const settings = VictoryGoldSettingsStore.get();
    const resetHourUtc = Math.max(
      0,
      Math.min(23, Math.floor(Number(settings.dailyResetHourUtc ?? 0))),
    );

    const windowStart = new Date(
      Date.UTC(
        utcNow.getUTCFullYear(),
        utcNow.getUTCMonth(),
        utcNow.getUTCDate(),
        resetHourUtc,
        0,
        0,
        0,
      ),
    );

    if (utcNow.getTime() < windowStart.getTime()) {
      windowStart.setUTCDate(windowStart.getUTCDate() - 1);
    }

    const nextReset = new Date(windowStart.getTime());
    nextReset.setUTCDate(nextReset.getUTCDate() + 1);

    return {
      lastResetAtUnix: Math.floor(windowStart.getTime() / 1000),
      nextResetAtUnix: Math.floor(nextReset.getTime() / 1000),
    };
  }

  private isMatchRewardProcessed(
    save: VictoryGoldPersistedState,
    matchId: string,
  ): boolean {
    return save.processedMatchRewardIds.includes(matchId);
  }

  private markProcessedMatchReward(
    save: VictoryGoldPersistedState,
    matchId: string,
  ): boolean {
    if (!matchId || save.processedMatchRewardIds.includes(matchId)) {
      return false;
    }

    save.processedMatchRewardIds.push(matchId);
    if (save.processedMatchRewardIds.length > PROCESSED_MATCH_REWARD_HISTORY_LIMIT) {
      save.processedMatchRewardIds.splice(
        0,
        save.processedMatchRewardIds.length -
          PROCESSED_MATCH_REWARD_HISTORY_LIMIT,
      );
    }

    return true;
  }

  private deserializeSaveState(
    raw: string | null | undefined,
  ): VictoryGoldPersistedState {
    const fallback = this.createEmptySaveState();
    if (!raw || !raw.trim()) {
      return fallback;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<VictoryGoldPersistedState> | null;
      return {
        dailyWinsClaimed: Math.max(
          0,
          Math.floor(Number(parsed?.dailyWinsClaimed ?? 0)),
        ),
        lastResetAtUnix: Math.max(
          0,
          Math.floor(Number(parsed?.lastResetAtUnix ?? 0)),
        ),
        nextResetAtUnix: Math.max(
          0,
          Math.floor(Number(parsed?.nextResetAtUnix ?? 0)),
        ),
        processedMatchRewardIds: Array.isArray(parsed?.processedMatchRewardIds)
          ? parsed!.processedMatchRewardIds
              .map((id) => this.normalizeNonEmpty(id))
              .filter((id) => id.length > 0)
          : [],
        lastUpdatedUnix: Math.max(
          0,
          Math.floor(Number(parsed?.lastUpdatedUnix ?? 0)),
        ),
      };
    } catch {
      return fallback;
    }
  }

  private toPublicSaveState(save: VictoryGoldPersistedState): VictoryGoldSaveState {
    return {
      dailyWinsClaimed: Math.max(
        0,
        Math.floor(Number(save.dailyWinsClaimed ?? 0)),
      ),
      lastResetAtUnix: Math.max(
        0,
        Math.floor(Number(save.lastResetAtUnix ?? 0)),
      ),
      nextResetAtUnix: Math.max(
        0,
        Math.floor(Number(save.nextResetAtUnix ?? 0)),
      ),
    };
  }

  private createEmptySaveState(): VictoryGoldPersistedState {
    return {
      dailyWinsClaimed: 0,
      lastResetAtUnix: 0,
      nextResetAtUnix: 0,
      processedMatchRewardIds: [],
      lastUpdatedUnix: 0,
    };
  }

  private touchSave(save: VictoryGoldPersistedState): void {
    save.lastUpdatedUnix = Math.floor(Date.now() / 1000);
  }

  private async persistSaveState(
    progress: PlayerProgress,
    save: VictoryGoldPersistedState,
  ): Promise<void> {
    progress.victoryGoldStateJson = JSON.stringify(save);
    await this.progressRepo.save(progress);
  }

  private async getOrCreateProgress(userId: number): Promise<PlayerProgress> {
    let progress = await this.progressRepo.findOne({
      where: { user: { id: userId } },
    });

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
      victoryGoldStateJson: JSON.stringify(this.createEmptySaveState()),
    });

    await this.progressRepo.save(progress);
    return progress;
  }

  private normalizeNonEmpty(value: unknown, fallback = ""): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed.length > 0 ? trimmed : fallback;
  }

  private fork(manager: EntityManager): VictoryGoldProgressService {
    return new VictoryGoldProgressService(
      manager.getRepository(PlayerProgress),
      manager.getRepository(PlayerCurrency),
    );
  }
}
