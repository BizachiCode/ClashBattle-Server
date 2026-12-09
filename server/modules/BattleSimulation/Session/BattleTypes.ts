// src/modules/BattleSimulation/Session/BattleTypes.ts

import { GridCellCategory } from "../../DTOs/MapGridDTO.js";

/** Teams inside a battle. */
export enum BattleTeam {
  Neutral = 0,
  Player1 = 1,
  Player2 = 2,
}

/** Integer grid coordinate on the logical board. */
export interface GridCoord {
  x: number;
  y: number;
}

/** Returns squared distance in grid cells (no sqrt). */
export function distanceSquaredCells(a: GridCoord, b: GridCoord): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/** High-level cell classification for the board. */
export enum CellKind {
  Empty = "empty",
  Path = "path",
  NoDeploy = "no_deploy",
  FriendlyDeploy = "friendly_deploy",
  EnemyDeploy = "enemy_deploy",
  River = "river",
  Bridge = "bridge",
  TowerBase = "tower_base",
}

/**
 * String enums mirrored from Unity UnitDefinition.
 * They are used only on the server for AI / targeting rules.
 */
export type UnitArchetype = "Troop" | "Building" | "Spell";

export type UnitMovement = "Ground" | "Flying" | "Static";

export type UnitTargeting =
  | "GroundOnly"
  | "AirOnly"
  | "GroundAndAir"
  | "BuildingsOnly"
  | "All";

export type UnitPreferredTarget =
  | "Any"
  | "BuildingOnly"
  | "TowerOnly"
  | "TroopOnly";

export type UnitAttackStyle = "MeleeInstant" | "Projectile" | "Beam";

export type UnitDamagePattern = "SingleTarget" | "AreaSplash";

/**
 * Lane path configuration:
 * each lane has a list of cells for Player1 and Player2,
 * already baked from Unity (maps_grid.json).
 */
export interface LanePathConfig {
  laneId: number;

  /** Ordered path for Player1 units (from Player1 side towards Player2 king). */
  team1Path: GridCoord[];

  /** Ordered path for Player2 units (from Player2 side towards Player1 king). */
  team2Path: GridCoord[];

  /**
   * @summary Manual corridor mask for Player1 lane guidance (row-major).
   * Cells are true when they belong to the painted lane corridor and are walkable.
   */
  team1Corridor?: boolean[];

  /**
   * @summary Manual corridor mask for Player2 lane guidance (row-major).
   * Cells are true when they belong to the painted lane corridor and are walkable.
   */
  team2Corridor?: boolean[];

  /**
   * @summary Allowed mask for Player1 lane navigation (corridor + margin + attachments).
   * Used to permit slight deviations while still favoring the painted corridor.
   */
  team1Allowed?: boolean[];

  /**
   * @summary Allowed mask for Player2 lane navigation (corridor + margin + attachments).
   * Used to permit slight deviations while still favoring the painted corridor.
   */
  team2Allowed?: boolean[];

  /**
   * @summary Distance-to-corridor field for Player1 (row-major, Infinity when unreachable).
   */
  team1DistToCorridor?: Float32Array;

  /**
   * @summary Distance-to-corridor field for Player2 (row-major, Infinity when unreachable).
   */
  team2DistToCorridor?: Float32Array;

  /**
   * @summary Distance to enemy princess approach along this lane (Player1 perspective).
   */
  team1DistToPrincess?: Float32Array;

  /**
   * @summary Distance to enemy king approach along this lane (Player1 perspective).
   */
  team1DistToKing?: Float32Array;

  /**
   * @summary Distance to enemy princess approach along this lane (Player2 perspective).
   */
  team2DistToPrincess?: Float32Array;

  /**
   * @summary Distance to enemy king approach along this lane (Player2 perspective).
   */
  team2DistToKing?: Float32Array;

  /**
   * @summary Entry candidates near Player1 spawn region.
   * Used to pick the starting lane cell deterministically.
   */
  team1EntryCells?: GridCoord[];

  /**
   * @summary Entry candidates near Player2 spawn region.
   * Used to pick the starting lane cell deterministically.
   */
  team2EntryCells?: GridCoord[];

  /** Princess cell this lane starts from on Team1's side (aggregated tower center). */
  team1PrincessCell?: GridCoord | null;

  /** Princess cell this lane starts from on Team2's side (aggregated tower center). */
  team2PrincessCell?: GridCoord | null;

