// src/modules/Store/GameplaySettingsStore.ts

import fs from "fs";
import path from "path";
import AdmZip from "adm-zip";
import {
  GameplayModeConfig,
  GameplaySettingsConfig,
} from "../DTOs/GameplaySettingsDTO.js";

/**
 * GameplaySettingsStore:
 * Responsible for loading and exposing gameplay_settings.json.
 * Also provides small helpers for common match-related queries.
 */
export class GameplaySettingsStore {
  private static settings: GameplaySettingsConfig | null = null;
  private static readonly fallbackBundleNames = [
    "clash_battle_server_bundle.zip",
    "config_bundle.zip",
  ];

  private static parseJson(raw: string): GameplaySettingsConfig {
    const sanitized = raw.replace(/^\uFEFF/, "").trim();
    if (sanitized.length === 0) {
      throw new Error("EMPTY_GAMEPLAY_SETTINGS_JSON");
    }
    return JSON.parse(sanitized) as GameplaySettingsConfig;
  }

  private static writeTextAtomic(filePath: string, content: string): void {
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, content, "utf-8");
    fs.renameSync(tmpPath, filePath);
  }

  private static getBundleCandidates(baseDir: string): string[] {
    const byName = this.fallbackBundleNames.map((name) => path.join(baseDir, name));

    const discovered = fs
      .readdirSync(baseDir)
      .filter((name) => name.toLowerCase().endsWith(".zip"))
      .map((name) => path.join(baseDir, name))
      .sort((a, b) => {
        const aTime = fs.statSync(a).mtimeMs;
        const bTime = fs.statSync(b).mtimeMs;
        return bTime - aTime;
      });

    return Array.from(new Set([...byName, ...discovered]));
  }

  private static tryRecoverFromBundle(baseDir: string): GameplaySettingsConfig | null {
    const targetFileName = "gameplay_settings.json";
    const targetPath = path.join(baseDir, targetFileName);

    for (const bundlePath of this.getBundleCandidates(baseDir)) {
      if (!fs.existsSync(bundlePath)) continue;

      try {
        const zip = new AdmZip(bundlePath);
        const entry = zip
          .getEntries()
          .find(
            (e: any) =>
              !e.isDirectory &&
              path.basename(e.entryName).toLowerCase() === targetFileName,
          );

        if (!entry) continue;

        const raw = entry.getData().toString("utf-8").replace(/^\uFEFF/, "");
        const parsed = this.parseJson(raw);
        this.writeTextAtomic(targetPath, raw);

        console.warn(
          `[GameplaySettingsStore] Recovered ${targetFileName} from ${path.basename(bundlePath)}.`,
        );

        return parsed;
      } catch (error) {
        console.warn(
          `[GameplaySettingsStore] Failed recovery from ${path.basename(bundlePath)}:`,
          error,
        );
      }
    }

    return null;
  }

  private static resolveMode(modeId?: string): GameplayModeConfig | null {
    const cfg = this.settings;
    const modes = cfg?.modes ?? [];
    if (!cfg || modes.length === 0) {
      return null;
    }

    const requested = (modeId ?? "").trim();
    if (requested.length > 0) {
      const byRequested = modes.find((m) => m.modeId === requested);
      if (byRequested) return byRequested;
    }

    const selected = (cfg.selectedModeId ?? "").trim();
    if (selected.length > 0) {
      const bySelected = modes.find((m) => m.modeId === selected);
      if (bySelected) return bySelected;
    }

    const fallback = (cfg.defaultModeId ?? "").trim();
    if (fallback.length > 0) {
      const byDefault = modes.find((m) => m.modeId === fallback);
      if (byDefault) return byDefault;
    }

    return modes[0] ?? null;
  }

  /**
   * Loads gameplay_settings.json from the given base directory.
   */
  static load(baseDir: string): void {
    const filePath = path.join(baseDir, "gameplay_settings.json");
    const previous = this.settings;

    if (!fs.existsSync(filePath)) {
      console.warn("[GameplaySettingsStore] gameplay_settings.json not found in Data directory.");
      const recovered = this.tryRecoverFromBundle(baseDir);
      this.settings = recovered ?? previous ?? null;
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      this.settings = this.parseJson(raw);
      console.log("[GameplaySettingsStore] Loaded gameplay_settings.json");
    } catch (error) {
      console.error("[GameplaySettingsStore] Failed to parse gameplay_settings.json", error);
      const recovered = this.tryRecoverFromBundle(baseDir);
      if (recovered) {
        this.settings = recovered;
        console.log("[GameplaySettingsStore] Loaded gameplay_settings.json (recovered from bundle).");
        return;
      }

      if (previous) {
        console.warn("[GameplaySettingsStore] Keeping previous in-memory gameplay settings.");
        this.settings = previous;
        return;
      }

      this.settings = null;
    }
  }

  /**
   * Returns the gameplay settings object or null if not loaded.
   */
  static tryGet(): GameplaySettingsConfig | null {
    return this.settings;
  }

  /**
   * Returns the gameplay settings object or throws if it is not loaded.
   * Useful for critical paths where the game cannot run without settings.
   */
  static getOrThrow(): GameplaySettingsConfig {
    if (!this.settings) {
      throw new Error("GAMEPLAY_SETTINGS_NOT_LOADED");
    }
    return this.settings;
  }

  // -------------------------------------------------------
  // Helpers used by match/battle services
  // -------------------------------------------------------

  /**
   * Returns the total hard limit of a match in seconds, including overtime.
   */
  static getMatchHardLimitSeconds(modeId?: string): number {
    const cfg = this.settings;
    if (!cfg) {
      return 0;
    }

    const mode = this.resolveMode(modeId);
    const regular = Math.max(0, mode?.regularDurationSeconds ?? cfg.matchDurationSeconds);
    const overtimeEnabled = mode?.enableOvertime ?? cfg.enableOvertime;
    const overtimeDuration = Math.max(
      0,
      mode?.overtimeDurationSeconds ?? cfg.overtimeDurationSeconds,
    );

    if (!overtimeEnabled || overtimeDuration <= 0) {
      return regular;
    }

    return regular + overtimeDuration;
  }

  /**
   * Returns the elixir generation rate (elixir per second) at a given
   * elapsed time in the match, taking into account double/triple elixir.
   */
  static getElixirGenerationRateAtTime(
    elapsedSeconds: number,
    modeId?: string,
  ): number {
    const cfg = this.settings;
    if (!cfg) {
      return 0;
    }

    const mode = this.resolveMode(modeId);
    const t = Math.max(0, elapsedSeconds);
    let multiplier = mode?.normalElixirMultiplier ?? cfg.normalElixirMultiplier ?? 1;

    const doubleEnabled = mode?.enableDoubleElixir ?? cfg.enableDoubleElixir;
    const doubleStart = mode?.doubleElixirStartAt ?? cfg.doubleElixirStartAt;
    if (doubleEnabled && t >= doubleStart) {
      multiplier = mode?.doubleElixirMultiplier ?? cfg.doubleElixirMultiplier ?? multiplier;
    }

    let tripleStart = cfg.tripleElixirStartAt;
    if (mode) {
      const regular = Math.max(0, mode.regularDurationSeconds);
      const overtime = Math.max(0, mode.overtimeDurationSeconds);
      const tripleDuration = Math.max(
        0,
        Math.min(overtime, mode.tripleElixirDurationInOvertimeSeconds ?? 0),
      );
      tripleStart = regular + overtime - tripleDuration;
    }

    const tripleEnabled = mode?.enableTripleElixir ?? cfg.enableTripleElixir;
    if (tripleEnabled && t >= tripleStart) {
      multiplier = mode?.tripleElixirMultiplier ?? cfg.tripleElixirMultiplier ?? multiplier;
    }

    const baseRate = mode?.baseElixirPerSecond ?? cfg.baseElixirPerSecond;
    return baseRate * multiplier;
  }

  /**
   * Returns true if the current time is in the overtime window.
   */
  static isInOvertime(elapsedSeconds: number, modeId?: string): boolean {
    const cfg = this.settings;
    if (!cfg) {
      return false;
    }

    const mode = this.resolveMode(modeId);
    const regular = Math.max(0, mode?.regularDurationSeconds ?? cfg.matchDurationSeconds);
    const overtimeEnabled = mode?.enableOvertime ?? cfg.enableOvertime;
    const overtimeDuration = Math.max(
      0,
      mode?.overtimeDurationSeconds ?? cfg.overtimeDurationSeconds,
    );

    if (!overtimeEnabled || overtimeDuration <= 0) {
      return false;
    }

    return (
      elapsedSeconds >= regular &&
      elapsedSeconds < regular + overtimeDuration
    );
  }
}
