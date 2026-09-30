// src/modules/Store/LootboxStore.ts

import fs from "fs";
import path from "path";
import {
  LootboxesConfig,
  LootboxDefinition,
} from "../DTOs/LootboxConfigDTO.js";

/**
 * LootboxStore:
 * Responsible for loading and exposing lootboxes.json.
 * Provides fast lookups for server-side logic (validation, rolls, etc.).
 */
export class LootboxStore {
  private static config: LootboxesConfig = { lootboxes: [] };

  /**
   * Loads lootboxes.json from the given base directory.
   * Usually baseDir is the Data folder used by other stores.
   */
  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "lootboxes.json");

    if (!fs.existsSync(filePath)) {
      console.warn(
        "[LootboxStore] lootboxes.json not found in Data directory."
      );
      this.config = { lootboxes: [] };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as LootboxesConfig;
      console.log("[LootboxStore] Loaded lootboxes.json");
    } catch (error) {
      console.error(
        "[LootboxStore] Failed to parse lootboxes.json",
        error
      );
      this.config = { lootboxes: [] };
    }
  }

  /**
   * Returns all lootbox definitions loaded from lootboxes.json.
   */
  static getAll(): LootboxDefinition[] {
    return this.config.lootboxes || [];
  }

  /**
   * Finds a lootbox by its lootboxId.
   */
  static findById(lootboxId: string): LootboxDefinition | undefined {
    return this.getAll().find((lb) => lb.lootboxId === lootboxId);
  }
}
