import { EntityManager, Repository } from "typeorm";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import {
  ChestSlotSettingsConfig,
  ChestSlotSettingsStore,
} from "../Store/ChestSlotSettingsStore.js";
import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";
import { ProgressionRewardService } from "./ProgressionRewardService.js";

/**
 * Daily chest state shipped to the client.
 *
 * The system is intentionally minimal:
 *  - One chest is granted per match win, capped at `dailyChestLimit` per UTC day.
 *  - Chests are opened instantly via {@link ChestSlotProgressService.openChest}
 *    - no unlock timers, no gem skip.
 *  - Counts reset on the first request of a new UTC day.
 */
export interface ChestSlotSaveState {
  dailyDate: string; // YYYY-MM-DD UTC
  awardedToday: number;
  availableChestIds: string[];
}

interface ChestSlotPersistedState extends ChestSlotSaveState {
  processedMatchRewardIds: string[];
  lastUpdatedUnix: number;
}

export interface ChestSlotOpenResultDTO {
  save: ChestSlotSaveState;
  openedChestId: string;
  lootboxRoll: LootboxRollResultDTO | null;
}

export interface ChestSlotMatchRewardPersistenceResult {
  save: ChestSlotSaveState;
  awardedChestId: string;
  applied: boolean;
}

const PROCESSED_MATCH_REWARD_HISTORY_LIMIT = 20;

export class ChestSlotProgressService {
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

  async getSaveData(userId: number): Promise<ChestSlotSaveState> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const progress = await service.getOrCreateProgress(userId);
      const save = service.deserializeSaveState(progress.chestSlotStateJson);
      const changed = service.ensureFreshDay(save);

      if (changed) {
        await service.persistSaveState(progress, save);
      }

