import { PlayerProgress } from "../../entities/PlayerProgress.js";
import {
  TrophyRoadMilestoneConfig,
  TrophyRoadSettingsConfig,
  TrophyRoadSettingsStore,
} from "../Store/TrophyRoadSettingsStore.js";
import { BattlePassSettingsStore } from "../Store/BattlePassSettingsStore.js";

/**
 * Trophy Road season rules (TrophyRoadSettings), the same on the Unity client
 * (TrophyRoadService) and here:
 *
 * - Milestones are identified by `milestoneId` (claims never shift when the
 *   list is edited). An empty id falls back to "tr_<trophiesRequired>" (with a
 *   "_2", "_3" suffix for repeated thresholds, in list order).
 * - One-time milestones (trophiesRequired <= seasonResetAboveTrophies, or all
 *   of them when resetWithSeason is off): unlocked by the best trophies ever,
 *   claimed once per account.
 * - Seasonal milestones (resetWithSeason on and trophiesRequired above
 *   seasonResetAboveTrophies): their claims reset when the Battle Pass season
 *   changes and they unlock with the trophies reached THIS season.
 * - Season trophy reset: when the season changes, trophies above
 *   seasonResetAboveTrophies (0 = off) become
 *   threshold + floor((trophies - threshold) * seasonResetKeepRatio).
 *   Applied lazily the first time the player's progress is read in the new
 *   season (login, match settlement, trophy road).
 */
export interface TrophyRoadSaveState {
  seasonId: string;
  claimedMilestoneIds: string[];
  /** Highest trophies reached in `seasonId` (unlocks seasonal milestones). */
  seasonBestTrophies: number;
  /** Legacy view (index of each claimed id in the current list) for older clients. */
  claimedMilestoneIndices: number[];
}

