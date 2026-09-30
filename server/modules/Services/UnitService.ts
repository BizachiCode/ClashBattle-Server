import { Repository } from "typeorm";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";

import { GameConfigStore, UnitStore } from "../Store/DataStore.js";
import { UnitDefinition } from "../DTOs/UnitConfigDTO.js";

import { UnitDto, UnitUpgradeResultDto } from "../DTOs/UnitDTO.js";
import { toUnitDTO, toUnitsDTO } from "../Mappers/UnitDTOMapper.js";
import { MonetizationService } from "./MonetizationService.js";

export class UnitService {
  private readonly monetization: MonetizationService;

  constructor(
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly currencyRepo: Repository<PlayerCurrency>
  ) {
    this.monetization = new MonetizationService(currencyRepo);
  }

  // ----------------------------------------------------
  // Public API
  // ----------------------------------------------------

  /** Returns all units that the user owns. */
  async getUnits(userId: number): Promise<UnitDto[]> {
    const rows = await this.unitRepo.find({
      where: { user: { id: userId } },
    });

    return toUnitsDTO(rows);
  }

  /** Adds copies/shards to a unit (creating it if needed). */
  async addCopies(
    userId: number,
    unitId: string,
    amount: number
  ): Promise<UnitDto> {
    this.validateAmount(amount);
    this.validateUnitExists(unitId);

    let entry = await this.unitRepo.findOne({
      where: { user: { id: userId }, unitId },
    });

    // Create unit if the user does not own it yet
    if (!entry) {
      entry = this.unitRepo.create({
        user: { id: userId } as any,
        unitId,
        level: 1,
        copies: 0,
      });
    }

    entry.copies += amount;
    await this.unitRepo.save(entry);

    return toUnitDTO(entry);
  }

  /** Directly sets a unit level (typically for debug or admin tools). */
  async setLevel(
    userId: number,
    unitId: string,
    level: number
  ): Promise<UnitDto> {
    const def = this.validateUnitExists(unitId);
    const maxLevel = UnitService.cardMaxLevel(def);

    if (level < 1 || level > maxLevel) {
      throw new Error("INVALID_LEVEL");
    }

    const entry = await this.getUnitOrFail(userId, unitId);

    entry.level = level;
    await this.unitRepo.save(entry);

    return toUnitDTO(entry);
  }

  /**
   * Upgrades a unit by consuming both copies/shards and currency.
   * - Copy requirements are read from GameConfigStore.copiesPerRarity by rarity and level.
   * - Currency cost and currencyId are read from UnitStore (units.json) per level.
   */
  async upgradeByCopies(userId: number, unitId: string): Promise<UnitUpgradeResultDto> {
    return this.unitRepo.manager.transaction(async (txManager) => {
      const txService = new UnitService(
        txManager.getRepository(PlayerUnit),
        txManager.getRepository(PlayerCurrency),
      );
      const txProfileRepo = txManager.getRepository(PlayerProfile);
      return txService.upgradeByCopiesInternal(userId, unitId, txProfileRepo);
    });
  }

