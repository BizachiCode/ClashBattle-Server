// src/modules/BattleSimulation/BattleSimulation.ts

import {
  AttackPhase,
  BattleMapConfig,
  BattleResult,
  BattleTeam,
  GridCoord,
  ProjectileRuntime,
  TowerConfig,
  TowerRuntime,
  TowerUnlockState,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
  distanceSquaredCells,
} from "./Session/BattleTypes.js";
import { GridNavMesh } from "./Navigation/GridNavMesh.js";
import { UnitMovementSimulator } from "./UnitMovementSimulator.js";
import { UnitSpellConfig } from "../DTOs/UnitConfigDTO.js";
import { SpellTargetRules } from "./Combat/SpellTargetRules.js";
import { BattleTuning, resolveBattleTuning } from "./Session/BattleTuning.js";
import {
  BattleSimulationEvent,
  BattleSimulationEventType,
} from "./Events/BattleSimulationEvents.js";
import { simConfig, isProduction, featureFlags } from "../../config.js";
import { BattleSimulationContext } from "./Combat/BattleSimulationContext.js";
import { CombatCandidate, ResolvedTarget } from "./Combat/CombatTypes.js";
import { DamageResolver } from "./Combat/DamageResolver.js";
import {
  buildUnitDiedPayload,
  DamageSource,
  DEATH_SNAPSHOT_HOLD_TICKS,
} from "./Combat/CombatFeedback.js";
import { ProjectileSystem } from "./Combat/ProjectileSystem.js";
import { AttackPhaseController } from "./Combat/AttackPhaseController.js";
import { TowerCombatSystem } from "./Combat/TowerCombatSystem.js";
import { TargetSelection } from "./Targeting/TargetSelection.js";
import { AggroPullRules } from "./Targeting/AggroPullRules.js";
import { TargetingController } from "./Targeting/TargetingController.js";
import { StructureCommitment } from "./Targeting/StructureCommitment.js";
import { TargetRetention } from "./Targeting/TargetRetention.js";
import { KingTowerRules } from "./Towers/KingTowerRules.js";
import { AbilityRegistry } from "./Abilities/AbilityRegistry.js";
import { BuildingSystems } from "./Buildings/BuildingSystems.js";
import { aimCellOf, isMultiCellBuilding } from "./Buildings/BuildingFootprint.js";
import { BuildingCombatRules } from "./Buildings/BuildingCombatRules.js";
import { SpellMechanics } from "./Spells/SpellMechanics.js";
import { SpellSlowStatus } from "./Spells/SpellSlowStatus.js";

/**
 * Parameters used when spawning a new unit into the simulation.
 * The server passes only validated data here.
 */
export interface SpawnUnitParams {
  team: BattleTeam;
  unitId: string;
  stats: UnitRuntimeStats;

  /** Deploy delay to wait before the unit can start moving/attacking. */
  deployDelaySeconds: number;

  /** Logical spawn cell coming from the client (column, row). */
  spawnCell: GridCoord;
}

/**
 * Parameters used when resolving a spell.
 */
export interface CastSpellParams {
  team: BattleTeam;
  unitId: string;
  stats: UnitRuntimeStats;

  /** Center of the spell in grid coordinates. */
  centerCell: GridCoord;

  /** Spell-specific configuration from UnitDefinition.spell. */
  spellConfig?: UnitSpellConfig | null;
}

/**
 * Runtime representation of an active spell (spells that persist over time).
 * Instant spells (Zap) are resolved immediately and do NOT create this.
 */
export interface ActiveSpellRuntime {
  id: number;
  team: BattleTeam;
  spellId: string;
  castShape: string;

  /** Current position in grid-cell coords. */
  posX: number;
  posY: number;

  /** Direction for line spells (normalized). */
  dirX: number;
  dirY: number;

  /** Speed in cells per second (for line spells). */
  speed: number;

  /** Total duration in seconds. */
  duration: number;

  /** Elapsed time in seconds. */
  elapsed: number;

  /** Damage to apply on hit. */
  damage: number;

  /** Radius for area spells or half-width for line spells. */
  radius: number;

  /** Line length (for directional spells). */
  lineLength: number;

  /** Line width (for directional spells). */
  lineWidth: number;

  /** Knockback distance in cells. */
  knockbackCells: number;

  /** Only knockback units with HP below this threshold (0 = all). */
  knockbackHpThreshold: number;

  /** Target filter (Combat/SpellTargetRules), same as the area spells. */
  spellTargets: string;

  /** Stun duration in seconds. */
  stunSeconds: number;

  /** Set of unit IDs already hit by this spell (to avoid double-hit). */
  hitUnitIds: Set<number>;

  /** Set of tower IDs already hit by this spell. */
  hitTowerIds: Set<string>;

  /** Total distance traveled (for line spells with max range). */
  distanceTraveled: number;

  /** Crown tower damage share (0..100) of the card; absent = 100. */
  crownTowerDamagePercent?: number;

  /** The stun is drawn as a freeze (Spells/SpellFreezeStatus). */
  stunAsFreeze?: boolean;
}

/**
 * A spell damage wave scheduled to resolve in the future.
 *
 * Created when a spell has a non-zero distance-scaled impact delay AND/OR
 * tickCount > 1. The first tick is offset by `impactDelay`; subsequent
 * ticks are spread evenly across `duration`. Each tick carries the damage
 * portion it should apply (`damagePerTick`).
 *
 * The `spell_cast` broadcast is emitted ONCE up front - the queue is
 * purely a damage scheduler.
 */
interface PendingSpellCast {
  /** Simulation elapsedSeconds value at which this tick should resolve. */
  applyAtSeconds: number;

  /** Frozen cast parameters resolved at the moment of cast. */
  params: CastSpellParams;

  /** Damage applied by this specific tick (already pre-divided across ticks). */
  damagePerTick: number;
}

export interface BattleSimulationRuntimeConfig {
  /** Delay after each swing start before a walking unit may start a new chase. */
  postAttackRetargetLockSeconds?: number;

  /** When true, destroying a king tower ends the match immediately. */
  instantWinOnKingTowerDestroyed?: boolean;

  /**
   * Fraction of the unit's attackCooldownSeconds applied as a "wind-up" delay
   * the first time a unit acquires a new target (0..1). Default 0.3 (~30% of
   * normal cooldown). Set to 0 for instant first attacks.
   */
  firstAttackCooldownFraction?: number;

  /** King tower starts active (GameplaySettings.kingTowerActiveFromStart). Default false. */
  kingTowerActiveFromStart?: boolean;

  /** King also wakes when a princess is damaged (GameplaySettings.activateKingTowerOnPrincessDamage). Default false. */
  activateKingTowerOnPrincessDamage?: boolean;

  /** Exported GameplaySettings battle tuning (Session/BattleTuning). Absent = the SO defaults. */
  tuning?: BattleTuning;
}

/**
 * Core battle simulation.
 * This class is pure in-memory and does not depend on Colyseus or TypeORM.
 * BattleRoom will own one instance and call step(deltaSeconds) every tick.
 *
 * Combat and targeting are split into dedicated subsystems under
 * `./Combat/*` and `./Targeting/*` for clarity. This class owns the entity
 * registries (units, towers, projectiles), the spatial index, the spell
 * pipeline, and the per-tick driver.
 */
export class BattleSimulation implements BattleSimulationContext {
  readonly map: BattleMapConfig;
  readonly navMesh: GridNavMesh;

  /** All towers indexed by tower id. */
  readonly towers = new Map<string, TowerRuntime>();

  /** All units indexed by runtime id. */
  readonly units = new Map<number, UnitRuntime>();

  /** All projectiles indexed by runtime id. */
  readonly projectiles = new Map<number, ProjectileRuntime>();

  /** All active (persistent) spells indexed by runtime id. */
  readonly activeSpells = new Map<number, ActiveSpellRuntime>();

  /**
   * Casts whose damage is scheduled in the future (distance-scaled impact
   * delay). The spell_cast broadcast has already been emitted; only the
   * damage application is pending.
   */
  private readonly pendingSpellCasts: PendingSpellCast[] = [];

  /** Accumulated battle time in seconds. */
  elapsedSeconds = 0;

  /** Deterministic simulation tick advanced exactly once per successful step(). */
  private simulationTick = 0;

  /** Maximum battle duration in seconds. */
  readonly matchDurationSeconds: number;

  /** Fixed tick rate used for deploy delays and view ticks. */
  readonly tickRate: number;

  /** Internal counters for runtime ids. */
  private nextUnitId = 1;
  private nextProjectileId = 1;
  private nextSpellId = 1;

  /** Unit movement orchestrator. */
  private readonly movementSimulator: UnitMovementSimulator;

  /** Combat & targeting subsystems (see Combat/ and Targeting/ folders). */
  private readonly damageResolver: DamageResolver;
  private readonly projectileSystem: ProjectileSystem;
  private readonly attackPhaseController: AttackPhaseController;
  private readonly towerCombatSystem: TowerCombatSystem;
  private readonly targetSelection: TargetSelection;
  private readonly aggroPullRules: AggroPullRules;
  private readonly targetingController: TargetingController;

  /** Ability modules (Abilities/*), driven through one hook per phase slot in step(). */
  readonly abilities: AbilityRegistry;

  /** Building modules (Buildings/*): footprint, decay, inferno, hidden, elixir collector. */
  readonly buildings: BuildingSystems;

  /** King tower activation rules (Towers/KingTowerRules). */
  readonly kingTowers: KingTowerRules;

  /** Spell modules (Spells/*): lingering zones, strongest-target strikes, unit drops, freeze look. */
  readonly spellMechanics: SpellMechanics;

  private readonly postAttackRetargetLockSeconds: number;

  /** Battle tuning shared with the subsystems (BattleSimulationContext.tuning). */
  readonly tuning: BattleTuning;
  private readonly instantWinOnKingTowerDestroyed: boolean;
  private readonly firstAttackCooldownFraction: number;

  // =========================================================================
  // OPTIMIZED MEMORY MANAGEMENT
  // =========================================================================

  /** Spatial hash grid for O(1) unit lookups. Pre-allocated for performance. */
  private unitSpatialBuckets = new Map<number, UnitRuntime[]>();

  /** Pool of reusable bucket arrays to reduce GC pressure. */
  private readonly bucketPool: UnitRuntime[][] = [];
  private readonly maxPooledBuckets = simConfig.maxPooledBuckets;

