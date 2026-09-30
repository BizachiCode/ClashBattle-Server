// src/modules/BattleSimulation/Combat/SpellTargetRules.ts

import { UnitRuntime } from "../Session/BattleTypes.js";

/**
 * @summary Who a spell may hit, shared by the area waves (Arrows, Fireball,
 * Zap) and the rolling line spells (the Log). Offline mirror:
 * `Offline/Combat/OfflineBattleSimulator.Spells.cs` (IsOfflineSpellVictim,
 * SpellHitsTowers, PassesKnockbackThreshold) - keep both in sync.
 *
 * Filters (`UnitData.spell.spellTargets`):
 *  - All           : troops, buildings, flyers and crown towers.
 *  - GroundOnly    : everything but flyers (crown towers included).
 *  - AirOnly       : flying troops only.
 *  - TroopsOnly    : ground + air troops; no building, no crown tower.
 *  - BuildingsOnly : building units and crown towers.
 *
 * A "building" is `stats.isBuilding` (building archetype or a static body).
 */
export const SpellTargetRules = {
  /** True when `unit` passes the spell's target filter (team / hp checks are the caller's). */
  unitMatches(unit: UnitRuntime, filter: string | null | undefined): boolean {
    const isBuilding = !!unit.stats.isBuilding;
    const isFlying = unit.stats.movement === "Flying";

    switch (filter ?? "All") {
      case "GroundOnly":
        return !isFlying;
      case "AirOnly":
        return isFlying && !isBuilding;
      case "TroopsOnly":
        return !isBuilding;
      case "BuildingsOnly":
        return isBuilding;
      case "All":
      default:
        return true;
    }
  },

  /** True when the filter lets the spell damage crown towers. */
  hitsTowers(filter: string | null | undefined): boolean {
    const f = filter ?? "All";
    return f === "All" || f === "GroundOnly" || f === "BuildingsOnly";
  },

  /**
   * `knockbackHpThreshold`: 0 = every unit is pushed, otherwise only units
   * whose MAX HP is at most the threshold (light troops fly, tanks stay).
   */
  passesKnockbackThreshold(unit: UnitRuntime, threshold: number | null | undefined): boolean {
    const t = Number(threshold ?? 0);
    return !(t > 0) || unit.stats.maxHp <= t;
  },
};
