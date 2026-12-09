// src/modules/BattleSimulation/Spells/SpellConfigParser.ts

import { UnitSpellConfig } from "../../DTOs/UnitConfigDTO.js";

/**
 * Cast shapes resolved by the Spells/ modules. The two original shapes stay in
 * BattleSimulation: "AreaOnGround" (castAreaSpell) and "DirectionalLine" (the Log).
 */
export const SPELL_MECHANIC_SHAPES = ["LingeringArea", "StrikeStrongest", "DeployUnits"] as const;

export type SpellMechanicShape = (typeof SPELL_MECHANIC_SHAPES)[number];

const SHAPE_SET: ReadonlySet<string> = new Set<string>(SPELL_MECHANIC_SHAPES);

export function isSpellMechanicShape(shape: string | null | undefined): shape is SpellMechanicShape {
  return typeof shape === "string" && SHAPE_SET.has(shape);
}

/** Resolved `spell.zone` block (castShape "LingeringArea"). */
export interface SpellZoneRules {
  damagePerSecond: number;
  damageIntervalSeconds: number;
  slowMoveSpeedMultiplier: number;
  slowAttackSpeedMultiplier: number;
  pullCellsPerSecond: number;
  rageMoveSpeedMultiplier: number;
  rageAttackSpeedMultiplier: number;
  rageLingerSeconds: number;
  healPerSecond: number;
}

/** Resolved `spell.strike` block (castShape "StrikeStrongest"). */
export interface SpellStrikeRules {
  maxTargets: number;
}

/** Resolved `spell.deploy` block (castShape "DeployUnits"). */
export interface SpellDeployRules {
  unitId: string;
  spawnCount: number;
  deployDelaySeconds: number;
  /** 0 = the spell's own level. */
  unitLevel: number;
}

const num = (value: unknown, fallback: number, min: number, max = Number.POSITIVE_INFINITY): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/**
 * @summary units.json spell blocks -> the rules the Spells/ modules run.
 *
 * Tolerant like Abilities/AbilityConfigParser: a missing block or field falls
 * back to the defaults below, which are the defaults of the Unity-side config
 * classes (GameData/Unit/SpellConfigs.cs), so an older units.json still loads.
 * Parsed at cast time (spells carry no runtime stats of their own).
 */
export function parseSpellZone(spell: UnitSpellConfig | null | undefined): SpellZoneRules {
  const z = spell?.zone ?? {};
  return {
    damagePerSecond: num(z.damagePerSecond, 0, 0),
    damageIntervalSeconds: num(z.damageIntervalSeconds, 0.5, 0.05),
    slowMoveSpeedMultiplier: num(z.slowMoveSpeedMultiplier, 1, 0.05, 1),
    slowAttackSpeedMultiplier: num(z.slowAttackSpeedMultiplier, 1, 0.05, 1),
    pullCellsPerSecond: num(z.pullCellsPerSecond, 0, 0),
    rageMoveSpeedMultiplier: num(z.rageMoveSpeedMultiplier, 1, 1),
    rageAttackSpeedMultiplier: num(z.rageAttackSpeedMultiplier, 1, 1),
    rageLingerSeconds: num(z.rageLingerSeconds, 0.5, 0),
    healPerSecond: num(z.healPerSecond, 0, 0),
  };
}

export function parseSpellStrike(spell: UnitSpellConfig | null | undefined): SpellStrikeRules {
  return { maxTargets: Math.floor(num(spell?.strike?.maxTargets, 3, 1)) };
}

export function parseSpellDeploy(spell: UnitSpellConfig | null | undefined): SpellDeployRules {
  const d = spell?.deploy ?? {};
  return {
    unitId: typeof d.unitId === "string" ? d.unitId.trim() : "",
    spawnCount: Math.floor(num(d.spawnCount, 3, 1)),
    deployDelaySeconds: num(d.deployDelaySeconds, 0.5, 0),
    unitLevel: Math.floor(num(d.unitLevel, 0, 0)),
  };
}