  /** Reusable buffers to avoid allocations during tick. */
  private readonly deadUnitRemovalBuffer: number[] = [];
  private readonly projectileRemovalBuffer: number[] = [];
  private readonly eventBuffer: BattleSimulationEvent[] = [];

  /** Track which tick the spatial index was last built. */
  private indexedTick = Number.MIN_SAFE_INTEGER;

  /** Per-tick LOS cache to avoid redundant Bresenham walks. */
  private readonly losCache = new Map<string, boolean>();

  /**
   * Units that died this tick and are pending removal.
   * They are kept for 1 tick so the client receives the death snapshot (hp=0).
   */
  private readonly pendingDeadUnits = new Map<number, UnitRuntime>();

  /**
   * Dead units awaiting removal: unit id -> tick at which to delete it from
   * `units`. The corpse is held DEATH_SNAPSHOT_HOLD_TICKS (Combat/CombatFeedback.ts)
   * so the hp=0 write and the map delete never share one schema patch.
   */
  private readonly unitRemovalDeadlines = new Map<number, number>();

  /** Reusable buffer for projectile impact targets (avoids per-impact allocation). */
  private readonly impactEnemies: { cell: GridCoord; unit?: UnitRuntime; tower?: TowerRuntime }[] = [];

  /** Performance metrics (only tracked in development). */
  private perfMetrics = {
    lastTickDurationMs: 0,
    avgTickDurationMs: 0,
    tickCount: 0,
    peakUnits: 0,
  };

  /** Cached battle result. winnerTeam stays null while undecided. */
  private result: BattleResult = {
    winnerTeam: null,
    reason: "none",
  };

  constructor(
    map: BattleMapConfig,
    towerConfigs: TowerConfig[],
    navMesh: GridNavMesh,
    matchDurationSeconds: number,
    tickRate: number,
    runtimeConfig?: BattleSimulationRuntimeConfig,
  ) {
    this.map = map;
    this.navMesh = navMesh;
    this.matchDurationSeconds = matchDurationSeconds;
    this.tickRate = tickRate;
    this.tuning = runtimeConfig?.tuning ?? resolveBattleTuning(null);
    this.postAttackRetargetLockSeconds = Math.max(
      0,
      Number(runtimeConfig?.postAttackRetargetLockSeconds ?? 0),
    );
    this.instantWinOnKingTowerDestroyed =
      runtimeConfig?.instantWinOnKingTowerDestroyed !== false;
    this.firstAttackCooldownFraction = Math.max(
      0,
      Math.min(1, Number(runtimeConfig?.firstAttackCooldownFraction ?? 0.3)),
    );

    // King tower activation (Towers/KingTowerRules): the king starts dormant.
    this.kingTowers = new KingTowerRules(this.towers, {
      activeFromStart: runtimeConfig?.kingTowerActiveFromStart,
      activateOnPrincessDamage: runtimeConfig?.activateKingTowerOnPrincessDamage,
    });

    for (const cfg of towerConfigs) {
      const runtime: TowerRuntime = {
        id: cfg.id,
        config: cfg,
        team: cfg.team,
        hp: cfg.maxHp,
        alive: true,
        activated: this.kingTowers.initialActivated(cfg),
        attackCooldownRemaining: 0,
        lastAttackTick: null,
        lastAttackAtSeconds: null,
        lastTargetCell: null,
      };
      this.towers.set(cfg.id, runtime);
    }

    this.validateTowerRegistry();

    this.movementSimulator = new UnitMovementSimulator(
      this.map,
      this.navMesh,
      this.towers,
      this.tickRate,
      this.tuning,
    );

    // Combat layer: damage -> projectiles -> attack phase machine -> towers.
    this.damageResolver = new DamageResolver(this);
    this.projectileSystem = new ProjectileSystem(this, this.damageResolver);
    this.attackPhaseController = new AttackPhaseController(
      this,
      this.damageResolver,
      this.projectileSystem,
    );
    this.towerCombatSystem = new TowerCombatSystem(this, this.damageResolver);

    // Targeting layer: pure selection -> aggro pulls -> state machine driver.
    this.targetSelection = new TargetSelection(this);
    this.aggroPullRules = new AggroPullRules(this, this.targetSelection);
    this.targetingController = new TargetingController(
      this,
      this.targetSelection,
      this.aggroPullRules,
      {
        onTransitionToWalking: (unit) => this.transitionToWalking(unit),
        onAttackTargetCommitted: (unit, target) =>
          this.onAttackTargetCommitted(unit, target),
        onBeginReactiveEngage: (unit, target) =>
          this.beginReactiveEngage(unit, target),
        onSwitchAttackTarget: (unit, target) =>
          this.switchAttackTarget(unit, target),
        cancelOngoingSwing: (unit, reason) =>
          this.attackPhaseController.cancelOngoingSwing(unit, reason),
      },
      this.firstAttackCooldownFraction,
      this.postAttackRetargetLockSeconds,
    );

    // Ability layer (Abilities/*): one module per mechanic, wired to the sim
    // through these closures and driven by the phase hooks in step().
    this.abilities = new AbilityRegistry(this, {
      damage: this.damageResolver,
      attacks: this.attackPhaseController,
      mapWidth: this.map.width,
      mapHeight: this.map.height,
      applyStun: (unit, seconds) => this.applyStun(unit, seconds),
      applyKnockback: (unit, dirX, dirY, cells) => this.applyKnockback(unit, dirX, dirY, cells),
      spawnUnit: (params) => this.spawnUnit(params),
      isWalkableCell: (cell) => this.navMesh.isWalkableCell(cell),
      invalidateUnitSpatialIndex: () => {
        this.indexedTick = Number.MIN_SAFE_INTEGER;
      },
    });

    // Building layer (Buildings/*): same small-hook pattern as the abilities.
    this.buildings = new BuildingSystems(this, {
      attacks: this.attackPhaseController,
      mapWidth: this.map.width,
      mapHeight: this.map.height,
    });

    // Spell layer (Spells/*): same small-hook pattern as the abilities.
    this.spellMechanics = new SpellMechanics(this, {
      activeSpells: this.activeSpells,
      allocateSpellId: () => this.nextSpellId++,
      mapWidth: this.map.width,
      mapHeight: this.map.height,
      isWalkable: (x, y) => !this.map.walkable || !!this.map.walkable[y * this.map.width + x],
      invalidateUnitSpatialIndex: () => {
        this.indexedTick = Number.MIN_SAFE_INTEGER;
      },
      damage: this.damageResolver,
      applyStun: (unit, seconds) => this.applyStun(unit, seconds),
      areaHit: (params) => this.castAreaSpell(params),
      spawnChild: (team, unitId, level, cell, delay) =>
        this.abilities.children.spawn(team, unitId, level, cell, 0, delay),
      addRageZone: (zone) => this.abilities.rage.addZone(zone),
      isInvulnerable: (unit) => this.abilities.isInvulnerable(unit),
    });
  }

  /**
   * @internal Exposed via {@link BattleSimulationContext}: damage of the melee
   * (or hitscan beam) hit `unit` lands now, including ability bonuses (charge)
   * and the building inferno ramp.
   */
  resolveAttackHitDamage(unit: UnitRuntime): number {
    return this.abilities.resolveAttackHitDamage(unit) * this.buildings.damageMultiplier(unit);
  }

  /** @internal Exposed via {@link BattleSimulationContext}: rage hit speed (Abilities/RageSystem) x zone slow (Spells/SpellSlowStatus). */
  attackSpeedMultiplier(unit: UnitRuntime): number {
    return this.abilities.attackSpeedMultiplier(unit) * SpellSlowStatus.attackSpeedMultiplierOf(unit);
  }

  /** @internal Allocates a new projectile id (used by ProjectileSystem). */
  allocateProjectileId(): number {
    return this.nextProjectileId++;
  }

  /** @internal Marks unit occupancy as dirty so movement repaths if needed. */
  markOccupancyDirty(): void {
    this.movementSimulator.markOccupancyDirty();
  }

  /** @internal Hook for DamageResolver when a tower is destroyed. */
  onTowerDestroyed(tower: TowerRuntime): void {
    // A fallen princess tower wakes its team's king.
    this.kingTowers.onTowerDestroyed(tower);
    this.movementSimulator.onTowerDestroyed(tower, this.units.values());
  }

  /** @internal Hook for DamageResolver: a tower lost HP (any source wakes a king). */
  onTowerDamaged(tower: TowerRuntime, prevHp: number): void {
    this.kingTowers.onTowerDamaged(tower, prevHp);
  }

  /** @internal Convenience accessor used by combat/targeting subsystems. */
  getUnit(id: number): UnitRuntime | undefined {
    return this.units.get(id);
  }

  /**
   * @internal Test seam: lets unit tests drive a targeting pass directly
   * without spinning a full `step()`. Production code must call `step()`.
   */
  updateTargeting(): void {
    this.targetingController.update();
  }

  /** @internal Convenience accessor used by combat/targeting subsystems. */
  getTower(id: string): TowerRuntime | undefined {
    return this.towers.get(id);
  }

  /** Returns current battle result. */
  getResult(): BattleResult {
    return this.result;
  }

  private validateTowerRegistry(): void {
    const checkTeam = (team: BattleTeam): void => {
      let kings = 0;
      let princesses = 0;

      for (const tower of this.towers.values()) {
        if (tower.team !== team) continue;
        if (tower.config.isKing) kings += 1;
        else princesses += 1;
      }

      if (kings !== 1) {
        throw new Error(
          `[BattleSimulation] Invalid tower registry for team=${team}: expected 1 king, got ${kings}.`,
        );
      }

      if (princesses < 1) {
        throw new Error(
          `[BattleSimulation] Invalid tower registry for team=${team}: expected at least 1 princess tower, got ${princesses}.`,
        );
      }
    };

    checkTeam(BattleTeam.Player1);
    checkTeam(BattleTeam.Player2);
  }

  /** Current deterministic simulation tick. */
  get currentTick(): number {
    return this.simulationTick;
  }

  /**
   * Drains all simulation events emitted since the previous read.
   */
  drainEvents(): BattleSimulationEvent[] {
    if (this.eventBuffer.length === 0) {
      return [];
    }

    return this.eventBuffer.splice(0, this.eventBuffer.length);
  }

