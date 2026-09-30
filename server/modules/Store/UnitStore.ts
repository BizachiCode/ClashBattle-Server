// src/modules/Store/UnitStore.ts

import fs from "fs";
import path from "path";
import {
  UnitsConfig,
  UnitDefinition,
  UnitBattleStatsConfig,
} from "../DTOs/UnitConfigDTO.js";

/**
 * UnitStore:
 * Responsible for loading and exposing units.json.
 * Also provides helpers for upgrade economy and per-level battle stats.
 */
export class UnitStore {
  private static config: UnitsConfig = { units: [] };

  /**
   * Loads units.json from the given base directory.
   */
  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "units.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[UnitStore] units.json not found in Data directory.");
      this.config = { units: [] };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as UnitsConfig;
      this.normalizeFirstAttackHitTime(this.config);
      console.log("[UnitStore] Loaded units.json");
    } catch (error) {
      console.error("[UnitStore] Failed to parse units.json", error);
      this.config = { units: [] };
    }
  }

  /**
   * firstAttackHitTime: 0 or negative means "inherit attackHitTime" (same
   * rule as Unity's UnitStatsResolver and the Offline simulator). Normalized
   * to -1 here so the battle code never reads 0 as an instant first hit.
   */
  static normalizeFirstAttackHitTime(config: UnitsConfig): void {
    for (const unit of config.units || []) {
      for (const stats of unit.battleStats || []) {
        const v = Number(stats.firstAttackHitTime);
        if (!Number.isFinite(v) || v <= 0) stats.firstAttackHitTime = -1;
      }
    }
  }

  /**
   * Returns all unit definitions loaded from units.json.
   */
  static getAll(): UnitDefinition[] {
    return this.config.units || [];
  }

  /**
   * Finds a unit by its id, or undefined when not found.
   */
  static findById(id: string): UnitDefinition | undefined {
    return this.getAll().find((u) => u.id === id);
  }

  /**
   * Returns the maximum level for the given unit, or 1 when unknown.
   */
  static getMaxLevel(unitId: string): number {
    const def = this.findById(unitId);
    if (!def) {
      return 1;
    }
    return def.economy?.maxLevel ?? 1;
  }

  /**
   * Returns the fully resolved battle stats for a unit at a specific level.
   * Levels are clamped to [1, maxLevel]. Returns undefined if the unit
   * is not found or has no stats for the requested level.
   */
  static getBattleStats(
    unitId: string,
    level: number
  ): UnitBattleStatsConfig | undefined {
    const def = this.findById(unitId);
    if (!def) {
      return undefined;
    }

    const maxLevel = def.economy?.maxLevel ?? 1;
    const clampedLevel = Math.min(Math.max(level, 1), maxLevel);

    return def.battleStats.find((s) => s.level === clampedLevel);
  }

  /**
   * Returns the upgrade cost and currency to go INTO the specified level.
   *
   * Example:
   * - input: targetLevel = 2 => cost for 1 -> 2
   * - input: targetLevel = 3 => cost for 2 -> 3
   *
   * `configured` is false when the level has no cost entry, a cost of 0 or
   * no upgrade currency: callers must refuse the upgrade (never free).
   */
  static getUpgradeCostIntoLevel(
    unitId: string,
    targetLevel: number
  ): { cost: number; currencyId: string | null; configured: boolean } {
    const def = this.findById(unitId);
    if (!def) {
      return { cost: 0, currencyId: null, configured: false };
    }

    const currencyId = def.upgradeCurrencyId ? String(def.upgradeCurrencyId) : null;
    const maxLevel = def.economy?.maxLevel ?? 1;
    if (targetLevel <= 1 || targetLevel > maxLevel) {
      return { cost: 0, currencyId, configured: false };
    }

    // index 0 = cost for 1 -> 2, index 1 = 2 -> 3, etc.
    const index = targetLevel - 2;
    const arr = def.upgradeCostPerLevel || [];
    const raw = index >= 0 && index < arr.length ? Number(arr[index]) : 0;
    const cost = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;

    return {
      cost,
      currencyId,
      configured: cost > 0 && !!currencyId,
    };
  }
}
