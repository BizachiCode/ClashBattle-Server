import fs from "fs";
import path from "path";

export interface ChestTypeConfig {
  chestId: string;
  displayName: string;
  lootboxId: string;
}

export interface ChestSlotSettingsConfig {
  dailyChestLimit: number;
  chestTypes: ChestTypeConfig[];
  chestCycle: string[];
}

/** ChestSlotSettings script defaults: a missing file or key behaves like a fresh asset. */
const DEFAULT_SETTINGS: ChestSlotSettingsConfig = {
  dailyChestLimit: 3,
  chestTypes: [],
  chestCycle: [],
};

/** Merges a (possibly partial) chest_slot_settings.json over the defaults, key by key. */
export function normalizeChestSlotSettings(raw: unknown): ChestSlotSettingsConfig {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const limit = Number(src.dailyChestLimit);
  const types = Array.isArray(src.chestTypes) ? (src.chestTypes as unknown[]) : [];
  const cycle = Array.isArray(src.chestCycle) ? (src.chestCycle as unknown[]) : [];
  return {
    // Unity clamps the field with [Range(1, 8)].
    dailyChestLimit: Number.isFinite(limit) && src.dailyChestLimit !== null && src.dailyChestLimit !== ""
      ? Math.min(8, Math.max(1, Math.floor(limit)))
      : DEFAULT_SETTINGS.dailyChestLimit,
    chestTypes: types
      .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
      .filter((t) => typeof t.chestId === "string" && t.chestId.length > 0)
      .map((t) => ({
        chestId: String(t.chestId),
        displayName: typeof t.displayName === "string" ? t.displayName : String(t.chestId),
        lootboxId: typeof t.lootboxId === "string" ? t.lootboxId : "",
      })),
    chestCycle: cycle.filter((c): c is string => typeof c === "string" && c.length > 0),
  };
}

export class ChestSlotSettingsStore {
  private static config: ChestSlotSettingsConfig = { ...DEFAULT_SETTINGS };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "chest_slot_settings.json");
    if (!fs.existsSync(filePath)) {
      console.warn(
        "[ChestSlotSettingsStore] chest_slot_settings.json not found, using defaults.",
      );
      this.config = { ...DEFAULT_SETTINGS };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      this.config = normalizeChestSlotSettings(JSON.parse(raw));
      console.log("[ChestSlotSettingsStore] Loaded chest_slot_settings.json");
    } catch (error) {
      console.error(
        "[ChestSlotSettingsStore] Failed to parse chest_slot_settings.json",
        error,
      );
      this.config = { ...DEFAULT_SETTINGS };
    }
  }

  /** Test hook: replaces the active settings (normalized like a loaded file). */
  static set(raw: unknown): void {
    this.config = normalizeChestSlotSettings(raw);
  }

  static get(): ChestSlotSettingsConfig {
    return this.config;
  }

  static tryGet(): ChestSlotSettingsConfig | null {
    return this.config ?? null;
  }

  static getChestType(chestId: string): ChestTypeConfig | undefined {
    return this.config.chestTypes.find((c) => c.chestId === chestId);
  }
}
