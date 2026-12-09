// src/modules/BattleSimulation/Combat/CombatFeedback.ts

import { TowerRuntime, UnitRuntime } from "../Session/BattleTypes.js";

/**
 * @summary Realtime combat feedback for the client: per-hit "combat_hit"
 * payloads (batched by BattleRoom into one "combat_hits" message per tick) and
 * the kill context carried by "unit_died".
 *
 * Why a dedicated channel: the schema patch coalesces several ticks of HP
 * changes into one value and can merge a lethal hp=0 with the removal of the
 * corpse, so the client never saw the killing blow land. A combat_hit carries
 * the POST-hit hp and the sim tick it was applied on, so the client can drop
 * the bar on its own render clock exactly when the swing / bolt visually
 * connects.
 *
 * Kill attribution lives in a WeakMap keyed by the unit object, so no field
 * is added to UnitRuntime and nothing has to be cleaned up when a unit leaves
 * the simulation.
 */

/**
 * What kind of blow a combat_hit describes. The client keys its per-hit
 * feedback on it. "projectile" also tells the client's death hold to wait for
 * the shooter's bolt still in the air (a splash victim was never registered
 * against that bolt). "dot" is ambient damage (burn/poison ticks).
 */
export type CombatHitKind =
  | "attack"
  | "splash"
  | "projectile"
  | "tower"
  | "spell"
  | "dot"
  | "other";

/** Why a unit died, as broadcast in unit_died. */
export type KillCause = "attack" | "tower" | "spell" | "dot" | "other";

/**
 * Who/what dealt a hit. Every field is optional: a caller that does not know
 * the source still works, the hit is then reported as an anonymous attack.
 */
export interface DamageSource {
  /** Unit that dealt the hit (null/absent for towers, spells, DoT). */
  attacker?: UnitRuntime | null;
  /**
   * Runtime id of the attacking unit when the object itself is gone (a
   * projectile landing after its shooter was removed). `attacker` wins.
   */
  attackerRuntimeId?: number;
  /** Tower that fired the shot, when the hit comes from a crown tower. */
  towerId?: string | null;
  /** Kind of blow. Defaults to "attack". */
  kind?: CombatHitKind;
  /**
   * Crown tower damage share (0..100) of the dealer when `attacker` is gone
   * (a projectile carries its shooter's). Absent = read from `attacker`, else 100.
   * See Combat/CrownTowerDamage.
   */
  crownTowerDamagePercent?: number;
}

/**
 * Ticks a dead unit stays in the simulation (hp 0, state Dead) before it is
 * deleted. Colyseus's patch clock runs on its own schedule, so with a 1-tick
 * corpse the hp=0 write and the map delete could land in the same patch and
 * the client never saw the death frame. Dead units are skipped by targeting,
 * occupancy and the spatial index, so the hold has no gameplay effect.
 */
export const DEATH_SNAPSHOT_HOLD_TICKS = 2;

interface KillCredit {
  killerRuntimeId: number;
  killerTowerId: string;
  cause: KillCause;
  overkill: number;
  /** True when the last recorded hit is the one that took hp to 0. */
  lethal: boolean;
  /** Sim tick of the lethal hit (0 when the last hit was not lethal). */
  deathTick: number;
}

const killCredits = new WeakMap<UnitRuntime, KillCredit>();

function attackerIdOf(source: DamageSource | undefined): number {
  return source?.attacker?.id ?? source?.attackerRuntimeId ?? 0;
}

function causeOf(kind: CombatHitKind | undefined): KillCause {
  switch (kind) {
    case "tower":
      return "tower";
    case "spell":
      return "spell";
    case "dot":
      return "dot";
    case "other":
      return "other";
    default:
      return "attack";
  }
}

/**
 * @summary Records the last hit a unit took, for the unit_died broadcast.
 * Call AFTER the hp mutation (the lethal flag reads the post-hit hp).
 */
export function recordUnitHit(
  unit: UnitRuntime,
  source: DamageSource | undefined,
  overkill: number,
  tick: number,
): void {
  let credit = killCredits.get(unit);
  if (!credit) {
    credit = {
      killerRuntimeId: 0,
      killerTowerId: "",
      cause: "other",
      overkill: 0,
      lethal: false,
      deathTick: 0,
    };
    killCredits.set(unit, credit);
  }

  credit.killerRuntimeId = attackerIdOf(source);
  credit.killerTowerId = source?.towerId ?? "";
  credit.cause = causeOf(source?.kind);
  credit.lethal = unit.hp <= 0;
  credit.overkill = credit.lethal ? Math.max(0, overkill) : 0;
  credit.deathTick = credit.lethal ? tick : 0;
}

/**
 * @summary Payload of one unit "combat_hit". Carries the POST-hit hp so the
 * client can always render the final hp=0 of a lethal hit.
 */
export function buildUnitCombatHit(
  unit: UnitRuntime,
  damage: number,
  source: DamageSource | undefined,
  overkill: number,
  tick: number,
): Record<string, unknown> {
  return {
    kind: "unit",
    unitRuntimeId: unit.id,
    team: unit.team,
    damage,
    hpAfter: unit.hp,
    // Sim tick the damage applied on: the client places the hit on its own
    // render clock instead of "whenever the message arrived".
    tick,
    // 0 when the damage has no unit attacker (spells, tower shots, DoT).
    attackerRuntimeId: attackerIdOf(source),
    // Crown tower that fired the shot, "" otherwise.
    attackerTowerId: source?.towerId ?? "",
    hitKind: source?.kind ?? "attack",
    overkill: Math.max(0, overkill),
  };
}

/** @summary Payload of one tower "combat_hit". */
export function buildTowerCombatHit(
  tower: TowerRuntime,
  damage: number,
  source: DamageSource | undefined,
  tick: number,
): Record<string, unknown> {
  return {
    kind: "tower",
    towerId: tower.id,
    team: tower.team,
    damage,
    hpAfter: tower.hp,
    tick,
    attackerRuntimeId: attackerIdOf(source),
    attackerTowerId: "",
    hitKind: source?.kind ?? "attack",
    overkill: 0,
  };
}

/**
 * @summary Payload of "unit_died": WHEN the unit died on the sim clock, WHO
 * landed the lethal hit, HOW, and WHERE. A death that was not caused by a
 * recorded hit (building lifetime expiry, direct hp writes) reports
 * cause "other" and no killer, never an older attacker.
 */
export function buildUnitDiedPayload(
  unit: UnitRuntime,
  currentTick: number,
): Record<string, unknown> {
  const credit = killCredits.get(unit);
  const lethal = credit?.lethal === true;
  return {
    unitRuntimeId: unit.id,
    team: unit.team,
    unitId: unit.unitId,
    laneId: unit.laneId,
    tick: lethal && credit!.deathTick > 0 ? credit!.deathTick : currentTick,
    killerRuntimeId: lethal ? credit!.killerRuntimeId : 0,
    killerTowerId: lethal ? credit!.killerTowerId : "",
    cause: lethal ? credit!.cause : "other",
    overkill: lethal ? credit!.overkill : 0,
    cellX: unit.cell.x,
    cellY: unit.cell.y,
  };
}
