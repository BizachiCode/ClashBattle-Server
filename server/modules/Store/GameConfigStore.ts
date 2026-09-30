// src/modules/Store/GameConfigStore.ts

import fs from "fs";
import path from "path";
import { GameConfig } from "../DTOs/GameConfigDTO.js";

/**
 * GameConfigStore:
 * Responsible for loading and exposing game_config.json.
 */
export class GameConfigStore {
  private static config: GameConfig | null = null;

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "game_config.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[GameConfigStore] game_config.json not found in Data directory.");
      this.config = null;
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as GameConfig;
      console.log("[GameConfigStore] Loaded game_config.json");
    } catch (error) {
      console.error("[GameConfigStore] Failed to parse game_config.json", error);
      this.config = null;
    }
  }

  static get(): GameConfig {
    if (!this.config) {
      throw new Error(
        "GameConfig is not loaded. Ensure DataStore.init() was called and game_config.json is present."
      );
    }
    return this.config;
  }

  static tryGet(): GameConfig | null {
    return this.config;
  }
}