  /**
   * Builds a TowerUnlockState snapshot for placement rules.
   * It uses princess towers on both teams and marks them as destroyed
   * when their runtime hp <= 0 or alive == false.
   */
  getTowerUnlockState(): TowerUnlockState {
    const state: TowerUnlockState = {
      teamALeftDestroyed: false,
      teamARightDestroyed: false,
      teamBLeftDestroyed: false,
      teamBRightDestroyed: false,
    };

    const resolveByTeam = (
      team: BattleTeam,
    ): { left: TowerRuntime | null; right: TowerRuntime | null } => {
      const princesses: TowerRuntime[] = [];
      for (const tower of this.towers.values()) {
        if (tower.team !== team || tower.config.isKing) continue;
        princesses.push(tower);
      }

      let left = princesses.find((t) => t.config.laneId === 0) ?? null;
      let right = princesses.find((t) => t.config.laneId === 1) ?? null;

      if (!left || !right) {
        const sorted = princesses
          .slice()
          .sort((a, b) => a.config.cell.x - b.config.cell.x);
        if (!left && sorted.length > 0) left = sorted[0];
        if (!right && sorted.length > 1) right = sorted[sorted.length - 1];
      }

      return { left, right };
    };

    const isDestroyed = (tower: TowerRuntime | null): boolean =>
      !!tower && (!tower.alive || tower.hp <= 0);

    const teamA = resolveByTeam(BattleTeam.Player1);
    const teamB = resolveByTeam(BattleTeam.Player2);

    state.teamALeftDestroyed = isDestroyed(teamA.left);
    state.teamARightDestroyed = isDestroyed(teamA.right);
    state.teamBLeftDestroyed = isDestroyed(teamB.left);
    state.teamBRightDestroyed = isDestroyed(teamB.right);

    return state;
  }

  /**
   * @summary Spawns a new unit by resolving the closest lane and computing a navmesh path.
   * @param params Validated spawn parameters from BattleSession.
   * @returns The spawned UnitRuntime or null when no lane can be resolved.
   */
  spawnUnit(params: SpawnUnitParams): UnitRuntime | null {
    // Find a free cell for spawning (avoid overlapping with units in same layer).
    // A multi-cell building keeps its anchor: its whole footprint was already
    // validated (Buildings/BuildingPlacementRules) and shifting it could push
    // part of the body onto an illegal cell.
    const isFlying = params.stats.movement === "Flying";
    const spawnCell = isMultiCellBuilding(params.stats)
      ? { x: params.spawnCell.x | 0, y: params.spawnCell.y | 0 }
      : this.movementSimulator.findNearestFreeCell(
          params.spawnCell,
          -1, // -1 = no existing unit id to exclude
          isFlying,
        );

    const laneId = this.movementSimulator.resolveLaneForSpawn(
      spawnCell,
      params.team,
    );

    if (laneId === null) {
      console.warn(
        `[BattleSimulation] Cannot spawn unit: no lane found for cell=(${spawnCell.x},${spawnCell.y}) team=${params.team}`,
      );
      return null;
    }

    const spawnPath = this.movementSimulator.buildSpawnPath(
      params.team,
      laneId,
      spawnCell,
    );

    if (!spawnPath) {
      console.warn(
        `[BattleSimulation] Cannot spawn unit: no objective found for team=${params.team}`,
      );
      return null;
    }

    const finalPath = spawnPath.path;
    const segmentLengths = this.buildSegmentLengths(finalPath);
    const maxHp = Math.max(1, params.stats.maxHp);
    const id = this.nextUnitId++;
    const currentTick = this.currentTick;
    const deployTicks = Math.ceil(params.deployDelaySeconds * this.tickRate);
    const hasDeployDelay = deployTicks > 0 && params.deployDelaySeconds > 0;
    const initialState = hasDeployDelay
      ? UnitState.Deploying
      : this.canUnitMoveByStats(params.stats)
      ? UnitState.Walking
      : UnitState.Attacking;

    const segmentStartCell = finalPath[0];
    const segmentEndCell =
      finalPath.length > 1 ? finalPath[1] : finalPath[0];
    const segmentLength =
      finalPath.length > 1
        ? segmentLengths[0] ?? Math.hypot(
            segmentEndCell.x - segmentStartCell.x,
            segmentEndCell.y - segmentStartCell.y,
          )
        : 0;
    const durationSeconds =
      params.stats.moveSpeedCellsPerSecond > 0
        ? segmentLength / params.stats.moveSpeedCellsPerSecond
        : 0;
    const durationTicks = Math.max(1, Math.ceil(durationSeconds * this.tickRate));

    const unit: UnitRuntime = {
      id,
      team: params.team,
      unitId: params.unitId,
      stats: params.stats,

      path: finalPath,
      rawPath: finalPath,
      simplifiedPath: finalPath,

      hp: maxHp,
      laneId,

      cell: { ...finalPath[0] },
      position: { x: finalPath[0].x, y: finalPath[0].y },
      pathSegmentIndex: 0,
      pathSegmentProgress: 0,
      pathSegmentLengths: segmentLengths,
      segmentStartTick: currentTick,
      segmentEndTick: currentTick + durationTicks,
      segmentStartCell: { ...segmentStartCell },
      segmentEndCell: { ...segmentEndCell },

      state: initialState,
      deployDelayRemaining: Math.max(0, params.deployDelaySeconds),
      deployEndTick: currentTick + (hasDeployDelay ? deployTicks : 0),
      attackCooldownRemaining: 0,
      attackPhase: AttackPhase.Idle,
      attackPhaseStartTick: 0,
      attackPhaseHitTick: 0,
      attackPhaseEndTick: 0,
      attackPhaseEndAtSeconds: 0,
      attackPhaseHitAtSeconds: 0,
      attackLockedTargetUnitId: null,
      attackLockedTargetTowerId: null,
      attackLockedTargetCell: null,
      attackLockedIsFirstHit: false,
      lastAttackTick: null,
      attackCooldownEndTick: null,
      lastAttackAtSeconds: null,
      attackCooldownEndAtSeconds: null,
      postAttackRetargetLockUntilSeconds: 0,
      lifetimeRemaining: params.stats.buildingLifetimeSeconds,

      targetUnitId: null,
      targetTowerId: null,
      engageTargetUnitId: null,
      engageTargetTowerId: null,
      objectiveTowerId: spawnPath.objective.tower.id,
      objectiveType: spawnPath.objective.kind,
      committedStructureTargetKey: null,
      lastRepathTick: currentTick,

      // Spawner buildings: initialize cooldown so first spawn waits the full interval.
      spawnCooldown: params.stats.isSpawner ? (params.stats.spawnInterval ?? 6) : undefined,
    };

    this.units.set(id, unit);
    this.indexedTick = Number.MIN_SAFE_INTEGER; // New unit occupies a cell

    // Immediately claim the cell in the occupancy map so subsequent spawns
    // in the same batch (multi-unit cards) see this unit and avoid its cell.
    this.movementSimulator.claimCellForSpawn(unit.cell, id, isFlying);
    // Buildings: footprint cells + centered body (Buildings/BuildingFootprint).
    // Every footprint cell is claimed now, so a same-tick spawn cannot land in it.
    this.buildings.onUnitSpawned(unit);
    // Abilities: a stealth body starts hidden (Abilities/StealthSystem).
    this.abilities.onUnitSpawned(unit);
    for (const cell of unit.footprintCells ?? []) {
      this.movementSimulator.claimCellForSpawn(cell, id, isFlying);
    }

    if (featureFlags.verboseSimulationLogs) {
      console.log(
        `[BattleSimulation] Spawned unit id=${id} type=${params.unitId} team=${params.team} lane=${laneId} hp=${unit.hp} cell=(${unit.cell.x},${unit.cell.y}) pathLen=${finalPath.length}`,
      );
    }

    this.emitEvent("unit_spawned", {
      unitRuntimeId: unit.id,
      team: unit.team,
      unitId: unit.unitId,
      laneId: unit.laneId,
      level: unit.stats?.level ?? 1,
      cell: { ...unit.cell },
      deployDelaySeconds: unit.deployDelayRemaining,
    });

    return unit;
  }

  /**
   * Resolves a spell immediately. No UnitRuntime is created.
   * Damage and radius come from UnitRuntimeStats (units.json).
   *
   * Emits one `spell_cast` event before applying damage so the client can
   * spawn the cosmetic VFX at the right cell, with the right radius and
   * lifetime - even for instantaneous AoE spells (Arrow Rain, Fireball,
   * Zap) that do not appear in `state.spells`.
   */
  castSpell(params: CastSpellParams): void {
    const spell = params.spellConfig;
    const castShape = spell?.castShape ?? "AreaOnGround";

    // Resolve the radius and lifetime the same way the per-shape methods
    // do, so the cosmetic VFX visible client-side matches the actual
    // damage footprint applied server-side.
    const radiusCells =
      (spell?.radius ?? 0) > 0
        ? spell!.radius
        : params.stats.splashRadiusCells > 0
        ? params.stats.splashRadiusCells
        : params.stats.aggroRangeCells;

    const durationSeconds = spell?.duration ?? 0;

    // Distance-scaled impact delay (clash-royale-style cast time). Applies to
    // every shape but the line - directional spells (the log) carry their
    // own travel time so an extra delay would feel laggy. The resolved
    // delay is shipped to the client so the telegraph animation lines up
    // with the actual damage tick.
    const impactDelaySeconds =
      castShape !== "DirectionalLine"
        ? this.resolveImpactDelaySeconds(params.team, params.centerCell, spell)
        : 0;

    // Forward direction in cell space, snapped to the dominant axis. For
    // directional spells (The Log) this is the roll direction; for area
    // spells it's just metadata included in the broadcast for clients that
    // care (e.g., orienting team-tinted VFX).
    const forward = this.resolveTeamForwardAxis(params.team);

    this.emitEvent("spell_cast", {
      unitId: params.unitId,
      team: params.team,
      cellX: params.centerCell.x,
      cellY: params.centerCell.y,
      radiusCells,
      durationSeconds,
      castShape,
      // Only meaningful for DirectionalLine spells; included for forward
      // compatibility (a single broadcast payload covers all spell shapes).
      lineLength: spell?.lineLength ?? 0,
      lineWidth: spell?.lineWidth ?? 0,
      dirX: forward.dx,
      dirY: forward.dy,
      impactDelaySeconds,
    });

    switch (castShape) {
      case "DirectionalLine":
        this.castLineSpell(params, forward);
        break;
      case "AreaOnGround":
      default:
        // LingeringArea / StrikeStrongest / DeployUnits (Spells/SpellMechanics).
        if (this.spellMechanics.schedule(params, impactDelaySeconds)) break;
        this.scheduleAreaSpell(params, impactDelaySeconds, durationSeconds, spell);
        break;
    }
  }

