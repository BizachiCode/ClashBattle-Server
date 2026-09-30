// src/modules/Store/ShopStore.ts

import fs from "fs";
import path from "path";
import {
  ShopConfig,
  ShopSectionConfig,
} from "../DTOs/ShopConfigDTO.js";

/**
 * ShopStore:
 * Responsible for loading and exposing shop.json.
 * Provides access to the full shop configuration and helper lookups.
 */
export class ShopStore {
  private static config: ShopConfig | null = null;

  /**
   * Loads shop.json from the given base directory.
   * Typically baseDir is the Data folder managed by DataStore.
   */
  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "shop.json");

    if (!fs.existsSync(filePath)) {
      console.warn("[ShopStore] shop.json not found in Data directory.");
      this.config = null;
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as ShopConfig;
      console.log("[ShopStore] Loaded shop.json");
    } catch (error) {
      console.error("[ShopStore] Failed to parse shop.json", error);
      this.config = null;
    }
  }

  /**
   * Returns the entire shop configuration object or null if not loaded.
   */
  static tryGet(): ShopConfig | null {
    return this.config;
  }

  /**
   * Returns all shop sections.
   * When no config is loaded, returns an empty array.
   */
  static getSections(): ShopSectionConfig[] {
    return this.config?.sections ?? [];
  }

  /**
   * Finds a section by its sectionId.
   */
  static findSectionById(sectionId: string): ShopSectionConfig | undefined {
    return this.getSections().find((section) => section.sectionId === sectionId);
  }

  /**
   * Returns all sections that are marked as daily card rotation sections.
   */
  static getDailyRotationSections(): ShopSectionConfig[] {
    return this.getSections().filter(
      (section) => section.isDailyCardRotationSection
    );
  }
}