  private async upgradeByCopiesInternal(
    userId: number,
    unitId: string,
    profileRepo: Repository<PlayerProfile>,
  ): Promise<UnitUpgradeResultDto> {
    const def = this.validateUnitExists(unitId);
    const maxLevel = UnitService.cardMaxLevel(def);

    const entry = await this.getUnitOrFail(userId, unitId);

    if (entry.level >= maxLevel) {
      throw new Error("ALREADY_MAX");
    }

    const nextLevel = entry.level + 1;

    // --- Copies requirement (by rarity curve) ---
    const requiredCopies = this.getCopiesRequiredForUpgrade(def, nextLevel);
    if (requiredCopies > 0 && entry.copies < requiredCopies) {
      throw new Error("NOT_ENOUGH_COPIES");
    }

    // --- Currency requirement (per level config) ---
    // A level without a cost (or without a currency) is a data error, never a
    // free upgrade: the Unity exporter refuses such data, this is the backstop.
    const { currencyId, cost, configured } = this.getUpgradeCurrencyCost(def, nextLevel);
    if (!configured || !currencyId) {
      throw new Error("UPGRADE_COST_NOT_CONFIGURED");
    }

    await this.monetization.spendCurrency(userId, currencyId, cost);

    // Finally consume copies and apply level up
    if (requiredCopies > 0) {
      entry.copies -= requiredCopies;
    }

    entry.level = nextLevel;
    await this.unitRepo.save(entry);

    // --- Account XP reward ---
    // Rarity-based curve exported by Unity from ProgressSettings. If the
    // curve is missing or the player is already at max account level the
    // XP grant becomes a no-op, but we still return the current profile
    // so the client can keep its local cache in sync.
    const expAwarded = this.getAccountExpForUpgrade(def, nextLevel);
    const profileSummary = await this.applyAccountExp(
      profileRepo,
      userId,
      expAwarded,
    );

    return {
      unit: toUnitDTO(entry),
      profile: profileSummary,
      expAwarded,
    };
  }

  // ----------------------------------------------------
  // Private Helpers - DB
  // ----------------------------------------------------

  /** Gets a unit entry or throws if the user does not own it. */
  private async getUnitOrFail(
    userId: number,
    unitId: string
  ): Promise<PlayerUnit> {
    const entry = await this.unitRepo.findOne({
      where: { user: { id: userId }, unitId },
    });

    if (!entry) {
      throw new Error("UNIT_NOT_OWNED");
    }

    return entry;
  }

  /** Validates that a unit definition exists in the game data. */
  private validateUnitExists(unitId: string): UnitDefinition {
    const def = UnitStore.findById(unitId);
    if (!def) {
      throw new Error("INVALID_UNIT");
    }
    return def;
  }

  /** Ensures positive amounts. */
  private validateAmount(amount: number): void {
    if (amount <= 0) {
      throw new Error("INVALID_AMOUNT");
    }
  }

  // ----------------------------------------------------
  // Private Helpers - Upgrade Logic
  // ----------------------------------------------------

  /**
   * Returns how many copies are required to upgrade INTO nextLevel,
   * based on rarity curves exported in game_config.json.
   *
   * Example (Common curve):
   * - index 0 => Level 1 -> 2
   * - index 1 => Level 2 -> 3
   * So for nextLevel = 2 we use index 0, for nextLevel = 3 we use index 1, etc.
   */
  private getCopiesRequiredForUpgrade(
    def: UnitDefinition,
    nextLevel: number
  ): number {
    const cfg = GameConfigStore.tryGet();
    if (!cfg || !cfg.copiesPerRarity) {
      return 0;
    }

    const rarityKey = (def.rarity || "").toLowerCase();

    let curve: number[] | undefined;
    switch (rarityKey) {
      case "common":
        curve = cfg.copiesPerRarity.common;
        break;
      case "rare":
        curve = cfg.copiesPerRarity.rare;
        break;
      case "epic":
        curve = cfg.copiesPerRarity.epic;
        break;
      case "legendary":
        curve = cfg.copiesPerRarity.legendary;
        break;
      default:
        // Fallback to common curve if rarity is unknown
        curve = cfg.copiesPerRarity.common;
        break;
    }

    if (!curve || curve.length === 0) {
      return 0;
    }

    // nextLevel 2 => index 0, nextLevel 3 => index 1, ...
    const index = Math.max(0, nextLevel - 2);

    if (index < curve.length) {
      return Math.max(0, curve[index]);
    }

    // If the requested level is beyond the configured curve,
    // reuse the last entry as a simple fallback.
    return Math.max(0, curve[curve.length - 1]);
  }