  /** King approach cell for Team1 side (used by Player2 units). */
  team1KingCell?: GridCoord | null;

  /** King approach cell for Team2 side (used by Player1 units). */
  team2KingCell?: GridCoord | null;

  /** Resolved tower id for Team1's princess on this lane (set after tower creation). */
  team1PrincessTowerId?: string | null;

  /** Resolved tower id for Team2's princess on this lane (set after tower creation). */
  team2PrincessTowerId?: string | null;
}

/**
 * Static board configuration for one arena.
 * This structure mirrors what is exported from Unity (maps_grid.json).
 */
export interface BattleMapConfig {
  arenaId: string;
  width: number;
  height: number;

  /**
   * High-level classification used by the simulation (movement/pathfinding).
   * Length = width * height, row-major (row * width + column).
   */
  cells: CellKind[];

  /**
   * Raw grid categories exported from Unity (PlacementGrid.GridCellCategory).
   * Length = width * height, row-major (row * width + column).
   * Used for placement rules (unlock zones, bases, towers, etc.).
   */
  categories: GridCellCategory[];

  lanes: LanePathConfig[];

  /** Optional precomputed walkability grid (row-major). */
  walkable?: boolean[];

  /**
   * Optional lane attraction distance fields: key = laneId, value = Float32Array
   * sized width*height with distance in cells to the lane corridor.
   */
  laneDistanceFields?: Record<number, Float32Array>;

  /**
   * Optional precomputed objective distance fields (multi-source Dijkstra) keyed by
   * defending team (player whose towers are the sources). Each entry includes
   * princess left/right and king fields sized width*height with distance in cells.
   */
  objectiveDistanceByTeam?: Partial<Record<BattleTeam, ObjectiveDistanceFieldSet>>;
}

/**
 * Static config of a tower (king or princess).
 * Values come from Unity balance, exported to JSON.
 */
export interface TowerConfig {
  id: string;
  team: BattleTeam;
  maxHp: number;
  rangeCells: number;
  damagePerShot: number;
  attackCooldownSeconds: number;

  /**
   * @summary Tower footprint center cell (may be non-walkable).
   * Used for rendering/identity and stable sorting (left/right by X).
   */
  cell: GridCoord;

  /**
   * @summary All grid cells painted as this tower footprint.
   * A tower is considered hittable through any of these cells.
   */
  footprintCells: GridCoord[];

  /**
   * @summary Walkable approach cell used for path goals and tower targeting.
   * Must be deterministic and connected to the battlefield corridor whenever possible.
   */
  approachCell?: GridCoord;

  /**
   * @summary Walkable approach candidates around the tower footprint.
   * Pathfinding may target any of them.
   */
  approachCells?: GridCoord[];

  isKing: boolean;
  laneId: number | null;
}

/**
 * Unlock state snapshot for princess towers on both teams.
 * Mirrors Unity: PlacementGrid.TowerUnlockState.
 */
export interface TowerUnlockState {
  /** True if Team A's left princess tower is destroyed. */
  teamALeftDestroyed: boolean;

  /** True if Team A's right princess tower is destroyed. */
  teamARightDestroyed: boolean;

  /** True if Team B's left princess tower is destroyed. */
  teamBLeftDestroyed: boolean;

  /** True if Team B's right princess tower is destroyed. */
  teamBRightDestroyed: boolean;
}

/**
 * Runtime state of a tower during a match.
 */
export interface TowerRuntime {
  id: string;
  config: TowerConfig;
  team: BattleTeam;
  hp: number;
  alive: boolean;
  attackCooldownRemaining: number;
  lastAttackTick?: number | null;
  lastAttackAtSeconds?: number | null;
  lastTargetCell?: GridCoord | null;
  /**
   * King-tower dormancy (Towers/KingTowerRules): false = dormant (the king
   * neither targets nor fires until it takes damage or a friendly princess
   * tower falls); undefined/true = active. Princess towers are always active.
   */
  activated?: boolean;
  /**
   * Crown tower target lock (Combat/TowerTargetLock): the unit the tower keeps
   * shooting until it dies, leaves range or becomes untargetable.
   */
  lockedTargetUnitId?: number | null;
}

/**
 * Runtime stats for a unit at a specific level.
 * These values are derived from UnitsConfig (units.json).
 */
