// src/modules/Store/DataStore.ts

import fs from "fs";
import path from "path";

import { GameplaySettingsStore } from "./GameplaySettingsStore.js";
import { CurrencyStore } from "./CurrencyStore.js";
import { ArenaStore } from "./ArenaStore.js";
import { BotStore } from "./BotStore.js";
import { GameConfigStore } from "./GameConfigStore.js";
import { UnitStore } from "./UnitStore.js";
import { LootboxStore } from "./LootboxStore.js";
import { ShopStore } from "./ShopStore.js";
import { MapGridStore } from "./MapGridStore.js";
import { ClanSettingsStore } from "./ClanSettingsStore.js";
import { EmojiSettingsStore } from "./EmojiSettingsStore.js";
import { IAPProductStore } from "./IAPProductStore.js";
import { MatchmakingSettingsStore } from "./MatchmakingSettingsStore.js";
import { BattlePassSettingsStore } from "./BattlePassSettingsStore.js";
import { ChestSlotSettingsStore } from "./ChestSlotSettingsStore.js";
import { TrophyRoadSettingsStore } from "./TrophyRoadSettingsStore.js";
import { VictoryGoldSettingsStore } from "./VictoryGoldSettingsStore.js";
import { ClanWarSettingsStore } from "./ClanWarSettingsStore.js";
import { FriendSettingsStore } from "./FriendSettingsStore.js";

import { GameplaySettingsConfig } from "../DTOs/GameplaySettingsDTO.js";
import { CurrencyDefinition } from "../DTOs/CurrencyDTO.js";
import { ArenaConfig } from "../DTOs/ArenaDTO.js";
import { BotArenaConfig, BotProfileConfig } from "../DTOs/BotSettingsDTO.js";
import { GameConfig } from "../DTOs/GameConfigDTO.js";
import { UnitDefinition } from "../DTOs/UnitConfigDTO.js";
import { ShopConfig, ShopSectionConfig } from "../DTOs/ShopConfigDTO.js";
import { DecodedGridMap } from "../DTOs/MapGridDTO.js";
import { ClanSettingsConfig } from "../DTOs/ClanSettingsDTO.js";
import { EmojiSettingsConfig } from "../DTOs/EmojiSettingsDTO.js";
import { MatchmakingSettingsConfig } from "../DTOs/MatchmakingSettingsDTO.js";

/**
 * DataStore:
 * Thin orchestrator that initializes and exposes config modules.
 */
export class DataStore {
  private static dataDir = path.resolve(process.cwd(), "Data");

  static async init(): Promise<void> {
    await this.ensureDataDir();
    this.reloadAll();
  }

  static async ensureDataDir(): Promise<void> {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
      console.log(`[DataStore] Created Data directory at: ${this.dataDir}`);
    }
  }

  static getDataDir(): string {
    return this.dataDir;
  }

  static reloadAll(): void {
    GameConfigStore.load(this.dataDir);
    GameplaySettingsStore.load(this.dataDir);
    CurrencyStore.load(this.dataDir);
    UnitStore.load(this.dataDir);
    ArenaStore.load(this.dataDir);
    LootboxStore.load(this.dataDir);
    ShopStore.load(this.dataDir);
    IAPProductStore.load(this.dataDir);
    BotStore.load(this.dataDir);
    MapGridStore.load(this.dataDir);
    ClanSettingsStore.load(this.dataDir);
    EmojiSettingsStore.load(this.dataDir);
    MatchmakingSettingsStore.load(this.dataDir);
    BattlePassSettingsStore.load(this.dataDir);
    ChestSlotSettingsStore.load(this.dataDir);
    TrophyRoadSettingsStore.load(this.dataDir);
    VictoryGoldSettingsStore.load(this.dataDir);
    FriendSettingsStore.load(this.dataDir);
    // After currencies / lootboxes / units: it validates reward ids against them.
    ClanWarSettingsStore.load(this.dataDir);
  }

  // --------- Exposed accessors ---------

  static getGameConfig(): GameConfig | null {
    return GameConfigStore.tryGet();
  }

    /**
   * Returns gameplay settings config or null when gameplay_settings.json has not been loaded.
   */
  static getGameplaySettings(): GameplaySettingsConfig | null {
    return GameplaySettingsStore.tryGet();
  }

  static getCurrencies(): CurrencyDefinition[] {
    return CurrencyStore.getAll();
  }

  static getUnits(): UnitDefinition[] {
    return UnitStore.getAll();
  }

  static getArenas(): ArenaConfig[] {
    return ArenaStore.getAll();
  }

  static resolveArenaForTrophies(trophies: number): ArenaConfig | undefined {
    return ArenaStore.resolveArenaForTrophies(trophies);
  }

  static getBotArenaConfigs(): BotArenaConfig[] {
    return BotStore.getAllArenas();
  }

  static pickBotForTrophies(
    trophies: number
  ): { arenaConfig: BotArenaConfig; bot: BotProfileConfig } | null {
    return BotStore.pickRandomBotForTrophies(trophies);
  }

  /**
   * Returns the full shop configuration or null when shop.json has not been loaded.
   */
  static getShopConfig(): ShopConfig | null {
    return ShopStore.tryGet();
  }

  /**
   * Returns all shop sections (or an empty array when shop.json is missing).
   */
  static getShopSections(): ShopSectionConfig[] {
    return ShopStore.getSections();
  }

  /**
   * Convenience method to find a shop section by id.
   */
  static findShopSection(sectionId: string): ShopSectionConfig | undefined {
    return ShopStore.findSectionById(sectionId);
  }

   /**
   * Returns all decoded grid maps (one per arena scene that has a PlacementGrid).
   */
  static getGridMaps(): DecodedGridMap[] {
    return MapGridStore.getAll();
  }

  /**
   * Finds a decoded grid map by its Unity scene name.
   * Returns undefined when not found.
   */
 /** Wrapper used by BattleRoom to find grid by arenaId/sceneName. */
  static findGridMapBySceneName(sceneName: string): DecodedGridMap | undefined {
    return MapGridStore.findBySceneName(sceneName);
  }

  /** Returns clan settings config or null when clan_settings.json has not been loaded. */
  static getClanSettings(): ClanSettingsConfig | null {
    return ClanSettingsStore.tryGet();
  }

  /** Returns emoji settings config or null when emoji_settings.json has not been loaded. */
  static getEmojiSettings(): EmojiSettingsConfig | null {
    return EmojiSettingsStore.tryGet();
  }

  /** Returns matchmaking settings config or null when matchmaking_settings.json has not been loaded. */
  static getMatchmakingSettings(): MatchmakingSettingsConfig | null {
    return MatchmakingSettingsStore.tryGet();
  }

  static getBattlePassSettings() {
    return BattlePassSettingsStore.tryGet();
  }

  static getChestSlotSettings() {
    return ChestSlotSettingsStore.tryGet();
  }

  static getTrophyRoadSettings() {
    return TrophyRoadSettingsStore.tryGet();
  }

  static getVictoryGoldSettings() {
    return VictoryGoldSettingsStore.tryGet();
  }

  static getClanWarSettings() {
    return ClanWarSettingsStore.tryGet();
  }
}

// Re-exports for backward compatibility (old imports from "./Store/DataStore.js")
export { GameConfigStore } from "./GameConfigStore.js";
export { GameplaySettingsStore } from "./GameplaySettingsStore.js";
export { UnitStore } from "./UnitStore.js";
