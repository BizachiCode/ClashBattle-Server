// src/modules/BattleSimulation/Combat/CrownTowerDamage.ts

import type { UnitRuntimeStats } from "../Session/BattleTypes.js";
import type { DamageSource } from "./CombatFeedback.js";

/**
 * @summary Crown tower damage share of a unit (`crownTowerDamagePercent`,
 * 0..100, units.json): every hit the unit deals to a CROWN tower (princess or
 * king) is scaled by it; troops and buildings always take the full hit.
 *
 * Applied in one place, DamageResolver.applyToTower, so attacks, projectiles,
 * splash and ability blasts all follow it. The share comes from the source:
 * an explicit `crownTowerDamagePercent` (projectiles copy their shooter's at
 * launch, so it survives the shooter's death; every spell hit passes its
 * card's), else the attacker's stats, else 100 (towers, death bombs). It
 * composes with ability-specific shares (spawn zap `towerDamagePercent`).
 */
export function crownTowerDamagePercentOf(stats: UnitRuntimeStats | null | undefined): number {
  const raw = stats?.crownTowerDamagePercent;
  if (raw == null || !Number.isFinite(raw)) return 100;
  return Math.max(0, Math.min(100, raw));
}

/** Multiplier (0..1) applied to a hit on a crown tower dealt by `source`. */
export function crownTowerDamageScale(source: DamageSource | undefined): number {
  if (!source) return 1;
  const explicit = source.crownTowerDamagePercent;
  if (explicit != null && Number.isFinite(explicit)) {
    return Math.max(0, Math.min(100, explicit)) / 100;
  }
  if (source.attacker) return crownTowerDamagePercentOf(source.attacker.stats) / 100;
  return 1;
}