export interface UnitRuntimeStats {
  level: number;
  maxHp: number;
  damagePerHit: number;
  attackCooldownSeconds: number;
  /** Number of entities to spawn for this card (e.g., skeletons). */
  spawnCount: number;

  /** Movement speed in grid cells per second. */
  moveSpeedCellsPerSecond: number;

  /** Attack range in grid cells (center-to-center). */
  attackRangeCells: number;

  /** Projectile speed in grid cells per second. Used only for ranged units. */
  projectileSpeedCellsPerSecond: number;

  /** Splash radius in cells. Zero means single target. */
  splashRadiusCells: number;

  /** Aggro radius in cells for target acquisition. */
  aggroRangeCells: number;

  /** True if unit uses projectile/beam instead of instant melee. */
  isRanged: boolean;

  /** True if this unit is treated as a building (no movement). */
  isBuilding: boolean;

  /** Optional lifetime for buildings; null means infinite. */
  buildingLifetimeSeconds: number | null;

  /** Deploy delay configured for this level (server-side, not client input). */
  deployDelaySeconds: number;

  /**
   * Total duration of the attack animation in seconds.
   * 0 disables the windup machine and falls back to "damage on cooldown" timing.
   */
  attackAnimationDurationSeconds: number;

  /**
   * Fraction of attackAnimationDurationSeconds where the hit lands (0..1).
   * Defaults to 0.5 when not configured.
   */
  attackHitFraction: number;

  /**
   * Fraction of attackAnimationDurationSeconds for the FIRST attack on a target.
   * Negative when "inherit attackHitFraction" should be used.
   */
  firstAttackHitFraction: number;

  /** True if this building periodically spawns other units. */
  isSpawner?: boolean;

  /** Unit definition id to spawn (e.g., "unit_skeleton"). */
  spawnedUnitId?: string | null;

  /** Interval in seconds between spawns. */
  spawnInterval?: number;

  // Classification coming from UnitDefinition
  archetype: UnitArchetype;
  movement: UnitMovement;
  targeting: UnitTargeting;
  preferredTarget: UnitPreferredTarget;
  attackStyle: UnitAttackStyle;
  damagePattern: UnitDamagePattern;

  /**
   * Melee AreaSplash centered on the ATTACKER instead of the struck target
   * (Valkyrie-style spin). Only read for MeleeInstant + AreaSplash units.
   */
  meleeSplashAroundSelf?: boolean;

  /**
   * Share (0..100) of this unit's damage dealt to CROWN towers (every hit:
   * attacks, projectiles, splash, ability blasts). Absent = 100. Applied by
   * DamageResolver.applyToTower (Combat/CrownTowerDamage).
   */
  crownTowerDamagePercent?: number;

  /**
   * Ability config blocks (Abilities/*), resolved from units.json by
   * BattleSession.buildRuntimeStats. Null/absent = no abilities; each block
   * inside is also optional (absent = that ability is off).
   */
  abilities?: UnitAbilityStats | null;

  /**
   * Building rules (Buildings/*): footprint, lifetime HP decay, dead zone,
   * hidden pop-up, inferno ramp, elixir collector. Parsed from the units.json
   * `building` block by BattleSession.buildRuntimeStats. Null/absent = a
   * plain one-cell building (or a troop).
   */
  buildingRules?: UnitBuildingRules | null;
}

/** High-level state of an individual unit. */
export enum UnitState {
  Deploying = "deploying",
  Idle = "idle",
  Walking = "walking",
  Attacking = "attacking",
  Dead = "dead",
}

/**
 * Sub-phase of UnitState.Attacking. Drives the attack animation timeline
 * shared between server and client.
 *
 * - `Idle`: Unit is not in an active attack swing (cooldown/gap between hits).
 * - `Windup`: Animation started, no damage applied yet. Hit will fire at the
 *    fraction `attackHitFraction` of the animation duration.
 * - `Hit`: Damage was just applied this tick (transient marker; visible only
 *    on the snapshot of the hit tick).
 * - `Recover`: Animation tail after the hit; unit cannot start a new windup
 *    until recover ends.
 */
export enum AttackPhase {
  Idle = 0,
  Windup = 1,
  Hit = 2,
  Recover = 3,
}

/**
 * Runtime representation of a unit in the match.
 * All AI decisions work over this structure.
 */
