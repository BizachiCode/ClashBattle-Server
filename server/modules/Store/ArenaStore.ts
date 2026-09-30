// src/modules/Store/ArenaStore.ts

import fs from "fs";
import path from "path";
import { ArenasConfig, ArenaConfig } from "../DTOs/ArenaDTO.js";

/**
 * ArenaStore:
 * Responsible for loading and exposing arenas.json.
 */
export class ArenaStore {
  private static config: ArenasConfig = { arenas: [] };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "arenas.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[ArenaStore] arenas.json not found in Data directory.");
      this.config = { arenas: [] };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as ArenasConfig;
      console.log("[ArenaStore] Loaded arenas.json");
    } catch (error) {
      console.error("[ArenaStore] Failed to parse arenas.json", error);
      this.config = { arenas: [] };
    }
  }

  static getAll(): ArenaConfig[] {
    return this.config.arenas || [];
  }

  static findById(arenaId: string): ArenaConfig | undefined {
    return this.getAll().find((a) => a.arenaId === arenaId);
  }

  /**
   * Resolves the current arena for a given trophy amount using the same rule
   * as GameInstance.GetCurrentArenaForTrophies:
   * "highest arena whose trophiesRequired <= trophies".
   */
  static resolveArenaForTrophies(trophies: number): ArenaConfig | undefined {
    let best: ArenaConfig | undefined;
    let bestRequirement = Number.MIN_SAFE_INTEGER;

    for (const arena of this.getAll()) {
      if (trophies >= arena.trophiesRequired && arena.trophiesRequired > bestRequirement) {
        bestRequirement = arena.trophiesRequired;
        best = arena;
      }
    }

    return best;
  }

  /** Index (in arenas.json order) of the arena for a trophy amount; 0 when none matches. */
  static resolveArenaIndexForTrophies(trophies: number): number {
    const arena = this.resolveArenaForTrophies(trophies);
    return arena ? Math.max(0, this.getAll().indexOf(arena)) : 0;
  }
}