  /**
   * Plans and enqueues area-spell damage waves.
   *
   * - `tickCount == 1` and `impactDelay == 0`: applies damage immediately
   *   (legacy single-shot path).
   * - `tickCount == 1` and `impactDelay > 0`: applies a single wave after
   *   the delay.
   * - `tickCount > 1`: spreads N ticks across `durationSeconds` starting
   *   at `impactDelay`. Each tick deals `total / tickCount` damage so the
   *   stat sheet remains the source of truth for total per-cast damage.
   */
  private scheduleAreaSpell(
    params: CastSpellParams,
    impactDelaySeconds: number,
    durationSeconds: number,
    spell: UnitSpellConfig | null | undefined,
  ): void {
    const tickCount = Math.max(1, Math.floor(spell?.tickCount ?? 1));
    const totalDamage = params.stats.damagePerHit;
    const damagePerTick = totalDamage / tickCount;

    if (tickCount === 1 && impactDelaySeconds <= 0) {
      // Fast path: legacy single-shot AoE.
      this.castAreaSpell(params, totalDamage);
      return;
    }

    // Spread N ticks across the duration; first one lands at impactDelay.
    // Falls back to instant burst if duration <= 0.
    const spreadSeconds = Math.max(0, durationSeconds);
    const step = tickCount > 1 ? spreadSeconds / (tickCount - 1) : 0;

    for (let i = 0; i < tickCount; i++) {
      const offset = impactDelaySeconds + step * i;
      this.pendingSpellCasts.push({
        applyAtSeconds: this.elapsedSeconds + offset,
        params,
        damagePerTick,
      });
    }
  }

  /**
   * Computes the distance-scaled impact delay for a spell, in seconds.
   * Returns 0 when:
   * - min == max == 0 (mechanic disabled per-card)
   * - the caster's king tower is unknown (shouldn't happen, but fail-safe)
   *
   * Distance uses the king tower's footprint cell - destroyed kings still
   * have a valid cell, so this keeps working after a king falls.
   */
  private resolveImpactDelaySeconds(
    team: BattleTeam,
    castCell: GridCoord,
    spell: UnitSpellConfig | null | undefined,
  ): number {
    const minDelay = Math.max(0, spell?.minImpactDelaySeconds ?? 0);
    const maxDelay = Math.max(minDelay, spell?.maxImpactDelaySeconds ?? 0);
    if (maxDelay <= 0) return 0;

    const maxDistance = Math.max(0.01, spell?.delayMaxDistanceCells ?? 0);
    const kingCell = this.getKingCellForTeam(team);
    if (!kingCell) return minDelay;

    const distance = Math.sqrt(distanceSquaredCells(kingCell, castCell));
    const t = Math.min(1, distance / maxDistance);
    return minDelay + (maxDelay - minDelay) * t;
  }

  private getKingCellForTeam(team: BattleTeam): GridCoord | null {
    for (const tower of this.towers.values()) {
      if (tower.team === team && tower.config.isKing) return tower.config.cell;
    }
    return null;
  }

  /**
   * Resolves the canonical "forward" direction for a team in cell space,
   * snapped to the dominant axis. Used by directional spells (The Log) so
   * the roll direction tracks the actual arena layout rather than a
   * hardcoded +Y assumption. Falls back to legacy (+Y for P1, -Y for P2)
   * when either king cell isn't available.
   */
  private resolveTeamForwardAxis(team: BattleTeam): { dx: number; dy: number } {
    const ownKing = this.getKingCellForTeam(team);
    const enemyTeam =
      team === BattleTeam.Player1 ? BattleTeam.Player2 : BattleTeam.Player1;
    const enemyKing = this.getKingCellForTeam(enemyTeam);

    if (!ownKing || !enemyKing) {
      return { dx: 0, dy: team === BattleTeam.Player1 ? 1 : -1 };
    }

    const ddx = enemyKing.x - ownKing.x;
    const ddy = enemyKing.y - ownKing.y;

    if (Math.abs(ddx) >= Math.abs(ddy)) {
      return { dx: ddx >= 0 ? 1 : -1, dy: 0 };
    }
    return { dx: 0, dy: ddy >= 0 ? 1 : -1 };
  }

  /**
   * Processes spells whose impact delay has elapsed and applies their
   * damage. Called once per tick from step(). Skips entries whose target
   * window hasn't been reached yet.
   */
  private processPendingSpellCasts(): void {
    if (this.pendingSpellCasts.length === 0) return;

    let writeIndex = 0;
    for (let i = 0; i < this.pendingSpellCasts.length; i++) {
      const pc = this.pendingSpellCasts[i];
      if (this.elapsedSeconds >= pc.applyAtSeconds) {
        this.castAreaSpell(pc.params, pc.damagePerTick);
        continue;
      }
      if (writeIndex !== i) this.pendingSpellCasts[writeIndex] = pc;
      writeIndex++;
    }
    this.pendingSpellCasts.length = writeIndex;
  }

  /**
   * @summary AoE damage tick (Arrow Rain wave, Fireball, Zap).
   *
   * Applies one wave of damage in a circle. Honours the spell's
   * `spellTargets` filter (All / GroundOnly / AirOnly / TroopsOnly /
   * BuildingsOnly, Combat/SpellTargetRules) when picking who gets hit.
   * Knockback (with knockbackHpThreshold) and stun apply on EVERY wave.
   *
   * @param damageOverride Explicit damage value to apply (used by
   *        multi-tick spells where each wave deals total/tickCount).
   *        Pass `params.stats.damagePerHit` for single-shot.
   */
  private castAreaSpell(params: CastSpellParams, damageOverride?: number): void {
    const spell = params.spellConfig;
    const radius =
      (spell?.radius ?? 0) > 0
        ? spell!.radius
        : params.stats.splashRadiusCells > 0
        ? params.stats.splashRadiusCells
        : params.stats.aggroRangeCells;

    const damage = damageOverride !== undefined ? damageOverride : params.stats.damagePerHit;
    if (radius <= 0 || damage <= 0) {
      return;
    }

    const radiusSq = radius * radius;
    const center = params.centerCell;
    const knockbackCells = spell?.knockbackCells ?? 0;
    const knockbackHpThreshold = spell?.knockbackHpThreshold ?? 0;
    const stunSeconds = spell?.stunSeconds ?? 0;
    const targetFilter = spell?.spellTargets ?? "All";
    const allowTowers = SpellTargetRules.hitsTowers(targetFilter);

    for (const unit of this.units.values()) {
      if (unit.team === params.team || unit.hp <= 0) continue;
      // Deploying units are immune to all damage, knockback, and stun
      if (this.isUnitDeploying(unit)) continue;
      if (!SpellTargetRules.unitMatches(unit, targetFilter)) continue;

      // Use the unit's continuous position (not its integer cell). The
      // cell index updates lazily on transition commits, so mid-transition
      // units would otherwise be checked against a stale cell and miss
      // or false-hit at AoE edges. position tracks every tick exactly
      // where the unit visually is - which is what the player sees and
      // what tick-based damage needs to follow.
      const distSq = distanceSquaredCells(center, unit.position);
      if (distSq <= radiusSq) {
        this.applyDamageToUnit(unit, damage, { kind: "spell" });

        // Apply knockback (away from center). Same continuous-position
        // input so a unit straddling the center cell still gets pushed
        // along its actual offset vector, not the discretized one.
        if (knockbackCells > 0 && unit.hp > 0) {
          const canKnockback = SpellTargetRules.passesKnockbackThreshold(unit, knockbackHpThreshold);
          if (canKnockback) {
            const dx = unit.position.x - center.x;
            const dy = unit.position.y - center.y;
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len > 0.001) {
              this.applyKnockback(unit, dx / len, dy / len, knockbackCells);
            }
          }
        }

        // Apply stun
        if (stunSeconds > 0 && unit.hp > 0) {
          this.applyStun(unit, stunSeconds);
          this.spellMechanics.onSpellStun(unit, spell, stunSeconds);
        }
      }
    }