export interface UnitRuntime {
  id: number;
  team: BattleTeam;
  unitId: string;
  stats: UnitRuntimeStats;
  /** Path this unit will follow (spawn cell + lane segment). */
  path: GridCoord[];

  /** Optional raw A* path before smoothing (for debugging/visualization). */
  rawPath?: GridCoord[];

  /** Optional simplified waypoint list (for debugging/visualization). */
  simplifiedPath?: GridCoord[];

  /** Current HP. */
  hp: number;

  /** Lane this unit belongs to (0,1,2...). */
  laneId: number;

  /** Current logical grid cell. */
  cell: GridCoord;

  /** Index of the current path segment start (points to path array). */
  pathSegmentIndex: number;

  /** Distance travelled along the current segment (0..segmentLength). */
  pathSegmentProgress: number;

  /** Precomputed segment lengths (cardinal=1, diagonal=~1.414). */
  pathSegmentLengths: number[];

  /** Tick when the current path segment started. */
  segmentStartTick?: number;

  /** Tick when the current path segment ends. */
  segmentEndTick?: number;

  /** Path segment start cell used to stabilize replication. */
  segmentStartCell?: GridCoord;

  /** Path segment end cell used to stabilize replication. */
  segmentEndCell?: GridCoord;

  /** Current behavior state. */
  state: UnitState;

  /** Remaining deploy delay before the unit becomes active. */
  deployDelayRemaining: number;

  /** Tick when deploy delay ends (inclusive). */
  deployEndTick: number;

  /** Remaining cooldown until this unit can attack again. */
  attackCooldownRemaining: number;

  /**
   * Current attack sub-phase. Drives windup/hit/recover timing so the
   * client animation lines up with the server damage instant.
   */
  attackPhase: AttackPhase;

  /** Server tick when the current attack windup started (snapshotted to clients). */
  attackPhaseStartTick: number;

  /** Server tick when the damage will be applied (computed at windup start). */
  attackPhaseHitTick: number;

  /** Server tick when the recover phase ends and the unit may walk again. */
  attackPhaseEndTick: number;

  /** Server time (seconds) when the current attack phase ends. */
  attackPhaseEndAtSeconds: number;

  /** Server time (seconds) when the damage will fire for the active windup. */
  attackPhaseHitAtSeconds: number;

  /**
   * Snapshot of the target locked at windup start. Used so the swing still
   * resolves (or cancels) even if targets shift mid-animation.
   */
  attackLockedTargetUnitId: number | null;

  /** Snapshot of the locked tower target (when the swing aims at a structure). */
  attackLockedTargetTowerId: string | null;

  /** Cached target cell of the swing (used by ranged projectile spawn). */
  attackLockedTargetCell: GridCoord | null;

  /** True when this is the unit's first attack against the locked target. */
  attackLockedIsFirstHit: boolean;

  /** Tick when the last attack was initiated. */
  lastAttackTick?: number | null;

  /** Tick when the current attack cooldown ends. */
  attackCooldownEndTick?: number | null;

  /** Optional remaining lifetime for "lifetime" buildings. */
  lifetimeRemaining: number | null;

  /** Current world-space (grid) position used for precise repaths and smoothing. */
  position: { x: number; y: number };

  /** Current target (either unit or tower). */
  targetUnitId: number | null;
  targetTowerId: string | null;

  /**
   * Last unit target id before switching/dropping. Used to detect re-acquisition
   * of the same target (no first-hit delay) vs genuinely new targets.
   */
  lastTargetUnitId?: number | null;

  /**
   * Set to true when a previously engaged enemy died and the unit should
   * re-pick its lane (and therefore its objective tower) on the next
   * movement tick. Clash Royale parity: a unit only switches lanes after
   * winning a fight - never just because the path is congested.
   *
   * The movement simulator consumes this flag in `ensureObjectiveAndPath`
   * and clears it after computing the new lane + objective.
   */
  needsLaneReselection?: boolean;

  /** Engagement target unit id while chasing an enemy inside aggro range. */
  engageTargetUnitId?: number | null;

  /** Engagement target tower id while chasing an enemy inside aggro range. */
  engageTargetTowerId?: string | null;

  /** True when the current path was generated to pursue an engagement target. */
  isEngagementPath?: boolean;

  /** Tick deadline to abandon engagement and return to objective to avoid infinite chases. */
  engageUntilTick?: number;

  /** Last tick when an engagement repath was computed (cooldown). */
  lastEngageRepathTick?: number;

