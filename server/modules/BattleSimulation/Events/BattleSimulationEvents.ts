import type { AbilityEventType } from "../Abilities/AbilityEvents.js";

/**
 * @summary Simulation-level events emitted during battle progression.
 * These events are buffered inside BattleSimulation and drained by BattleSession/BattleRoom.
 */
export type BattleSimulationEventType =
  /**
   * Transient ability events (dash, charge, spirits, death bombs, spawn zap,
   * summons, death spawns). Listed in Abilities/AbilityEvents.ts; BattleRoom
   * forwards them all on the single "ability_event" message.
   */
  | AbilityEventType
  | "unit_spawned"
  | "unit_died"
  | "unit_attack_start"
  | "unit_attack_hit"
  | "unit_attack_cancel"
  | "tower_destroyed"
  | "tower_attack_start"
  | "tower_attack_hit"
  | "projectile_spawned"
  | "projectile_impact"
  /**
   * One HP mutation applied by DamageResolver (unit or tower). BattleRoom
   * batches every combat_hit of a tick into a single "combat_hits" message;
   * not recorded into replays (their HP comes from the snapshots).
   * Payload: see Combat/CombatFeedback.ts (buildUnitCombatHit / buildTowerCombatHit).
   */
  | "combat_hit"
  /**
   * Fire-and-forget signal that the server applied a spell at a location.
   * The client uses this to spawn the cosmetic VFX. Instantaneous spells
   * (Arrow Rain, Fireball, Zap) do not appear in `state.spells` since they
   * have no persistent runtime - this event is the only sync channel.
   *
   * Payload: { unitId, team, cellX, cellY, radiusCells, durationSeconds,
   *            castShape, lineLength?, lineWidth?, dirX?, dirY?,
   *            impactDelaySeconds }
   *
   * `impactDelaySeconds` is the distance-scaled cast delay the server
   * applied (0 for instant casts). Clients use it to drive a pre-impact
   * telegraph that ends exactly when the damage actually lands.
   */
  | "spell_cast";

/**
 * @summary Session-level events emitted by the higher-level battle orchestrator.
 */
export type BattleSessionEventType =
  | "card_played"
  | "match_end";

/**
 * @summary Canonical battle event types consumed by BattleRoom.
 */
export type BattleEventType =
  | BattleSimulationEventType
  | BattleSessionEventType;

interface BaseBattleEvent<TType extends string> {
  /** @summary Simulation/session time (seconds) when the event was created. */
  time: number;

  /** @summary Event type discriminator. */
  type: TType;

  /** @summary Arbitrary payload. Keep it small and serializable. */
  payload: any;
}

/**
 * @summary A single simulation event entry.
 */
export type BattleSimulationEvent = BaseBattleEvent<BattleSimulationEventType>;

/**
 * @summary A single battle event entry drained by BattleRoom.
 */
export type BattleEvent = BaseBattleEvent<BattleEventType>;