    if (allowTowers) {
      for (const tower of this.towers.values()) {
        if (tower.team === params.team || !tower.alive || tower.hp <= 0) {
          continue;
        }

        const distSq = this.distanceSquaredToTowerFootprint(center, tower);
        if (distSq <= radiusSq) {
          // Towers take damage only - never knockback or stun. They are
          // fixed structures and must stay anchored to their footprint.
          // applyKnockback / applyStun are typed for UnitRuntime so they
          // physically cannot be called on a TowerRuntime; this comment
          // is here as a guard against anyone bypassing the type system.
          this.applyDamageToTower(tower, damage, {
            kind: "spell",
            crownTowerDamagePercent: params.stats.crownTowerDamagePercent,
          });
        }
      }
    }
  }

  /**
   * @summary Creates a persistent line spell (e.g., The Log).
   * The spell entity moves over time and hits units in its path.
   *
   * <p>`forward` is the king-tower-derived roll direction snapped to the
   * dominant cell axis (e.g. {dx:1, dy:0} for grids that lay teams along
   * the column axis, {dx:0, dy:1} for row-aligned arenas). Callers compute
   * it once via <see cref="resolveTeamForwardAxis"/> and pass it both into
   * the spell_cast broadcast and here, so client visual + server damage
   * agree on the travel direction regardless of grid orientation.</p>
   */
  private castLineSpell(
    params: CastSpellParams,
    forward: { dx: number; dy: number },
  ): void {
    const spell = params.spellConfig;
    if (!spell) return;

    const id = this.nextSpellId++;
    const active: ActiveSpellRuntime = {
      id,
      team: params.team,
      spellId: params.unitId,
      castShape: spell.castShape,
      posX: params.centerCell.x,
      posY: params.centerCell.y,
      dirX: forward.dx,
      dirY: forward.dy,
      speed: spell.speed > 0 ? spell.speed : 6,
      duration: spell.duration > 0 ? spell.duration : 1.6,
      elapsed: 0,
      damage: params.stats.damagePerHit,
      radius: spell.radius,
      lineLength: spell.lineLength > 0 ? spell.lineLength : 9.6,
      lineWidth: spell.lineWidth > 0 ? spell.lineWidth : 3.9,
      knockbackCells: spell.knockbackCells ?? 0,
      knockbackHpThreshold: spell.knockbackHpThreshold ?? 0,
      spellTargets: spell.spellTargets ?? "All",
      stunSeconds: spell.stunSeconds ?? 0,
      hitUnitIds: new Set(),
      hitTowerIds: new Set(),
      distanceTraveled: 0,
      crownTowerDamagePercent: params.stats.crownTowerDamagePercent,
      stunAsFreeze: spell.stunAsFreeze === true,
    };

    this.activeSpells.set(id, active);
  }

  /**
   * Advances the simulation by deltaSeconds.
   * This method is called every tick from BattleRoom.
   * @performance Optimized for minimal allocations and O(n) complexity
   */
  step(deltaSeconds: number): void {
    // Early exit checks (fast path)
    if (this.result.winnerTeam !== null || this.result.reason !== "none") {
      return;
    }

    if (deltaSeconds <= 0) {
      return;
    }

    // Performance timing (only in development)
    const startTime = !isProduction ? performance.now() : 0;

    this.elapsedSeconds += deltaSeconds;
    this.simulationTick += 1;
    const currentTick = this.simulationTick;
    this.losCache.clear();

    if (this.elapsedSeconds >= this.matchDurationSeconds) {
      this.result = {
        winnerTeam: null,
        reason: "time_out",
      };
      return;
    }

    // === SIMULATION PHASES (order matters) ===

    // Phase 1: Update unit timers and lifecycle
    this.updateUnitLifecycle(deltaSeconds, currentTick);
    // Phase 1.7: abilities - deploy zaps, death-bomb fuses.
    this.abilities.afterLifecycle(currentTick);
    // Phase 1.8: buildings - lifetime HP decay.
    this.buildings.afterLifecycle(deltaSeconds);

    // Phase 2: Targeting decisions (no movement yet)
    this.targetingController.update();
    // Phase 2.9: abilities - dash start + flight (before the movement sim).
    this.abilities.beforeMovement(currentTick);

    // Phase 3: Movement (conditionally invalidates spatial index)
    this.movementSimulator.update(this.units.values(), deltaSeconds, currentTick);
    if (this.movementSimulator.anyUnitMovedCell) {
      this.indexedTick = Number.MIN_SAFE_INTEGER;
    }

    // Phase 3.5: re-evaluate targeting after movement so units that
    // entered range this tick can attack immediately.
    this.targetingController.update();
    // Phase 3.6: abilities - spirit leaps (pre-empt the normal swing).
    this.abilities.beforeCombat(currentTick);
    // Phase 3.7: buildings - inferno ramp (the swing of this tick uses the earned stage).
    this.buildings.beforeCombat(currentTick);

    // Phase 4: Combat resolution (advance attack phases, start new swings,
    // resolve tower fire and projectile travel/impacts).
    this.updateCombat(deltaSeconds);
    this.towerCombatSystem.update(deltaSeconds);
    this.projectileSystem.update(deltaSeconds);
    // Phase 4.9: buildings - hidden (Tesla) pop-up phase machine + guards.
    this.buildings.afterCombat(currentTick);
    // Phase 4.95: abilities - stealth hide / reveal (this tick's swings started).
    this.abilities.afterCombat(currentTick);

    // Phase 5: Active spells (e.g., rolling log)
    this.updateActiveSpells(deltaSeconds);

    // Phase 5a: Resolve deferred area-spell damage (distance-scaled cast
    // delay). Runs AFTER active spells so a fireball impact that destroys
    // a unit in the same tick as the log moves stays consistent in event
    // ordering with the cosmetic broadcast already emitted at cast time.
    this.processPendingSpellCasts();
    // Phase 5a.1: spell mechanics (zone/strike/drop impacts, zones, slow/pull/freeze statuses).
    this.spellMechanics.update(currentTick);

    // Phase 5b: Status effects (stun decrement)
    this.updateStatusEffects(deltaSeconds);
    // Phase 5c: abilities - burn/heal, i-frame + cooldown decay, summons/spawners.
    this.abilities.afterStatusEffects(deltaSeconds, currentTick);
    // Phase 5d: buildings - elixir collector payouts.
    this.buildings.afterStatusEffects(currentTick);

    // Phase 6: Cleanup dead units (delayed by 1 tick for sync)
    this.cleanupDeadUnits();
    // Phase 6.5: abilities - death bombs + death spawns of this tick's deaths.
    this.abilities.afterCleanup();

    // Phase 7: Victory check
    this.checkWinCondition();

    // Performance tracking (development only)
    if (startTime > 0) {
      const duration = performance.now() - startTime;
      this.perfMetrics.lastTickDurationMs = duration;
      this.perfMetrics.tickCount++;
      this.perfMetrics.avgTickDurationMs =
        (this.perfMetrics.avgTickDurationMs * (this.perfMetrics.tickCount - 1) + duration) /
        this.perfMetrics.tickCount;

      // Warn if tick takes too long (> 10ms at 20 TPS means lag)
      if (duration > 10 && this.perfMetrics.tickCount % 100 === 0) {
        console.warn(
          `[BattleSimulation] Slow tick: ${duration.toFixed(2)}ms (avg: ${this.perfMetrics.avgTickDurationMs.toFixed(2)}ms, units: ${this.units.size})`
        );
      }
    }
  }

  // -------------------------------------------------
  // Unit lifecycle and targeting
  // -------------------------------------------------

  /** @summary Handles deploy delays and unit lifetimes. */
  private updateUnitLifecycle(deltaSeconds: number, currentTick: number): void {
    for (const unit of this.units.values()) {
      if (unit.state === UnitState.Dead) continue;

      if (unit.lifetimeRemaining !== null) {
        unit.lifetimeRemaining -= deltaSeconds;
        if (unit.lifetimeRemaining <= 0) {
          unit.hp = 0;
        }
      }

      if (unit.state === UnitState.Deploying) {
        unit.deployDelayRemaining = Math.max(
          0,
          unit.deployDelayRemaining - deltaSeconds,
        );
        if (currentTick >= unit.deployEndTick) {
          unit.deployDelayRemaining = 0;
          unit.state = this.canUnitMove(unit)
            ? UnitState.Walking
            : UnitState.Attacking;
          if (unit.state === UnitState.Walking) {
            this.refreshSegmentTiming(unit, currentTick);
          }
        }
      }
    }
  }

  // -------------------------------------------------
  // Combat (delegates to AttackPhaseController)
  // -------------------------------------------------

  /**
   * @summary Drives the attack cycle for every Attacking unit:
   *   1. Advances any in-progress swing via {@link AttackPhaseController}.
   *   2. For idle attackers, validates range/LOS and tries to start a new
   *      windup. Damage is NOT applied here - it fires when the windup timer
   *      expires inside the phase controller, lining up with the client's
   *      hit frame.
   */
  private updateCombat(deltaSeconds: number): void {
    // 1) Advance phases for swings already in progress (Windup -> Hit -> Recover).
    this.attackPhaseController.update(deltaSeconds);

    // 2) Try to start new swings for units idling between hits.
    const nowSeconds = this.elapsedSeconds;
    for (const unit of this.units.values()) {
      if (unit.state !== UnitState.Attacking) continue;
      if (unit.attackPhase !== AttackPhase.Idle) continue;
      if (unit.hp <= 0) continue;
      if ((unit.stunRemaining ?? 0) > 0) continue;
      if (this.isUnitDeploying(unit)) continue;
      if (unit.attackCooldownRemaining > 0) continue;

      // Retention check (range + hysteresis + swing-commit grace, LOS, filters):
      // the SAME resolver the targeting controller keeps targets with, so the
      // two layers never disagree about a target at the range boundary.
      const target = this.resolveCurrentTarget(unit);
      if (!target) {
        if (this.canUnitMove(unit)) {
          this.transitionToWalking(unit);
        } else {
          unit.targetUnitId = null;
          unit.targetTowerId = null;
          unit.swingCommitLocked = false;
        }
        continue;
      }

      const isFirstHit = this.isFirstHitAgainstTarget(unit, target);
      const started = this.attackPhaseController.tryStartSwing(unit, target, isFirstHit);
      if (!started) continue;

      // Re-assert the structure commit (set at acquisition) + remember which
      // structure this swing went against (first-hit fraction bookkeeping).
      this.markStructureTargetCommitted(unit, target);
      unit.lastSwingStructureKey = this.getStructureTargetKey(target);
      unit.postAttackRetargetLockUntilSeconds =
        nowSeconds + this.postAttackRetargetLockSeconds;
    }
  }

  /**
   * @summary Decides whether a swing about to start should be treated as the
   * unit's first hit against this target. Used by the phase controller to
   * pick {@link UnitRuntimeStats#firstAttackHitFraction} over the default.
   */
  private isFirstHitAgainstTarget(unit: UnitRuntime, target: ResolvedTarget): boolean {
    // Never attacked before.
    if (unit.lastAttackTick == null) return true;

    // Switching to a different troop target.
    if (target.unitId !== undefined && target.unitId !== unit.lastTargetUnitId) {
      return true;
    }

    // Switching to a different structure than the one we last swung against
    // (lastSwingStructureKey: the commit key is set at acquisition, before the
    // first swing, so it can no longer tell a first swing apart).
    const structureKey = this.getStructureTargetKey(target);
    if (structureKey && structureKey !== unit.lastSwingStructureKey) {
      return true;
    }

    return false;
  }

  /**
   * @summary Transitions a unit from Attacking to Walking, clearing post-attack locks.
   * Clearing locks ensures the first attack on a new target is instant (Clash Royale behavior).
   */
  /**
   * @summary Transitions a unit from Attacking to Walking, clearing post-attack
   * locks and any in-flight swing so the next target acquisition is instant.
   */
  private transitionToWalking(unit: UnitRuntime): void {
    // Cancel any swing animation in progress so no orphan hits fire.
    if (unit.attackPhase !== AttackPhase.Idle) {
      this.attackPhaseController.cancelOngoingSwing(unit, "target_lost");
    }

    // Save last target so we can detect re-acquisition (no first-hit delay).
    if (unit.targetUnitId !== null) {
      unit.lastTargetUnitId = unit.targetUnitId;
    }
    unit.targetUnitId = null;
    unit.targetTowerId = null;
    unit.state = UnitState.Walking;
    // Left the target (lost / pulled away): drop the structure commit and the
    // swing commit, so a later re-approach is a fresh acquisition.
    StructureCommitment.clear(unit);
    unit.lastSwingStructureKey = null;
    unit.swingCommitLocked = false;
    // Clear post-attack locks so the unit can immediately scan for new targets.
    unit.postAttackRetargetLockUntilSeconds = 0;
    // Force occupancy rebuild and repath so the unit properly reclaims its cell.
    unit.forceRepath = true;
    unit.occupancyBlockedTicks = 0;
    this.movementSimulator.markOccupancyDirty();
  }

  /** @internal Callback invoked by the TargetingController when a swing is requested. */
  private onAttackTargetCommitted(_unit: UnitRuntime, _target: ResolvedTarget): void {
    // Targeting state was already mutated by the controller before this hook
    // runs. The actual swing is started later in updateCombat() once range
    // and cooldown have been re-validated. Reserved for future hooks
    // (e.g. telemetry, AI tells, audio pre-roll on snapshot).
  }

  // -------------------------------------------------
  // (Per-unit attack tick + tower fire + projectile travel are now owned by
  //  Combat/AttackPhaseController.ts, Combat/TowerCombatSystem.ts and
  //  Combat/ProjectileSystem.ts. updateCombat() above drives them in order.)
  // -------------------------------------------------
  // Status effects + cleanup
  // -------------------------------------------------

  // -------------------------------------------------
  // Active spells
  // -------------------------------------------------

  /**
   * @summary Advances all active (persistent) spells and applies their effects.
   * Line spells move forward and hit units/towers in their hitbox.
   */
  private updateActiveSpells(deltaSeconds: number): void {
    const toRemove: number[] = [];

    for (const spell of this.activeSpells.values()) {
      if (this.spellMechanics.ownsActiveSpell(spell)) continue; // zones: Spells/LingeringZoneSystem
      spell.elapsed += deltaSeconds;

      if (spell.castShape === "DirectionalLine") {
        // Move the spell forward
        const moveDistance = spell.speed * deltaSeconds;
        spell.posX += spell.dirX * moveDistance;
        spell.posY += spell.dirY * moveDistance;
        spell.distanceTraveled += moveDistance;

        // Axis-agnostic hitbox check. Project the candidate's relative
        // position onto the spell's forward direction (`forwardDist`) and
        // onto the perpendicular (`perpDist`). `forwardDist` controls the
        // along-roll depth (±0.5 to match the visual log thickness);
        // `perpDist` controls the lateral width (lineWidth/2 each side).
        //
        // For axis-aligned forward vectors (one of {(1,0), (-1,0), (0,1),
        // (0,-1)} this collapses to the previous behaviour when forward
        // was hardcoded to (0,±1), but now also works for column-aligned
        // arenas (forward along ±X).
        const halfWidth = spell.lineWidth / 2;
        const fx = spell.dirX;
        const fy = spell.dirY;

        for (const unit of this.units.values()) {
          if (unit.team === spell.team || unit.hp <= 0) continue;
          if (spell.hitUnitIds.has(unit.id)) continue;
          if (this.isUnitDeploying(unit)) continue;
          if (!SpellTargetRules.unitMatches(unit, spell.spellTargets)) continue;

          const relX = unit.position.x - spell.posX;
          const relY = unit.position.y - spell.posY;
          const forwardDist = relX * fx + relY * fy;
          const perpDist = Math.abs(relX * fy - relY * fx);

          if (Math.abs(forwardDist) <= 0.5 && perpDist <= halfWidth) {
            spell.hitUnitIds.add(unit.id);
            this.applyDamageToUnit(unit, spell.damage, { kind: "spell" });

            if (
              spell.knockbackCells > 0 &&
              unit.hp > 0 &&
              SpellTargetRules.passesKnockbackThreshold(unit, spell.knockbackHpThreshold)
            ) {
              this.applyKnockback(unit, spell.dirX, spell.dirY, spell.knockbackCells);
            }
            if (spell.stunSeconds > 0 && unit.hp > 0) {
              this.applyStun(unit, spell.stunSeconds);
              this.spellMechanics.onSpellStun(unit, spell, spell.stunSeconds);
            }
          }
        }

        for (const tower of this.towers.values()) {
          if (!SpellTargetRules.hitsTowers(spell.spellTargets)) break;
          if (tower.team === spell.team || !tower.alive || tower.hp <= 0) continue;
          if (spell.hitTowerIds.has(tower.id)) continue;

          const relX = tower.config.cell.x - spell.posX;
          const relY = tower.config.cell.y - spell.posY;
          const forwardDist = relX * fx + relY * fy;
          const perpDist = Math.abs(relX * fy - relY * fx);

          if (Math.abs(forwardDist) <= 0.5 && perpDist <= halfWidth) {
            spell.hitTowerIds.add(tower.id);
            // Towers take damage only - never knockback or stun (same
            // policy as the area-spell tower loop above). Keep this loop
            // free of side-effects beyond `applyDamageToTower`.
            this.applyDamageToTower(tower, spell.damage, {
              kind: "spell",
              crownTowerDamagePercent: spell.crownTowerDamagePercent,
            });
          }
        }

        // Line spells live until they cover the configured lineLength. The
        // legacy `elapsed >= duration` cap is intentionally NOT applied
        // here - duration on UnitData.spell is for area spells (how long
        // a tick-spread covers). Capping a line spell by duration would
        // make the log stop short whenever lineLength / speed > duration
        // (e.g. lineLength=20, speed=6 caps at 9.6 cells with the legacy
        // 1.6s default). The natural lifetime of a line spell IS
        // lineLength / speed; no extra timer needed.
        if (spell.distanceTraveled >= spell.lineLength) {
          toRemove.push(spell.id);
        }
      } else {
        // Non-line active spells: remove when duration expires
        if (spell.elapsed >= spell.duration) {
          toRemove.push(spell.id);
        }
      }
    }

    for (const id of toRemove) {
      this.activeSpells.delete(id);
    }
  }

  // -------------------------------------------------
  // Status effects (stun)
  // -------------------------------------------------

  /** @summary Decrements stun timers on all units. */
  private updateStatusEffects(deltaSeconds: number): void {
    for (const unit of this.units.values()) {
      if (unit.stunRemaining !== undefined && unit.stunRemaining > 0) {
        unit.stunRemaining -= deltaSeconds;
        if (unit.stunRemaining <= 0) {
          unit.stunRemaining = 0;
        }
      }
    }
  }

  // -------------------------------------------------
  // Knockback & Stun
  // -------------------------------------------------

  /**
   * @summary Applies knockback to a unit by moving it in a direction.
   * Checks walkability along the path and stops at the first blocked cell.
   */
  private applyKnockback(
    unit: UnitRuntime,
    dirX: number,
    dirY: number,
    distanceCells: number,
  ): void {
    // Static units (buildings) and flying units are immune to knockback
    if (unit.stats.isBuilding || unit.stats.movement === "Flying") return;
    // Ability gate: i-frames refuse it; a dash windup / charge ramp is interrupted.
    if (!this.abilities.onCrowdControl(unit)) return;

    const startX = unit.position.x;
    const startY = unit.position.y;

    // Step along the direction in 0.5 cell increments to find the farthest walkable position
    const stepSize = 0.5;
    let bestX = startX;
    let bestY = startY;

    for (let d = stepSize; d <= distanceCells; d += stepSize) {
      const testX = startX + dirX * d;
      const testY = startY + dirY * d;
      const cellX = Math.round(testX);
      const cellY = Math.round(testY);

      // Check bounds
      if (cellX < 0 || cellX >= this.map.width || cellY < 0 || cellY >= this.map.height) break;

      // Check walkability
      const idx = cellY * this.map.width + cellX;
      if (this.map.walkable && !this.map.walkable[idx]) break;

      bestX = testX;
      bestY = testY;
    }

    // Apply the new position
    unit.position.x = bestX;
    unit.position.y = bestY;
    unit.cell = { x: Math.round(bestX), y: Math.round(bestY) };

    // Force repath since position changed
    unit.forceRepath = true;
    unit.path = [];
    unit.pathSegmentIndex = 0;
    unit.pathSegmentProgress = 0;
    unit.pathSegmentLengths = [];

    // Reset attack state - cancel any swing animation in progress and clear
    // locks so the first attack after recovery is instant.
    if (unit.attackPhase !== AttackPhase.Idle) {
      this.attackPhaseController.cancelOngoingSwing(unit, "target_lost");
    }
    unit.targetUnitId = null;
    unit.targetTowerId = null;
    unit.state = UnitState.Idle;
    unit.postAttackRetargetLockUntilSeconds = 0;
    unit.attackCooldownRemaining = 0;
  }

  /**
   * @summary Applies stun to a unit, preventing movement and attacks.
   * Also resets the unit's current target (retarget after stun).
   */
  private applyStun(unit: UnitRuntime, durationSeconds: number): void {
    // Ability gate: i-frames refuse it; a dash windup / charge ramp is interrupted.
    if (!this.abilities.onCrowdControl(unit)) return;
    unit.stunRemaining = Math.max(unit.stunRemaining ?? 0, durationSeconds);
    // Buildings: the inferno charge is wiped at the stun instant (Zap counter).
    this.buildings.onStunned(unit);

    // Cancel any swing animation in progress so the damage doesn't fire while
    // the unit is stunned.
    if (unit.attackPhase !== AttackPhase.Idle) {
      this.attackPhaseController.cancelOngoingSwing(unit, "attacker_stunned");
    }

    // Reset target and locks so unit retargets instantly after stun
    unit.targetUnitId = null;
    unit.targetTowerId = null;
    unit.state = UnitState.Idle;
    unit.postAttackRetargetLockUntilSeconds = 0;
    unit.attackCooldownRemaining = 0;
  }

  /**
   * @summary Handles dead unit cleanup with delayed removal.
   * Dead units are kept for 1 tick so the client receives the death snapshot (hp=0).
   */
  private cleanupDeadUnits(): void {
    // Step 1: Remove corpses whose hold window elapsed
    if (this.unitRemovalDeadlines.size > 0) {
      let removedAny = false;
      for (const [id, removeAtTick] of this.unitRemovalDeadlines) {
        if (this.simulationTick < removeAtTick) continue;
        this.units.delete(id);
        this.pendingDeadUnits.delete(id);
        this.unitRemovalDeadlines.delete(id);
        removedAny = true;
      }
      if (removedAny) {
        this.indexedTick = Number.MIN_SAFE_INTEGER; // Dead units freed cells
      }
    }

    // Step 2: Find newly dead units and mark them for removal next tick
    this.deadUnitRemovalBuffer.length = 0;
    for (const [id, unit] of this.units) {
      if (unit.hp > 0 && unit.state !== UnitState.Dead) continue;
      if (this.pendingDeadUnits.has(id)) continue; // Already pending

      unit.state = UnitState.Dead;
      this.pendingDeadUnits.set(id, unit);
      this.unitRemovalDeadlines.set(id, this.simulationTick + DEATH_SNAPSHOT_HOLD_TICKS);
      // Death context (tick, killer, cause, overkill, cell) for the client's
      // death timing - see Combat/CombatFeedback.ts.
      this.emitEvent("unit_died", buildUnitDiedPayload(unit, this.simulationTick));
    }
  }

  /**
   * Returns all units including those pending death (for snapshot sync).
   * This ensures the client receives the death snapshot before removal.
   */
  getUnitsForSnapshot(): IterableIterator<UnitRuntime> {
    return this.units.values();
  }

  /**
   * Returns dead units that just died this tick (for immediate death events).
   */
  getNewlyDeadUnits(): ReadonlyMap<number, UnitRuntime> {
    return this.pendingDeadUnits;
  }

  // -------------------------------------------------
  // (Target selection helpers were moved to Targeting/TargetSelection.ts
  //  and Targeting/AggroPullRules.ts. The TargetingController consumes them
  //  via the BattleSimulationContext exposed by this class.)
  // -------------------------------------------------

  /**
   * @internal Iterates enemy units inside a square radius around `center`.
   * Lazily rebuilds the spatial hash when needed.
   */
  forEachEnemyUnitInRadius(
    team: BattleTeam,
    center: GridCoord,
    radiusCells: number,
    visitor: (unit: UnitRuntime) => void,
  ): void {
    this.ensureUnitSpatialIndex();

    // Padded by the largest building footprint reach: a multi-cell building is
    // bucketed on its anchor, which can sit farther than its nearest cell.
    // Callers post-filter by their own distance, so this only adds candidates.
    const radius = Math.max(0, Math.ceil(radiusCells)) + this.buildings.searchPadding;
    const minX = Math.max(0, center.x - radius);
    const maxX = Math.min(this.map.width - 1, center.x + radius);
    const minY = Math.max(0, center.y - radius);
    const maxY = Math.min(this.map.height - 1, center.y + radius);

    for (let y = minY; y <= maxY; y++) {
      const rowOffset = y * this.map.width;
      for (let x = minX; x <= maxX; x++) {
        const bucket = this.unitSpatialBuckets.get(rowOffset + x);
        if (!bucket || bucket.length === 0) continue;

        for (const unit of bucket) {
          if (unit.team === team) continue;
          visitor(unit);
        }
      }
    }
  }

  /**
   * Rebuilds the spatial hash grid for efficient unit lookups.
   * Uses object pooling to minimize GC pressure.
   * @performance O(n) where n = number of alive units
   */
  private ensureUnitSpatialIndex(): void {
    if (this.indexedTick === this.simulationTick) {
      return;
    }

    this.indexedTick = this.simulationTick;

    // Return all buckets to the pool before clearing
    for (const bucket of this.unitSpatialBuckets.values()) {
      bucket.length = 0; // Clear without deallocating
      if (this.bucketPool.length < this.maxPooledBuckets) {
        this.bucketPool.push(bucket);
      }
    }
    this.unitSpatialBuckets.clear();

    // Track peak units for performance monitoring
    let aliveCount = 0;

    for (const unit of this.units.values()) {
      // Skip dead/dying units
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;

      const x = unit.cell.x | 0;
      const y = unit.cell.y | 0;

      // Bounds check
      if (x < 0 || x >= this.map.width || y < 0 || y >= this.map.height) continue;

      const key = (y * this.map.width) + x;
      let bucket = this.unitSpatialBuckets.get(key);

      if (!bucket) {
        // Reuse pooled bucket or create new one
        bucket = this.bucketPool.pop() ?? [];
        this.unitSpatialBuckets.set(key, bucket);
      }

      bucket.push(unit);
      aliveCount++;
    }

    // Update performance metrics
    if (aliveCount > this.perfMetrics.peakUnits) {
      this.perfMetrics.peakUnits = aliveCount;
    }
  }

  /**
   * Returns current performance metrics (useful for debugging).
   */
  getPerformanceMetrics(): Readonly<typeof this.perfMetrics> {
    return this.perfMetrics;
  }

  /** Retention check of the current target (Targeting/TargetRetention). */
  private resolveCurrentTarget(unit: UnitRuntime): ResolvedTarget | null {
    return TargetRetention.resolveRetainedTarget(this, unit);
  }

  private getStructureTargetKey(
    target: { unitId?: number | null; towerId?: string | null } | null | undefined,
  ): string | null {
    if (!target) return null;
    if (target.towerId != null) {
      return `tower:${target.towerId}`;
    }
    if (target.unitId != null) {
      const enemy = this.units.get(target.unitId);
      if (enemy && enemy.stats.isBuilding) {
        return `unit:${enemy.id}`;
      }
    }
    return null;
  }

  private markStructureTargetCommitted(
    unit: UnitRuntime,
    target: { unitId?: number | null; towerId?: string | null } | null | undefined,
  ): void {
    const key = this.getStructureTargetKey(target);
    if (key) {
      unit.committedStructureTargetKey = key;
    }
  }

  private switchAttackTarget(unit: UnitRuntime, target: ResolvedTarget): void {
    // Cancel any swing animation already in flight; otherwise we'd land a hit
    // on the old structure right after switching.
    if (unit.attackPhase !== AttackPhase.Idle) {
      this.attackPhaseController.cancelOngoingSwing(unit, "target_lost");
    }

    unit.lastTargetUnitId = unit.targetUnitId;
    unit.targetUnitId = target.unitId ?? null;
    unit.targetTowerId = target.towerId ?? null;
    unit.engageTargetUnitId = null;
    unit.engageTargetTowerId = null;
    unit.engageUntilTick = undefined;
    unit.state = UnitState.Attacking;
    // Switched before committing: drop the stale structure commit, then
    // re-commit at once when the NEW target is itself a structure (reached-
    // range lock). The pull only switches to targets already in attack range,
    // so the swing commit applies too.
    StructureCommitment.clear(unit);
    this.markStructureTargetCommitted(unit, target);
    unit.swingCommitLocked = true;
    // Respect the cooldown still owed from the last hit (no free instant
    // attack after a switch); only a never-attacked unit gets the reduced
    // first-hit delay.
    unit.attackCooldownRemaining =
      unit.lastAttackTick == null
        ? unit.stats.attackCooldownSeconds * this.firstAttackCooldownFraction
        : Math.max(0, unit.attackCooldownRemaining);
  }

  private beginReactiveEngage(unit: UnitRuntime, target: ResolvedTarget): void {
    unit.lastTargetUnitId = unit.targetUnitId;
    unit.targetUnitId = null;
    unit.targetTowerId = null;
    unit.engageTargetUnitId = target.unitId ?? null;
    unit.engageTargetTowerId = target.towerId ?? null;
    unit.engageUntilTick =
      this.currentTick + Math.round(this.tuning.chaseLeashSeconds * this.tickRate);
    this.transitionToWalking(unit);
  }

  // (Pull / lookahead logic moved to Targeting/AggroPullRules.ts.
  //  Alternative-structure helpers moved to Targeting/TargetSelection.ts.)

  /**
   * @internal Checks if "unit" is allowed to hit the candidate according to
   * targeting + preferredTarget rules (Clash-style). Public so the targeting
   * subsystems can reuse it via {@link BattleSimulationContext}.
   */
  canUnitHitCandidate(
    unit: UnitRuntime,
    candidate: { unit?: UnitRuntime; tower?: TowerRuntime },
  ): boolean {
    const stats = unit.stats;

    // Ability untargetability (dash leap, spirit leap): no enemy may pick it.
    if (candidate.unit && this.abilities.isUntargetable(candidate.unit)) return false;

    const isTower = !!candidate.tower;
    const isBuilding =
      isTower || (candidate.unit ? candidate.unit.stats.isBuilding : false);
    const isTroop = !!candidate.unit && !candidate.unit.stats.isBuilding;
    const isFlying =
      !!candidate.unit && candidate.unit.stats.movement === "Flying";

    switch (stats.targeting) {
      case "GroundOnly":
        if (isFlying) return false;
        break;

      case "AirOnly":
        if (!isFlying) return false;
        break;

      case "BuildingsOnly":
        if (!isBuilding) return false;
        break;

      case "GroundAndAir":
      case "All":
      default:
        // GroundAndAir + All both hit every kind of target. Kept as
        // separate enum values for clarity in editor + JSON; the runtime
        // treats them identically.
        break;
    }

    switch (stats.preferredTarget) {
      case "BuildingOnly":
        if (!isBuilding) return false;
        break;

      case "TowerOnly":
        if (!isTower) return false;
        break;

      case "TroopOnly":
        if (!isTroop) return false;
        break;

      case "Any":
      default:
        break;
    }

    return true;
  }

  // -------------------------------------------------
  // Damage helpers
  // -------------------------------------------------

  /**
   * @summary Public damage entry point for spells, knockback and any other
   * system that bypasses the attack-phase machine. Delegates to the
   * {@link DamageResolver} so death/destruction side-effects are handled
   * once in a single place.
   */
  applyDamageToUnit(unit: UnitRuntime, damage: number, source?: DamageSource): void {
    this.damageResolver.applyToUnit(unit, damage, source);
  }

  applyDamageToTower(tower: TowerRuntime, damage: number, source?: DamageSource): void {
    this.damageResolver.applyToTower(tower, damage, source);
  }

  applyDamageToTarget(
    target: ResolvedTarget,
    damage: number,
    attackerTeam: BattleTeam,
  ): void {
    this.damageResolver.applyToTarget(target, damage, attackerTeam);
  }

  // -------------------------------------------------
  // Win condition
  // -------------------------------------------------

  private checkWinCondition(): void {
    if (!this.instantWinOnKingTowerDestroyed) {
      return;
    }

    let p1KingAlive = true;
    let p2KingAlive = true;

    for (const tower of this.towers.values()) {
      if (!tower.config.isKing) continue;

      const alive = tower.alive && tower.hp > 0;
      if (tower.team === BattleTeam.Player1) {
        p1KingAlive = alive;
      } else if (tower.team === BattleTeam.Player2) {
        p2KingAlive = alive;
      }
    }

    if (!p1KingAlive && !p2KingAlive) {
      this.result = { winnerTeam: null, reason: "king_destroyed" };
      return;
    }

    if (!p1KingAlive) {
      this.result = { winnerTeam: BattleTeam.Player2, reason: "king_destroyed" };
      return;
    }

    if (!p2KingAlive) {
      this.result = { winnerTeam: BattleTeam.Player1, reason: "king_destroyed" };
    }
  }

  /** @internal Pushed onto the per-tick event buffer; drained by BattleRoom. */
  emitEvent(type: BattleSimulationEventType, payload: unknown): void {
    this.eventBuffer.push({
      time: this.elapsedSeconds,
      type,
      payload,
    });
  }

  // -------------------------------------------------
  // Utility helpers
  // -------------------------------------------------

  private getTowerApproachCell(tower: TowerRuntime): GridCoord {
    if (tower.config.approachCells && tower.config.approachCells.length > 0) {
      return tower.config.approachCells[0];
    }
    return tower.config.approachCell ?? tower.config.cell;
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  getTowerFootprintCells(tower: TowerRuntime): GridCoord[] {
    if (tower.config.footprintCells && tower.config.footprintCells.length > 0) {
      return tower.config.footprintCells;
    }
    return [tower.config.cell];
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  getTowerTargetCellForAttacker(
    attackerPoint: { x: number; y: number },
    tower: TowerRuntime,
  ): GridCoord {
    const candidates = this.getTowerFootprintCells(tower);
    let best = candidates[0] ?? tower.config.cell;
    let bestDist = this.distanceSquaredPointToCell(attackerPoint, best);

    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      const dist = this.distanceSquaredPointToCell(attackerPoint, c);
      if (dist < bestDist) {
        best = c;
        bestDist = dist;
        continue;
      }
      if (dist === bestDist) {
        if (c.y < best.y || (c.y === best.y && c.x < best.x)) {
          best = c;
        }
      }
    }

    return { x: best.x, y: best.y };
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  distanceSquaredToTowerFootprint(
    from: { x: number; y: number },
    tower: TowerRuntime,
  ): number {
    let best = Number.POSITIVE_INFINITY;
    for (const cell of this.getTowerFootprintCells(tower)) {
      const d = this.distanceSquaredPointToCell(from, cell);
      if (d < best) best = d;
    }
    return best;
  }

  /**
   * Returns true when the target cell is inside the unit's attack range.
   * Melee units use Chebyshev distance (max of |dx|,|dy|) so they can attack
   * from diagonal adjacent cells. Ranged units use Euclidean distance.
   */
  /** @internal Exposed via {@link BattleSimulationContext}. */
  isWithinAttackRange(unit: UnitRuntime, targetCell: GridCoord): boolean {
    const attackRange = Math.max(0, unit.stats.attackRangeCells);
    if (!unit.stats.isRanged) {
      return this.chebyshevDistanceUnitToCell(unit, targetCell) <= attackRange + 1e-6;
    }
    const attackRangeSq = attackRange * attackRange;
    const distSq = this.distanceSquaredUnitToCell(unit, targetCell);
    return distSq <= attackRangeSq + 1e-6;
  }

  /**
   * Returns true when any tower footprint cell is inside the unit attack range.
   * Melee units use Chebyshev distance for consistency with unit-to-unit checks.
   */
  /** @internal Exposed via {@link BattleSimulationContext}. */
  isWithinAttackRangeToTower(
    unit: UnitRuntime,
    tower: TowerRuntime,
  ): boolean {
    const attackRange = Math.max(0, unit.stats.attackRangeCells);
    if (!unit.stats.isRanged) {
      for (const cell of this.getTowerFootprintCells(tower)) {
        if (this.chebyshevDistanceUnitToCell(unit, cell) <= attackRange + 1e-6) {
          return true;
        }
      }
      return false;
    }
    const attackRangeSq = attackRange * attackRange;
    const distSq = this.distanceSquaredToTowerFootprint(
      this.getUnitQueryPosition(unit),
      tower,
    );
    return distSq <= attackRangeSq + 1e-6;
  }

  /**
   * Checks line of sight for units that require it (ranged).
   * In Clash Royale style gameplay, ranged projectiles fly over any terrain
   * (river, obstacles, tower footprints), so LOS always passes.
   * The range check alone is sufficient for targeting validation.
   */
  /** @internal Exposed via {@link BattleSimulationContext}. */
  hasLineOfSightForUnit(_unit: UnitRuntime, _targetCell: GridCoord): boolean {
    return true;
  }

  /**
   * Towers use an approach cell that may sit beside blocked tower footprint cells.
   * Ranged units can get false LOS negatives when hugging the king/princess border.
   * Allow adjacency without strict LOS for tower shots to avoid deadlock at king.
   */
  /** @internal Exposed via {@link BattleSimulationContext}. */
  hasTowerLineOfSightForUnit(unit: UnitRuntime, tower: TowerRuntime): boolean {
    if (!unit.stats.isRanged) return true;
    // Structures shoot over the river / out of their own footprint.
    if (BuildingCombatRules.ignoresTowerLineOfSight(unit)) return true;

    const candidates: GridCoord[] = [];
    candidates.push(...this.getTowerFootprintCells(tower));
    if (tower.config.approachCells && tower.config.approachCells.length > 0) {
      candidates.push(...tower.config.approachCells);
    }
    if (tower.config.approachCell) {
      candidates.push(tower.config.approachCell);
    }

    for (const cell of candidates) {
      const distSq = this.distanceSquaredUnitToCell(unit, cell);
      if (distSq <= 2) return true;
      if (this.hasLineOfSight(unit.cell, cell)) return true;
    }

    return false;
  }

  /** Wrapper for navmesh line-of-sight checks (cached per tick). */
  private hasLineOfSight(from: GridCoord, to: GridCoord): boolean {
    if (from.x === to.x && from.y === to.y) return true;

    const key = `${from.x},${from.y},${to.x},${to.y}`;
    const cached = this.losCache.get(key);
    if (cached !== undefined) return cached;

    const result = this.hasLineOfSightGrid(from, to);
    this.losCache.set(key, result);
    return result;
  }

  private hasLineOfSightGrid(from: GridCoord, to: GridCoord): boolean {
    let x0 = from.x;
    let y0 = from.y;
    const x1 = to.x;
    const y1 = to.y;

    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (!(x0 === x1 && y0 === y1)) {
      if (!(x0 === x1 && y0 === y1)) {
        const cell = { x: x0, y: y0 };
        if (!this.navMesh.isWalkableCell(cell)) {
          return false;
        }
      }

      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        y0 += sy;
      }
    }

    return true;
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  getUnitQueryPosition(unit: UnitRuntime): { x: number; y: number } {
    return unit.position ?? unit.cell;
  }

  private distanceSquaredPointToCell(
    from: { x: number; y: number },
    to: GridCoord,
  ): number {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    return dx * dx + dy * dy;
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  distanceSquaredUnitToCell(unit: UnitRuntime, targetCell: GridCoord): number {
    return this.distanceSquaredPointToCell(this.getUnitQueryPosition(unit), targetCell);
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  chebyshevDistanceUnitToCell(unit: UnitRuntime, targetCell: GridCoord): number {
    const pos = this.getUnitQueryPosition(unit);
    return Math.max(Math.abs(pos.x - targetCell.x), Math.abs(pos.y - targetCell.y));
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  isUnitDeploying(unit: UnitRuntime, currentTick?: number): boolean {
    const tick = currentTick ?? this.currentTick;
    return unit.state === UnitState.Deploying && tick < unit.deployEndTick;
  }

  private canUnitMoveByStats(stats: UnitRuntimeStats): boolean {
    if (stats.isBuilding) return false;
    if (stats.movement === "Static") return false;
    if (stats.archetype === "Building") return false;
    if (stats.moveSpeedCellsPerSecond <= 0) return false;
    return true;
  }

  /** @internal Exposed via {@link BattleSimulationContext}. */
  canUnitMove(unit: UnitRuntime): boolean {
    return this.canUnitMoveByStats(unit.stats);
  }

  private buildSegmentLengths(path: GridCoord[]): number[] {
    const lengths: number[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      lengths.push(Math.hypot(b.x - a.x, b.y - a.y));
    }
    return lengths;
  }

  private refreshSegmentTiming(unit: UnitRuntime, currentTick: number): void {
    const path = unit.path;
    if (!path || path.length === 0) {
      unit.segmentStartTick = currentTick;
      unit.segmentEndTick = currentTick;
      unit.segmentStartCell = { ...unit.cell };
      unit.segmentEndCell = { ...unit.cell };
      return;
    }

    const segIndex = Math.min(unit.pathSegmentIndex, path.length - 1);
    const start = path[segIndex];
    const end = segIndex + 1 < path.length ? path[segIndex + 1] : start;
    const segLength =
      segIndex + 1 < path.length
        ? unit.pathSegmentLengths[segIndex] ??
          Math.hypot(end.x - start.x, end.y - start.y)
        : 0;
    const speed = unit.stats.moveSpeedCellsPerSecond;
    const durationSeconds = speed > 0 ? segLength / speed : 0;
    const durationTicks = Math.max(1, Math.ceil(durationSeconds * this.tickRate));

    unit.segmentStartTick = currentTick;
    unit.segmentEndTick = currentTick + durationTicks;
    unit.segmentStartCell = { ...start };
    unit.segmentEndCell = { ...end };
  }
}