  /** Timestamp in seconds when the last attack was initiated. */
  lastAttackAtSeconds?: number | null;

  /** Timestamp in seconds when the current attack cooldown ends. */
  attackCooldownEndAtSeconds?: number | null;

  /** Server timestamp in seconds until which retargeting is locked post-attack. */
  postAttackRetargetLockUntilSeconds?: number;

  /** Current primary objective tower id (princess/king) this unit is walking towards. */
  objectiveTowerId?: string | null;

  /** Kind of the current objective tower. */
  objectiveType?: ObjectiveKind;

  /**
   * Stable key for the structure (tower/building) this unit has already started attacking.
   * Used to allow Clash-style "pull" behavior only before the first committed hit.
   */
  committedStructureTargetKey?: string | null;

  /**
   * Swing commit (Targeting/TargetRetention): set when the unit ACQUIRES an
   * attack target in range, released when that first swing ends or is
   * cancelled. While set, the retention checks add the swing-commit grace band
   * so a drifting target still receives the owed hit.
   */
  swingCommitLocked?: boolean;

  /**
   * Structure key of the target the last swing STARTED against. Drives the
   * first-hit fraction (committedStructureTargetKey is set at acquisition, so
   * it can no longer tell "first swing on this structure").
   */
  lastSwingStructureKey?: string | null;

   /**
   * Previous logical cell from the last movement update.
   * Used to avoid immediate backtracking and improve determinism.
   */
  prevCell?: GridCoord;

  /**
   * Accumulated movement budget in "cells".
   * This is used to prevent large cell jumps when server deltaSeconds spikes.
   */
  moveCarryCells?: number;

  /**
   * Consecutive ticks where the unit did not reduce distance to its current goal.
   * Used for stuck detection without repathing every tick.
   */
  noProgressTicks?: number;

  /**
   * Previous sampled distance to the current goal (for debug and stuck heuristics).
   */
  prevObjectiveDistance?: number;

  /** Tick when path was last recomputed (anti-spam). */
  lastRepathTick?: number;

  /** True when the movement simulator should recompute the current path. */
  forceRepath?: boolean;

  /** Rolling buffer of recently visited cells used for stuck detection. */
  recentCells?: GridCoord[];

  /** Current pathing fallback mode. */
  pathingMode?: "normal" | "safe" | "strict";

  /** Last measured distance to the active objective (for progress tracking). */
  lastObjectiveDistance?: number;

  /** Number of consecutive ticks where distance to goal increased. */
  goalDistanceIncreaseStreak?: number;

  /** Number of consecutive ticks with positive progress (to exit fallback). */
  goalProgressStreak?: number;

  /** Next tick when a forced repath is allowed after an idle/failure cooldown. */
  nextPathRetryTick?: number;

  /** True when the unit has already been snapped once to a walkable cell. */
  snappedToWalkable?: boolean;

  /**
   * @summary Linearized path progress sample used to detect intra-cell advancement.
   * Helps disambiguate between true stalls and slow movement inside a single cell.
   */
  lastPathProgressSample?: number;

  /**
   * @summary True when the unit was blocked from entering a cell because it is already occupied.
   * Triggers an immediate repath with hard-blocked occupied cells on the next tick.
   */
  blockedByOccupancy?: boolean;

  /**
   * @summary Consecutive ticks the unit has been blocked by cell occupancy.
   * After a threshold, cell sharing is allowed as a last resort.
   */
  occupancyBlockedTicks?: number;

  /** Remaining stun duration in seconds. Stunned units cannot move or attack. */
  stunRemaining?: number;

  /** Spawner building cooldown remaining in seconds. */
  spawnCooldown?: number;

  // ---- Ability runtime (Abilities/*). All optional; absent = inactive. ----

  /**
   * True while an ability owns this unit's position and actions (dash flight,
   * spirit leap). Targeting and movement skip the unit while it is set.
   */
  abilityMotionLock?: boolean;

  /** Seconds of damage/stun/knockback immunity left (dash leap, spirit leap, spawn protection). */
  invulnerableRemaining?: number;

  /** Seconds left during which enemies (units and towers) cannot pick this unit as a target. */
  untargetableRemaining?: number;

  /** Per-ability state, created lazily by the ability modules. */
  abilityState?: UnitAbilityState;

