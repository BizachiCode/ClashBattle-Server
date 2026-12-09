// src/modules/BattleSimulation/Abilities/AbilityEvents.ts

/**
 * @summary Transient ability events and their client bridge.
 *
 * Every ability event is emitted into the simulation event stream (so the
 * replay capture records it) and forwarded by BattleRoom to all clients on a
 * SINGLE Colyseus message, `"ability_event"`, with a FLAT payload whose
 * shape matches the client's `AbilityEventPayload` (C#) field by field. One
 * channel keeps the client bridge to one handler per transport (websocket,
 * offline simulator, replay), however many abilities exist.
 *
 * Common payload fields (all always present, defaults below):
 *   type, tick, unitRuntimeId, unitId, team, cellX, cellY, targetUnitId,
 *   radiusCells, delaySeconds, damage, effectType, spawnedUnitId, count,
 *   waveIndex, windupEndTick, endTick
 */
export const ABILITY_EVENT_TYPES = [
  /** Dash windup began. cellX/Y = landing cell, windupEndTick/endTick = timeline. */
  "unit_dash_start",
  /** Dash arrival hit. targetUnitId + damage; cellX/Y = target cell. */
  "unit_dash_hit",
  /** Charged hit landed (Prince). targetUnitId + damage. */
  "unit_charge_hit",
  /** Spirit detonated at cellX/Y. effectType Fire|Ice|Heal, radiusCells, damage. */
  "spirit_explode",
  /** Death bomb dropped at cellX/Y; explodes after delaySeconds. */
  "death_bomb_drop",
  /** Death bomb exploded at cellX/Y (unitRuntimeId = the dead carrier). */
  "death_bomb_explode",
  /** Deploy zap (Electro Wizard) at cellX/Y, radiusCells, damage. */
  "unit_spawn_zap",
  /** Summon wave: `count` x spawnedUnitId around the summoner (waveIndex). */
  "unit_summon",
  /** Death spawn: `count` x spawnedUnitId around the dead unit's cell. */
  "unit_death_spawn",
  /**
   * Elixir Collector payout (Buildings/ElixirCollectorSystem). count = elixir
   * granted (0 when the bar was full), damage = configured amount.
   */
  "building_elixir",
  /**
   * Rage zone dropped where a unit died (Abilities/RageSystem). cellX/Y =
   * zone center, radiusCells, delaySeconds = zone duration, endTick = the
   * tick it expires, unitId = the dead unit (VFX lookup).
   */
  "rage_zone_spawn",
  /**
   * One target struck by a strongest-target spell (Spells/StrikeStrongestSpell),
   * one event per target. unitId = the spell card (VFX lookup), cellX/Y = the
   * struck cell, targetUnitId = the struck unit (-1 for a crown tower), damage,
   * radiusCells = spell radius, waveIndex = strike order (0 = highest HP),
   * count = targets struck by this cast.
   */
  "spell_strike",
] as const;

export type AbilityEventType = (typeof ABILITY_EVENT_TYPES)[number];

/** Colyseus message type used for every ability event. */
export const ABILITY_EVENT_MESSAGE = "ability_event";

const ABILITY_EVENT_SET: ReadonlySet<string> = new Set<string>(ABILITY_EVENT_TYPES);

/**
 * Events after which the room should flush a snapshot in the same tick: they
 * move HP, kill units or start a replicated phase, and the client lines its
 * VFX up with the bodies it draws.
 */
const SNAPSHOT_CRITICAL: ReadonlySet<string> = new Set<string>([
  "unit_dash_start",
  "unit_dash_hit",
  "unit_charge_hit",
  "spirit_explode",
  "death_bomb_explode",
  "unit_spawn_zap",
  "spell_strike",
]);

export function isAbilityEventType(type: string): type is AbilityEventType {
  return ABILITY_EVENT_SET.has(type);
}

/** True when an ability event should force an immediate state snapshot. */
export function isSnapshotCriticalAbilityEvent(type: string): boolean {
  return SNAPSHOT_CRITICAL.has(type);
}

/** Flat, fully-populated broadcast payload (see the summary for the field list). */
export function toAbilityBroadcast(type: string, payload: unknown): Record<string, unknown> {
  const p = (payload ?? {}) as Record<string, unknown>;
  const int = (v: unknown, fallback = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  };
  const num = (v: unknown, fallback = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const str = (v: unknown): string => (typeof v === "string" ? v : "");

  return {
    type,
    tick: int(p.tick),
    unitRuntimeId: int(p.unitRuntimeId),
    unitId: str(p.unitId),
    team: int(p.team),
    cellX: int(p.cellX),
    cellY: int(p.cellY),
    targetUnitId: int(p.targetUnitId, -1),
    radiusCells: num(p.radiusCells),
    delaySeconds: num(p.delaySeconds),
    damage: num(p.damage),
    effectType: str(p.effectType),
    spawnedUnitId: str(p.spawnedUnitId),
    count: int(p.count),
    waveIndex: int(p.waveIndex),
    windupEndTick: int(p.windupEndTick),
    endTick: int(p.endTick),
  };
}

/**
 * Forwards every ability event of a drained batch through `broadcast`
 * (BattleRoom passes `payload => this.broadcast("ability_event", payload)`).
 * Returns true when at least one of them is snapshot-critical.
 */
export function forwardAbilityEvents(
  events: ReadonlyArray<{ type: string; payload?: unknown }>,
  broadcast: (payload: Record<string, unknown>) => void,
): boolean {
  let critical = false;
  for (const event of events) {
    if (!isAbilityEventType(event.type)) continue;
    broadcast(toAbilityBroadcast(event.type, event.payload));
    if (SNAPSHOT_CRITICAL.has(event.type)) critical = true;
  }
  return critical;
}
