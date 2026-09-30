// src/modules/Store/CurrencyStore.ts

import fs from "fs";
import path from "path";
import { CurrencyDefinition,CurrenciesConfig } from "../DTOs/CurrencyDTO.js";

/**
 * CurrencyStore:
 * Responsible for loading and exposing currencies.json.
 */
export class CurrencyStore {
  private static config: CurrenciesConfig = { currencies: [] };

  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "currencies.json");
    if (!fs.existsSync(filePath)) {
      console.warn("[CurrencyStore] currencies.json not found in Data directory.");
      this.config = { currencies: [] };
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.config = JSON.parse(raw) as CurrenciesConfig;
      console.log("[CurrencyStore] Loaded currencies.json");
    } catch (error) {
      console.error("[CurrencyStore] Failed to parse currencies.json", error);
      this.config = { currencies: [] };
    }
  }

  static getAll(): CurrencyDefinition[] {
    return this.config.currencies || [];
  }

  static findById(id: string): CurrencyDefinition | undefined {
    return this.getAll().find((c) => c.id === id);
  }
}