  /** Statuses left by spells (Spells/*): freeze look, zone slow and pull. Created lazily. */
  spellStatus?: UnitSpellStatusState;

  // ---- Building runtime (Buildings/*). All optional; absent = inactive. ----

  /**
   * Every grid cell a MULTI-CELL building covers (Buildings/BuildingFootprint),
   * anchor included. Absent for one-cell bodies. Buildings never move, so it
   * is computed once at spawn.
   */
  footprintCells?: GridCoord[] | null;

  /** Per-building state, created lazily by the building modules. */
  buildingState?: UnitBuildingState;
}

/**
 * Runtime projectile entity.
 * Projectiles are simulated as "time until impact" and then apply damage.
 */
export interface ProjectileRuntime {
  id: number;
  team: BattleTeam;
  damage: number;
  splashRadiusCells: number;

  /** Target references. Only one of these should be set. */
  targetUnitId: number | null;
  targetTowerId: string | null;

  /** Remaining travel time until impact. */
  remainingTimeSeconds: number;

  /** Target position snapshot (used for splash radius). */
  targetCell: GridCoord;

  // ---- Combat feedback / homing flight (Combat/ProjectileSystem.ts). All
  // optional: a hand-built projectile without them keeps the legacy timer. ----

  /** Unit that fired the shot (kill credit, combat_hit attacker). */
  sourceUnitId?: number | null;

  /** Targeting of the shooter, copied at launch (splash air/ground gate survives its death). */
  sourceTargeting?: UnitTargeting | null;

  /** Launch point in cells (hit direction). */
  originCell?: { x: number; y: number } | null;

  /** Current homing position in cells. The bolt re-aims at the live target every tick. */
  currentX?: number;
  currentY?: number;

  /** Homing speed in cells per second. */
  speedCellsPerSecond?: number;

  /** Shooter's crown tower damage share (0..100), copied at launch so it survives its death. */
  crownTowerDamagePercent?: number;
}

/**
 * Result of the battle at any given time.
 * winnerTeam is null while battle is ongoing or ended in a draw.
 */
export interface BattleResult {
  winnerTeam: BattleTeam | null;
  reason:
    | "none"
    | "time_out"
    | "sudden_death"
    | "king_destroyed"
    | "all_towers_destroyed"
    | "all_disconnected";
}

/** Classifies an objective tower for pathing decisions. */
export type ObjectiveKind = "princess_left" | "princess_right" | "king";

/** Precomputed objective distance fields for a given defending team. */
export interface ObjectiveDistanceFieldSet {
  princessLeft: Float32Array;
  princessRight: Float32Array;
  king: Float32Array;
}

// ============================================================================
// ABILITIES (Abilities/*) - runtime config + per-unit state
// ============================================================================

/** Bandit-style gap closer: windup hold, then an invulnerable leap onto an enemy troop. */
export interface UnitDashRuntime {
  /** Minimum distance (cells) to the target for a dash to start. */
  minCells: number;
  /** Maximum distance (cells) to the target for a dash to start. */
  maxCells: number;
  /** Vulnerable, stun-cancellable hold before the leap (seconds). */
  windupSeconds: number;
  /** Leap duration (seconds). */
  durationSeconds: number;
  /** Arrival hit = damagePerHit × damageMultiplier. 0 = no arrival hit. */
  damageMultiplier: number;
  /** Seconds after a dash ends before another one may start. */
  cooldownSeconds: number;
  invulnerableDuringDash: boolean;
  untargetableDuringDash: boolean;
}

/** Prince-style charge: after walking `afterCells` the unit speeds up and its next melee hit is boosted. */
export interface UnitChargeRuntime {
  afterCells: number;
  speedMultiplier: number;
  damageMultiplier: number;
}

/** Units spawned in a ring around the body when this unit (troop or building) dies. */
export interface UnitDeathSpawnRuntime {
  spawnedUnitId: string;
  count: number;
  /** 0 = inherit the dying unit's level. */
  spawnedLevel: number;
  /** Damage immunity (seconds) given to each child. */
  spawnProtectionSeconds: number;
}

/** "None" = blast only (kamikaze troops): damage, no extra effect. */
export type SpiritEffectType = "Fire" | "Ice" | "Heal" | "None";