/** Resolved id of every milestone, in list order (same fallback as the Unity helper). */
export function resolveMilestoneIds(milestones: Array<Pick<TrophyRoadMilestoneConfig, "trophiesRequired"> & { milestoneId?: string }>): string[] {
  const used = new Map<string, number>();
  return milestones.map((m) => {
    const explicit = typeof m.milestoneId === "string" ? m.milestoneId.trim() : "";
    const base = explicit.length > 0 ? explicit : `tr_${Math.max(0, Math.floor(Number(m.trophiesRequired) || 0))}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    return count === 1 ? base : `${base}_${count}`;
  });
}

export function isSeasonalMilestone(
  milestone: Pick<TrophyRoadMilestoneConfig, "trophiesRequired">,
  settings: Pick<TrophyRoadSettingsConfig, "resetWithSeason" | "seasonResetAboveTrophies">,
): boolean {
  if (!settings.resetWithSeason) return false;
  return Math.floor(Number(milestone.trophiesRequired) || 0) > Math.max(0, settings.seasonResetAboveTrophies);
}

/** Trophies after the season reset (unchanged when the reset is off or below the threshold). */
export function seasonResetTrophies(
  trophies: number,
  settings: Pick<TrophyRoadSettingsConfig, "seasonResetAboveTrophies" | "seasonResetKeepRatio">,
): number {
  const threshold = Math.max(0, Math.floor(settings.seasonResetAboveTrophies));
  const current = Math.max(0, Math.floor(trophies));
  if (threshold <= 0 || current <= threshold) return current;
  const keep = Math.min(1, Math.max(0, settings.seasonResetKeepRatio));
  return threshold + Math.floor((current - threshold) * keep);
}

/** Parses the stored JSON; legacy index claims are converted to ids with the current list. */
export function parseTrophyRoadState(
  raw: string | null | undefined,
  milestoneIds: string[] = resolveMilestoneIds(TrophyRoadSettingsStore.getMilestones()),
): TrophyRoadSaveState {
  const empty: TrophyRoadSaveState = { seasonId: "", claimedMilestoneIds: [], seasonBestTrophies: 0, claimedMilestoneIndices: [] };
  if (!raw || !raw.trim()) return empty;

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== "object") return empty;

  const ids = new Set<string>();
  if (Array.isArray(parsed.claimedMilestoneIds)) {
    for (const id of parsed.claimedMilestoneIds) {
      if (typeof id === "string" && id.trim()) ids.add(id.trim());
    }
  } else if (Array.isArray(parsed.claimedMilestoneIndices)) {
    for (const value of parsed.claimedMilestoneIndices) {
      const index = Math.floor(Number(value));
      if (Number.isFinite(index) && index >= 0 && index < milestoneIds.length) ids.add(milestoneIds[index]);
    }
  }

  const best = Number(parsed.seasonBestTrophies);
  const state: TrophyRoadSaveState = {
    seasonId: typeof parsed.seasonId === "string" ? parsed.seasonId.trim() : "",
    claimedMilestoneIds: [...ids],
    seasonBestTrophies: Number.isFinite(best) ? Math.max(0, Math.floor(best)) : 0,
    claimedMilestoneIndices: [],
  };
  refreshLegacyIndices(state, milestoneIds);
  return state;
}

export function refreshLegacyIndices(state: TrophyRoadSaveState, milestoneIds: string[]): void {
  const claimed = new Set(state.claimedMilestoneIds);
  state.claimedMilestoneIndices = milestoneIds
    .map((id, index) => (claimed.has(id) ? index : -1))
    .filter((index) => index >= 0);
}

export function serializeTrophyRoadState(state: TrophyRoadSaveState): string {
  return JSON.stringify({
    seasonId: state.seasonId,
    claimedMilestoneIds: state.claimedMilestoneIds,
    seasonBestTrophies: state.seasonBestTrophies,
  });
}

/**
 * Moves a player's trophy road state (and trophies) into `seasonId`:
 * season trophy reset (not on the very first season the state is seen),
 * seasonal claims dropped, season best restarted. Returns true when anything
 * changed (the caller saves the row).
 */
export function applySeasonRollover(
  progress: Pick<PlayerProgress, "trophies" | "trophyRoadStateJson">,
  seasonId: string,
  settings: TrophyRoadSettingsConfig = TrophyRoadSettingsStore.get(),
): boolean {
  const milestones = settings.milestones ?? [];
  const ids = resolveMilestoneIds(milestones);
  const state = parseTrophyRoadState(progress.trophyRoadStateJson, ids);
  const trophies = Math.max(0, Math.floor(Number(progress.trophies) || 0));
  let changed = false;

  if (state.seasonId !== seasonId) {
    if (state.seasonId !== "") {
      const reset = seasonResetTrophies(trophies, settings);
      if (reset !== trophies) {
        progress.trophies = reset;
      }
      const seasonal = new Set(ids.filter((_, i) => isSeasonalMilestone(milestones[i], settings)));
      state.claimedMilestoneIds = state.claimedMilestoneIds.filter((id) => !seasonal.has(id));
    }
    state.seasonId = seasonId;
    state.seasonBestTrophies = Math.max(0, Math.floor(Number(progress.trophies) || 0));
    changed = true;
  } else if (trophies > state.seasonBestTrophies) {
    state.seasonBestTrophies = trophies;
    changed = true;
  }

  if (changed || progress.trophyRoadStateJson !== serializeTrophyRoadState(state)) {
    progress.trophyRoadStateJson = serializeTrophyRoadState(state);
    changed = true;
  }
  return changed;
}

/** Current season id (the Battle Pass season, like the client). */
export function currentTrophyRoadSeasonId(now: Date = new Date()): string {
  return BattlePassSettingsStore.resolveActiveSeason(now).seasonId;
}

/** Trophies that unlock a milestone for this player. */
export function unlockTrophiesFor(
  milestone: Pick<TrophyRoadMilestoneConfig, "trophiesRequired">,
  settings: TrophyRoadSettingsConfig,
  progress: Pick<PlayerProgress, "trophies" | "bestTrophies">,
  state: TrophyRoadSaveState,
): number {
  const trophies = Math.max(0, Math.floor(Number(progress.trophies) || 0));
  if (isSeasonalMilestone(milestone, settings)) return Math.max(trophies, state.seasonBestTrophies);
  return Math.max(trophies, Math.floor(Number(progress.bestTrophies) || 0));
}
