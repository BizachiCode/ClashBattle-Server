// src/modules/Store/BotStore.ts

import fs from "fs";
import path from "path";
import { BotsConfig, BotArenaConfig, BotProfileConfig } from "../DTOs/BotSettingsDTO.js";

/**
 * BotStore:
 * Responsible for loading and exposing bots.json and providing helper selectors.
 */
export class BotStore {
  private static config: BotsConfig = { arenas: [] };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "bots.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[BotStore] bots.json not found in Data directory.");
      this.config = { arenas: [] };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as BotsConfig;
      console.log("[BotStore] Loaded bots.json");
    } catch (error) {
      console.error("[BotStore] Failed to parse bots.json", error);
      this.config = { arenas: [] };
    }
  }

  static getAllArenas(): BotArenaConfig[] {
    return this.config.arenas || [];
  }

  static getArenaConfigsForId(arenaId: string): BotArenaConfig[] {
    return this.getAllArenas().filter((a) => a.arenaId === arenaId);
  }

  /**
   * Picks one bot configuration for the given trophy amount.
   * It searches the first arena range that contains the trophy value and
   * then chooses a random bot inside it.
   */
  static pickRandomBotForTrophies(
    trophies: number
  ): { arenaConfig: BotArenaConfig; bot: BotProfileConfig } | null {
    const candidates = this.getAllArenas().filter(
      (cfg) =>
        trophies >= cfg.minTrophies &&
        trophies <= cfg.maxTrophies &&
        cfg.bots &&
        cfg.bots.length > 0
    );

    if (candidates.length === 0) {
      return null;
    }

    const arenaCfg = candidates[Math.floor(Math.random() * candidates.length)];
    const bot = arenaCfg.bots[Math.floor(Math.random() * arenaCfg.bots.length)];
    return { arenaConfig: arenaCfg, bot };
  }

  /**
   * Picks the bot opponent of a bot match. Same rule as the offline
   * `BotMatchHelper.TrySelectBotProfile` (keep both in sync), first tier that
   * has bots wins, random bot inside it:
   *  1) bots of the player's arena whose trophy range contains the trophies,
   *  2) any bot of that arena,
   *  3) bots of any arena whose trophy range contains the trophies,
   *  4) any bot at all (so a missing arena entry never strands the player).
   */
  static pickBotForArenaAndTrophies(
    arenaId: string,
    trophies: number,
  ): BotProfileConfig | null {
    const arenas = this.getAllArenas().filter((a) => a.bots && a.bots.length > 0);
    if (!arenas.length) return null;

    const inRange = (a: BotArenaConfig) => trophies >= a.minTrophies && trophies <= a.maxTrophies;
    const tiers: Array<(a: BotArenaConfig) => boolean> = [
      (a) => a.arenaId === arenaId && inRange(a),
      (a) => a.arenaId === arenaId,
      (a) => inRange(a),
      () => true,
    ];

    for (const accept of tiers) {
      const candidates = arenas.filter(accept).flatMap((a) => a.bots);
      if (candidates.length > 0) {
        return candidates[Math.floor(Math.random() * candidates.length)];
      }
    }
    return null;
  }
}