/** Kamikaze spirit: leaps onto its target and explodes (AoE + per-type effect). */
export interface UnitSpiritRuntime {
  effectType: SpiritEffectType;
  triggerRangeCells: number;
  aoeRadiusCells: number;
  impactDamageMultiplier: number;
  leapSeconds: number;
  burnDps: number;
  burnDurationSeconds: number;
  freezeDurationSeconds: number;
  healPerSecond: number;
  healDurationSeconds: number;
}

/** Delayed bomb dropped on the death cell (Balloon / Giant Skeleton). */
export interface UnitDeathBombRuntime {
  delaySeconds: number;
  radiusCells: number;
  damageMultiplier: number;
  knockbackCells: number;
}

/** One-shot AoE burst when the unit finishes deploying (Electro Wizard zap). */
export interface UnitSpawnDamageRuntime {
  radiusCells: number;
  damageMultiplier: number;
  stunSeconds: number;
  /** Share (0..100) of the burst dealt to crown towers. */
  towerDamagePercent: number;
}

/** Periodic summon waves (Witch). Also used by spawner buildings. */
export interface UnitSummonRuntime {
  spawnedUnitId: string;
  count: number;
  intervalSeconds: number;
  /** Delay before the first wave. 0 = use intervalSeconds. */
  firstIntervalSeconds: number;
  /** 0 = inherit the summoner's level. */
  spawnedLevel: number;
  spawnProtectionSeconds: number;
}

/** Stealth (Abilities/StealthSystem): untargetable while it has not attacked for `revealSeconds`. */
export interface UnitStealthRuntime {
  /** Seconds the unit stays visible after its last attack swing. */
  revealSeconds: number;
}

/**
 * Rage (Abilities/RageSystem): raged allied troops move and attack faster.
 * Sources: an aura around the living unit and/or a zone dropped where it dies.
 */
export interface UnitRageRuntime {
  moveSpeedMultiplier: number;
  attackSpeedMultiplier: number;
  /** Seconds a troop stays raged after leaving the aura / zone. */
  lingerSeconds: number;
  aura: boolean;
  auraRadiusCells: number;
  auraAffectsSelf: boolean;
  deathZone: boolean;
  deathZoneRadiusCells: number;
  deathZoneSeconds: number;
}

/** All ability config blocks of a unit. Absent block = ability off. */
export interface UnitAbilityStats {
  dash?: UnitDashRuntime | null;
  charge?: UnitChargeRuntime | null;
  deathSpawn?: UnitDeathSpawnRuntime | null;
  spirit?: UnitSpiritRuntime | null;
  deathBomb?: UnitDeathBombRuntime | null;
  spawnDamage?: UnitSpawnDamageRuntime | null;
  summon?: UnitSummonRuntime | null;
  stealth?: UnitStealthRuntime | null;
  rage?: UnitRageRuntime | null;
}

/** Replicated dash phase (UnitViewState.dashPhase). */
export enum DashPhase {
  None = 0,
  Windup = 1,
  Leap = 2,
}

/** In-flight dash (owned by DashSystem). */
export interface DashFlightState {
  phase: DashPhase;
  targetUnitId: number;
  startTick: number;
  windupEndTick: number;
  endTick: number;
  fromX: number;
  fromY: number;
  toCellX: number;
  toCellY: number;
}

/** In-flight spirit leap (owned by SpiritSystem). */
export interface SpiritLeapState {
  startTick: number;
  endTick: number;
  fromX: number;
  fromY: number;
  toCellX: number;
  toCellY: number;
  /** Unit whose aggro triggered the leap (re-aimed while flying); null for towers. */
  victimUnitId: number | null;
}

/**
 * Per-unit ability state. Each module owns its own slice (see the module's
 * summary for the fields it writes); other layers only read.
 */
export interface UnitAbilityState {
  // DashSystem
  dash?: DashFlightState | null;
  dashCooldownRemaining?: number;

  // ChargeSystem
  chargeWalkedCells?: number;
  isCharging?: boolean;
  chargeBonusReady?: boolean;

  // SpiritSystem
  spiritLeap?: SpiritLeapState | null;

  // StatusEffectSystem (burn DoT / heal HoT; freeze reuses the sim stun)
  burnRemaining?: number;
  burnDps?: number;
  healRemaining?: number;
  healHps?: number;

  // SpawnDamageSystem
  spawnDamageDone?: boolean;

  // SummonSystem
  summonNextTick?: number;
  summonWaveIndex?: number;