      return service.toPublicSaveState(save);
    });
  }

  /**
   * Awards one daily chest if the player won and the daily cap hasn't been
   * hit. Idempotent per match - repeated calls with the same matchId are
   * recorded but only award once. Non-win results are no-ops.
   */
  async registerMatchReward(
    userId: number,
    matchId: string,
    opts: { isWin: boolean },
  ): Promise<ChestSlotMatchRewardPersistenceResult> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const settings = ChestSlotSettingsStore.get();
      const normalizedMatchId = service.normalizeNonEmpty(matchId);
      const progress = await service.getOrCreateProgress(userId);
      const save = service.deserializeSaveState(progress.chestSlotStateJson);
      let changed = service.ensureFreshDay(save);
      let applied = false;
      let awardedChestId = "";

      if (!opts.isWin || !normalizedMatchId) {
        if (changed) {
          await service.persistSaveState(progress, save);
        }
        return {
          save: service.toPublicSaveState(save),
          awardedChestId,
          applied,
        };
      }

      if (!service.isMatchRewardProcessed(save, normalizedMatchId)) {
        awardedChestId = service.tryAwardNextChest(save, settings);
        applied = awardedChestId.length > 0;
        changed = service.markProcessedMatchReward(save, normalizedMatchId) || changed;
        service.touchSave(save);
      }

      if (changed) {
        await service.persistSaveState(progress, save);
      }

      return {
        save: service.toPublicSaveState(save),
        awardedChestId,
        applied,
      };
    });
  }

  /**
   * Opens the available chest at the given slot index. Pops it from
   * `availableChestIds` and rolls the associated lootbox.
   */
  async openChest(
    userId: number,
    slotIndex: number,
  ): Promise<ChestSlotOpenResultDTO> {
    return this.progressRepo.manager.transaction(async (manager) => {
      const service = this.fork(manager);
      const settings = ChestSlotSettingsStore.get();
      const progress = await service.getOrCreateProgress(userId);
      const save = service.deserializeSaveState(progress.chestSlotStateJson);
      let changed = service.ensureFreshDay(save);

      if (
        !Number.isFinite(slotIndex) ||
        slotIndex < 0 ||
        slotIndex >= save.availableChestIds.length
      ) {
        throw new Error("INVALID_SLOT");
      }

      const openedChestId = service.normalizeNonEmpty(
        save.availableChestIds[slotIndex],
      );
      if (!openedChestId) {
        throw new Error("INVALID_CHEST");
      }

      const chestType = settings.chestTypes?.find(
        (entry) => entry?.chestId === openedChestId,
      );
      const lootboxId = service.normalizeNonEmpty(
        chestType?.lootboxId,
        openedChestId,
      );
      if (!lootboxId) {
        throw new Error("INVALID_CHEST_LOOTBOX");
      }

      const lootboxRoll = await service.rewards.openLootboxAndGrant(
        userId,
        lootboxId,
        "CHESTSLOT",
      );

      save.availableChestIds.splice(slotIndex, 1);
      service.touchSave(save);
      changed = true;

      if (changed) {
        await service.persistSaveState(progress, save);
      }

      return {
        save: service.toPublicSaveState(save),
        openedChestId,
        lootboxRoll,
      };
    });
  }

  // -------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------

  private tryAwardNextChest(
    save: ChestSlotPersistedState,
    settings: ChestSlotSettingsConfig,
  ): string {
    const limit = Math.max(1, Math.floor(Number(settings.dailyChestLimit ?? 3)));
    if (save.awardedToday >= limit) return "";

    const chestId = this.resolveNextChestFromCycle(save.awardedToday, settings);
    if (!chestId) return "";

    save.availableChestIds.push(chestId);
    save.awardedToday += 1;
    return chestId;
  }

  private resolveNextChestFromCycle(
    awardIndex: number,
    settings: ChestSlotSettingsConfig,
  ): string {
    const cycle = Array.isArray(settings.chestCycle) ? settings.chestCycle : [];
    if (cycle.length > 0) {
      const idx = ((awardIndex % cycle.length) + cycle.length) % cycle.length;
      const chestId = this.normalizeNonEmpty(cycle[idx]);
      if (chestId) return chestId;
    }
    // Fallback: first configured chest type.
    return this.normalizeNonEmpty(settings.chestTypes?.[0]?.chestId, "");
  }

  /**
   * Starts a new UTC day when the persisted date is older than today.
   * Earned chests the player did not open are KEPT (Clash Royale keeps earned
   * chests): they fill the first slots of the new day, so they count toward
   * today's dailyChestLimit (full slots = no new chest). Same rule as the
   * Unity ChestSlotService. Returns whether anything changed.
   */
  private ensureFreshDay(save: ChestSlotPersistedState): boolean {
    const today = this.todayUtc();
    if (save.dailyDate === today) return false;

    const settings = ChestSlotSettingsStore.get();
    const limit = Math.max(1, Math.floor(Number(settings.dailyChestLimit ?? 3)));
    const carried = (save.availableChestIds ?? []).slice(0, limit);

    save.dailyDate = today;
    save.availableChestIds = carried;
    save.awardedToday = carried.length;
    this.touchSave(save);
    return true;
  }

  private isMatchRewardProcessed(
    save: ChestSlotPersistedState,
    matchId: string,
  ): boolean {
    return save.processedMatchRewardIds.includes(matchId);
  }

  private markProcessedMatchReward(
    save: ChestSlotPersistedState,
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
  ): ChestSlotPersistedState {
    const fallback = this.createEmptySaveState();
    if (!raw || !raw.trim()) {
      return fallback;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<ChestSlotPersistedState> | null;
      return {
        dailyDate: this.normalizeNonEmpty(parsed?.dailyDate),
        awardedToday: Math.max(0, Math.floor(Number(parsed?.awardedToday ?? 0))),
        availableChestIds: Array.isArray(parsed?.availableChestIds)
          ? parsed!.availableChestIds
              .map((id) => this.normalizeNonEmpty(id))
              .filter((id) => id.length > 0)
          : [],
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

  private toPublicSaveState(save: ChestSlotPersistedState): ChestSlotSaveState {
    return {
      dailyDate: save.dailyDate,
      awardedToday: save.awardedToday,
      availableChestIds: [...save.availableChestIds],
    };
  }

  private createEmptySaveState(): ChestSlotPersistedState {
    return {
      dailyDate: "",
      awardedToday: 0,
      availableChestIds: [],
      processedMatchRewardIds: [],
      lastUpdatedUnix: 0,
    };
  }

  private touchSave(save: ChestSlotPersistedState): void {
    save.lastUpdatedUnix = Math.floor(Date.now() / 1000);
  }

  private async persistSaveState(
    progress: PlayerProgress,
    save: ChestSlotPersistedState,
  ): Promise<void> {
    progress.chestSlotStateJson = JSON.stringify(save);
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
      chestSlotStateJson: JSON.stringify(this.createEmptySaveState()),
    });

    await this.progressRepo.save(progress);
    return progress;
  }

  private normalizeNonEmpty(value: unknown, fallback = ""): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed.length > 0 ? trimmed : fallback;
  }

  private todayUtc(): string {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const day = String(now.getUTCDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  private fork(manager: EntityManager): ChestSlotProgressService {
    return new ChestSlotProgressService(
      manager.getRepository(PlayerProgress),
      manager.getRepository(PlayerCurrency),
      manager.getRepository(PlayerUnit),
      manager.getRepository(PlayerLootboxLog),
    );
  }
}