  /**
   * Looks up the account-XP reward for upgrading a card of the given rarity
   * INTO `nextLevel`. Index 0 of the curve corresponds to L1->L2, index 1 to
   * L2->L3, and so on. Returns 0 when no curve is configured for the rarity.
   */
  private getAccountExpForUpgrade(def: UnitDefinition, nextLevel: number): number {
    if (nextLevel <= 1) return 0;

    const cfg = GameConfigStore.tryGet();
    if (!cfg || !cfg.accountExpPerRarity) return 0;

    const rarityKey = (def.rarity || "").toLowerCase();
    let curve: number[] | undefined;
    switch (rarityKey) {
      case "common": curve = cfg.accountExpPerRarity.common; break;
      case "rare": curve = cfg.accountExpPerRarity.rare; break;
      case "epic": curve = cfg.accountExpPerRarity.epic; break;
      case "legendary": curve = cfg.accountExpPerRarity.legendary; break;
      default: curve = cfg.accountExpPerRarity.common; break;
    }

    if (!curve || curve.length === 0) return 0;

    const index = Math.max(0, nextLevel - 2);
    if (index < curve.length) return Math.max(0, curve[index]);
    return Math.max(0, curve[curve.length - 1]);
  }

  /**
   * Adds `amount` XP to the player's profile, rolling over levels using the
   * `expPerLevel` curve from game_config.json. Caps at `playerMaxLevel` and
   * discards any overflow XP at the cap. Returns the latest {level, exp}
   * even when `amount` is 0 (so the caller always has fresh values to ship
   * back to the client).
   */
  private async applyAccountExp(
    profileRepo: Repository<PlayerProfile>,
    userId: number,
    amount: number,
  ): Promise<{ level: number; exp: number } | null> {
    const profile = await profileRepo.findOne({
      where: { user: { id: userId } },
    });
    if (!profile) return null;

    if (amount <= 0) {
      return { level: profile.level, exp: profile.exp };
    }

    const cfg = GameConfigStore.tryGet();
    const maxLevel = Math.max(1, cfg?.playerMaxLevel ?? 13);
    const expPerLevel = cfg?.expPerLevel ?? [];

    let level = Math.max(1, profile.level);
    let exp = Math.max(0, profile.exp) + amount;

    while (level < maxLevel) {
      const threshold = this.getExpThreshold(expPerLevel, level);
      if (exp < threshold) break;
      exp -= threshold;
      level += 1;
    }

    // At max level, discard any overflow XP - the bar shows full at the cap.
    if (level >= maxLevel) {
      level = maxLevel;
      exp = 0;
    }

    profile.level = level;
    profile.exp = exp;
    await profileRepo.save(profile);

    return { level, exp };
  }

  private getExpThreshold(expPerLevel: number[], level: number): number {
    if (expPerLevel && expPerLevel.length > 0) {
      const index = Math.max(0, level - 1); // L1->L2 at index 0
      if (index < expPerLevel.length) {
        const v = expPerLevel[index];
        if (v > 0) return v;
      }
      const last = expPerLevel[expPerLevel.length - 1];
      if (last > 0) return last;
    }
    // Fallback linear curve matches Unity-side ProgressSettings.GetExpToNextLevel.
    return 100 + (level - 1) * 25;
  }

  /**
   * Resolves which currency and how much must be paid to upgrade into nextLevel.
   *
   * In the new units.json schema, the Unity client exports:
   * - upgradeCostPerLevel: numeric array (index 0 = level 1 -> 2, index 1 = 2 -> 3, ...)
   * - upgradeCurrencyId: single currency id used for all upgrades of this unit.
   *
   * The UnitStore encapsulates the mapping between nextLevel and the array index.
   */
  private getUpgradeCurrencyCost(
    def: UnitDefinition,
    nextLevel: number
  ): { currencyId: string | null; cost: number; configured: boolean } {
    return UnitStore.getUpgradeCostIntoLevel(def.id, nextLevel);
  }

  /**
   * Card max level = economy.maxLevel (at least 1), the same rule as the Unity
   * client (UnitUpgradeMath). The player level cap is a different setting.
   */
  static cardMaxLevel(def: UnitDefinition): number {
    const v = Number(def.economy?.maxLevel);
    return Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1;
  }
}
