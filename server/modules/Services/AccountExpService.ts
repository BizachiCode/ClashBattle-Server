import { Repository } from "typeorm";

import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { GameConfigStore } from "../Store/GameConfigStore.js";

/** ProgressSettings.playerMaxLevel script default. */
export const DEFAULT_PLAYER_MAX_LEVEL = 13;

/**
 * EXP needed to go from `level` to the next one (ProgressSettings.playerExpPerLevel,
 * index 0 = L1 -> L2; past the end or a value <= 0 the last entry repeats; an
 * empty curve uses the same linear fallback as ProgressSettings.GetExpToNextLevel).
 */
export function expToNextLevel(expPerLevel: number[] | null | undefined, level: number): number {
  const curve = Array.isArray(expPerLevel) ? expPerLevel : [];
  if (curve.length > 0) {
    const index = Math.max(0, level - 1);
    if (index < curve.length && curve[index] > 0) return curve[index];
    const last = curve[curve.length - 1];
    if (last > 0) return last;
  }
  return 100 + (level - 1) * 25;
}

/**
 * Pure account EXP math shared by every EXP source (card upgrades, clan
 * donations): rolls levels with the curve, caps at playerMaxLevel and drops the
 * overflow at the cap (the bar shows full). Same rule as the Unity
 * PlayerSave.AddExp used by the Offline backend.
 */
export function addAccountExp(
  level: number,
  exp: number,
  amount: number,
  expPerLevel: number[] | null | undefined,
  maxLevel: number,
): { level: number; exp: number } {
  const cap = Math.max(1, Math.floor(maxLevel));
  let lvl = Math.min(cap, Math.max(1, Math.floor(level)));
  let xp = Math.max(0, Math.floor(exp)) + Math.max(0, Math.floor(amount));

  while (lvl < cap) {
    const threshold = expToNextLevel(expPerLevel, lvl);
    if (xp < threshold) break;
    xp -= threshold;
    lvl += 1;
  }

  if (lvl >= cap) {
    lvl = cap;
    xp = 0;
  }
  return { level: lvl, exp: xp };
}

/** Current playerMaxLevel from game_config.json (ProgressSettings), default 13. */
export function getPlayerMaxLevel(): number {
  const raw = Number(GameConfigStore.tryGet()?.playerMaxLevel);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_PLAYER_MAX_LEVEL;
}

/**
 * Adds account EXP to a player's profile and saves it. Returns the new
 * level/exp (null when the profile does not exist).
 */
export async function grantAccountExp(
  profileRepo: Repository<PlayerProfile>,
  userId: number,
  amount: number,
): Promise<{ level: number; exp: number } | null> {
  const profile = await profileRepo.findOne({ where: { user: { id: userId } } });
  if (!profile) return null;
  if (amount <= 0) return { level: profile.level, exp: profile.exp };

  const next = addAccountExp(
    profile.level,
    profile.exp,
    amount,
    GameConfigStore.tryGet()?.expPerLevel,
    getPlayerMaxLevel(),
  );
  profile.level = next.level;
  profile.exp = next.exp;
  await profileRepo.save(profile);
  return next;
}