  // StealthSystem
  /** Hidden again from this tick on (pushed forward while the unit swings). */
  stealthRevealUntilTick?: number;
  stealthHidden?: boolean;

  // RageSystem (rage status of THIS unit, whatever the source)
  rageRemaining?: number;
  rageMoveMultiplier?: number;
  rageAttackMultiplier?: number;
}

/**
 * Statuses spells leave on a unit (Spells/*). The slow and the pull hold are
 * written by the zones of one tick and read by the movement / swings of the
 * NEXT tick; SpellMechanics clears them before the zones run again.
 */
export interface UnitSpellStatusState {
  /** Seconds of freeze LOOK left (Spells/SpellFreezeStatus). The gameplay is the sim stun. */
  freezeRemaining?: number;
  /** A zone slows this unit (multipliers below, strongest = lowest wins). */
  slowed?: boolean;
  slowMoveMultiplier?: number;
  slowAttackMultiplier?: number;
  /** A zone pulls this unit: its own walk is held (it may still attack). */
  pullHeld?: boolean;
}

// ============================================================================
// BUILDINGS (Buildings/*) - runtime config + per-unit state
// ============================================================================

/** One step of an inferno ramp: from `afterSeconds` of uninterrupted beam, damage × `damageMultiplier`. */
export interface InfernoStageRuntime {
  afterSeconds: number;
  damageMultiplier: number;
}

/** Inferno Tower damage ramp on a sustained target (Buildings/InfernoRampSystem). */
export interface UnitInfernoRuntime {
  /** Weakest first; stage 0 always starts at 0 s. */
  stages: InfernoStageRuntime[];
  /** A stun/freeze on the building wipes the charge (the Zap counter). */
  resetOnStun: boolean;
  /** Seconds the beam may go without a target before the charge drops (0 = instant). */
  resetGraceSeconds: number;
}

/** Tesla-style pop-up defense (Buildings/HiddenBuildingSystem). */
export interface UnitHiddenBuildingRuntime {
  /** Enemy distance (cells) that makes it pop up. */
  revealRangeCells: number;
  popupSeconds: number;
  sinkSeconds: number;
  /** Seconds with no enemy in reveal range before it sinks. */
  hideDelaySeconds: number;
}

/** Elixir Collector (Buildings/ElixirCollectorSystem). */
export interface UnitElixirCollectorRuntime {
  /** Seconds between payouts. */
  intervalSeconds: number;
  /** Delay before the first payout (0 = one interval). */
  firstIntervalSeconds: number;
  /** Elixir granted per payout (capped by the owner's max elixir). */
  amount: number;
}

/** Every building rule of a unit. Absent block = that rule is off. */
export interface UnitBuildingRules {
  /** Footprint in cells (1..4). Odd sizes are centered on the anchor, even sizes grow towards +x/+y. */
  footprintWidth: number;
  footprintHeight: number;
  /** HP drains linearly over the building's lifetime (Clash Royale decay). */
  decayHpOverLifetime: boolean;
  /** Mortar-style blind spot: targets closer than this (cells, center to center) cannot be hit. 0 = none. */
  minAttackRangeCells: number;
  hidden?: UnitHiddenBuildingRuntime | null;
  inferno?: UnitInfernoRuntime | null;
  elixirCollector?: UnitElixirCollectorRuntime | null;
}

/** Replicated hidden-building phase (UnitViewState.hiddenPhase). */
export enum HiddenBuildingPhase {
  /** Up: targetable, damageable, shooting. */
  Surfaced = 0,
  /** Underground: untargetable and immune to every damage/status source. */
  Hidden = 1,
  /** Popping up: targetable and damageable, cannot swing yet. */
  Rising = 2,
  /** Sinking back down: still targetable and damageable. */
  Sinking = 3,
}

/**
 * Per-building state. Each module owns its own slice (see the module's
 * summary for the fields it writes); other layers only read.
 */
export interface UnitBuildingState {
  // InfernoRampSystem
  infernoTargetKey?: string | null;
  infernoChargeTicks?: number;
  infernoStage?: number;
  infernoOffTargetTicks?: number;

  // HiddenBuildingSystem
  hiddenPhase?: HiddenBuildingPhase;
  hiddenPhaseEndTick?: number;
  hiddenIdleTicks?: number;

  // ElixirCollectorSystem
  elixirNextTick?: number;
  elixirPayoutIndex?: number;
}
