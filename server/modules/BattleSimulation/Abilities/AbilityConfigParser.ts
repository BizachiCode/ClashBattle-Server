// src/modules/BattleSimulation/Abilities/AbilityConfigParser.ts

import { UnitAbilitiesConfig } from "../../DTOs/UnitConfigDTO.js";
import {
  SpiritEffectType,
  UnitAbilityStats,
} from "../Session/BattleTypes.js";

/**
 * @summary units.json `abilities` block -> runtime {@link UnitAbilityStats}.
 *
 * Called by BattleSession.buildRuntimeStats. Tolerant by design: a missing
 * block (or a block whose required id is empty - JsonUtility/Newtonsoft
 * export "" for an unassigned UnitData reference) disables that ability; a
 * missing field falls back to the default below (the same defaults as the
 * Unity-side config classes). Returns null when no ability is enabled, so
 * plain units carry no ability data at all.
 */
export function parseAbilityStats(
  raw: UnitAbilitiesConfig | null | undefined,
): UnitAbilityStats | null {
  if (!raw || typeof raw !== "object") return null;

  const num = (value: unknown, fallback: number, min = 0): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, n) : fallback;
  };
  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === "boolean" ? value : fallback;
  const id = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

  const out: UnitAbilityStats = {};
  let any = false;

  if (raw.dash) {
    const d = raw.dash;
    const minCells = num(d.minCells, 3.5);
    out.dash = {
      minCells,
      maxCells: Math.max(minCells, num(d.maxCells, 6)),
      windupSeconds: num(d.windupSeconds, 0.15),
      durationSeconds: num(d.durationSeconds, 0.3, 0.05),
      damageMultiplier: num(d.damageMultiplier, 2),
      cooldownSeconds: num(d.cooldownSeconds, 0.8),
      invulnerableDuringDash: bool(d.invulnerableDuringDash, true),
      untargetableDuringDash: bool(d.untargetableDuringDash, true),
    };
    any = true;
  }

  if (raw.charge) {
    const c = raw.charge;
    out.charge = {
      afterCells: num(c.afterCells, 2),
      speedMultiplier: num(c.speedMultiplier, 2, 1),
      damageMultiplier: num(c.damageMultiplier, 2, 1),
    };
    any = true;
  }

  if (raw.deathSpawn && id(raw.deathSpawn.spawnedUnitId)) {
    const s = raw.deathSpawn;
    const count = Math.floor(num(s.count, 1));
    if (count > 0) {
      out.deathSpawn = {
        spawnedUnitId: id(s.spawnedUnitId),
        count,
        spawnedLevel: Math.floor(num(s.spawnedLevel, 0)),
        spawnProtectionSeconds: num(s.spawnProtectionSeconds, 0),
      };
      any = true;
    }
  }

  if (raw.spirit) {
    const s = raw.spirit;
    const effect = String(s.effectType ?? "Fire");
    const effectType: SpiritEffectType =
      effect === "Ice" || effect === "Heal" || effect === "None" ? effect : "Fire";
    out.spirit = {
      effectType,
      triggerRangeCells: num(s.triggerRangeCells, 2),
      aoeRadiusCells: num(s.aoeRadiusCells, 2),
      impactDamageMultiplier: num(s.impactDamageMultiplier, 1),
      leapSeconds: num(s.leapSeconds, 0.18, 0.02),
      burnDps: num(s.burnDps, 0),
      burnDurationSeconds: num(s.burnDurationSeconds, 0),
      freezeDurationSeconds: num(s.freezeDurationSeconds, 0),
      healPerSecond: num(s.healPerSecond, 0),
      healDurationSeconds: num(s.healDurationSeconds, 0),
    };
    any = true;
  }

  if (raw.deathBomb) {
    const b = raw.deathBomb;
    out.deathBomb = {
      delaySeconds: num(b.delaySeconds, 3),
      radiusCells: num(b.radiusCells, 1.5),
      damageMultiplier: num(b.damageMultiplier, 1),
      knockbackCells: num(b.knockbackCells, 0),
    };
    any = true;
  }

  if (raw.spawnDamage) {
    const z = raw.spawnDamage;
    out.spawnDamage = {
      radiusCells: num(z.radiusCells, 2.5),
      damageMultiplier: num(z.damageMultiplier, 1),
      stunSeconds: num(z.stunSeconds, 0.5),
      towerDamagePercent: Math.min(100, num(z.towerDamagePercent, 100)),
    };
    any = true;
  }

  if (raw.summon && id(raw.summon.spawnedUnitId)) {
    const s = raw.summon;
    const count = Math.floor(num(s.count, 1));
    if (count > 0) {
      out.summon = {
        spawnedUnitId: id(s.spawnedUnitId),
        count,
        intervalSeconds: num(s.intervalSeconds, 7, 0.1),
        firstIntervalSeconds: num(s.firstIntervalSeconds, 0),
        spawnedLevel: Math.floor(num(s.spawnedLevel, 0)),
        spawnProtectionSeconds: num(s.spawnProtectionSeconds, 0),
      };
      any = true;
    }
  }

  if (raw.stealth) {
    out.stealth = {
      revealSeconds: num(raw.stealth.revealSeconds, 1.8),
    };
    any = true;
  }

  if (raw.rage) {
    const r = raw.rage;
    const aura = bool(r.aura, true);
    const deathZone = bool(r.deathZone, false);
    // A block with no source rages nobody: keep it off.
    if (aura || deathZone) {
      out.rage = {
        moveSpeedMultiplier: num(r.moveSpeedMultiplier, 1.35, 1),
        attackSpeedMultiplier: num(r.attackSpeedMultiplier, 1.35, 1),
        lingerSeconds: num(r.lingerSeconds, 0.5),
        aura,
        auraRadiusCells: num(r.auraRadiusCells, 3),
        auraAffectsSelf: bool(r.auraAffectsSelf, false),
        deathZone,
        deathZoneRadiusCells: num(r.deathZoneRadiusCells, 2.5),
        deathZoneSeconds: num(r.deathZoneSeconds, 4, 0.1),
      };
      any = true;
    }
  }

  return any ? out : null;
}
