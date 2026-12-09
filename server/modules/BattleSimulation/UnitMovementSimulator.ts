/* =========================================================
 * UnitMovementSimulator.ts
 * @summary
 * Centralized movement logic for the battle simulation.
 *
 * Responsibilities:
 * - Resolve lane hints and primary objectives.
 * - Build navmesh paths with lane bias (soft guidance).
 * - Advance units along paths with deterministic progression.
 * - Handle basic repath and stuck detection.
 * ========================================================= */

import {
  BattleMapConfig,
  BattleTeam,
  GridCoord,
  ObjectiveKind,
  TowerRuntime,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
} from "./Session/BattleTypes.js";
import { GridNavMesh } from "./Navigation/GridNavMesh.js";
import { featureFlags } from "../../config.js";
import { BATTLE_TUNING_DEFAULTS, BattleTuning } from "./Session/BattleTuning.js";
import { ChargeSystem } from "./Abilities/ChargeSystem.js";
import { RageSystem } from "./Abilities/RageSystem.js";
import { SpellPull } from "./Spells/SpellPull.js";
import { SpellSlowStatus } from "./Spells/SpellSlowStatus.js";
import { aimCellOf, occupiedCellsOf } from "./Buildings/BuildingFootprint.js";
import { pickMeleeApproachCell } from "./Navigation/MeleeApproach.js";
import { orderLaneObjectives } from "./Navigation/LaneObjectiveRules.js";
import { resolveSideLane } from "./Navigation/LaneFallback.js";

interface ObjectiveResolveResult {
  tower: TowerRuntime;
  kind: ObjectiveKind;
}

interface PathBuildResult {
  path: GridCoord[];
  goal: GridCoord;
}

/**
 * @summary Central movement orchestrator using the GridNavMesh.
 */
export class UnitMovementSimulator {
  /** Charge ramp (Abilities/ChargeSystem): speed multiplier + walked-cells credit. */
  private readonly charge = new ChargeSystem();

  private readonly pathingDebugEnabled = featureFlags.debugPathing;
  private readonly movementDebugFlag = featureFlags.debugMovementFlag;
  private readonly movementTickDebugEnabled = featureFlags.debugMovementTicks;
  // Movement tuning from GameplaySettings > Movement (Session/BattleTuning).
  private readonly moveCarryCap: number;
  private readonly maxSpendPerTick: number;

  /** Set to true during update() if any unit changed its grid cell. */
  public anyUnitMovedCell = false;

  /**
   * @summary Real-time occupancy maps: cellKey -> unitId.
   * Ground and air units have separate layers so flying units can
   * share cells with ground units (they only block other flyers).
   * Stores one unit per cell (first to claim wins). This is intentionally
   * a soft system - it prevents most collisions without hard-blocking groups.
   */
  private groundOccupancyMap = new Map<number, Set<number>>();
  private airOccupancyMap = new Map<number, Set<number>>();
  /** Dirty flag: when true, the next update() will fully rebuild occupancy maps. */
  private occupancyDirty = true;

  constructor(
    private readonly map: BattleMapConfig,
    private readonly navMesh: GridNavMesh,
    private readonly towers: Map<string, TowerRuntime>,
    private readonly tickRate: number,
    private readonly tuning: BattleTuning = BATTLE_TUNING_DEFAULTS,
  ) {
    this.moveCarryCap = tuning.moveCarryCapCells;
    this.maxSpendPerTick = tuning.maxMoveCellsPerTick;
  }

  /** @summary Returns the correct occupancy map for a given movement layer. */
  private getOccupancyMap(isFlying: boolean): Map<number, Set<number>> {
    return isFlying ? this.airOccupancyMap : this.groundOccupancyMap;
  }

  private addOccupant(cell: GridCoord, unitId: number, isFlying: boolean): void {
    const key = cell.y * this.map.width + cell.x;
    const map = this.getOccupancyMap(isFlying);
    let occupants = map.get(key);
    if (!occupants) {
      occupants = new Set<number>();
      map.set(key, occupants);
    }
    occupants.add(unitId);
  }

  private removeOccupant(cell: GridCoord, unitId: number, isFlying: boolean): void {
    const key = cell.y * this.map.width + cell.x;
    const map = this.getOccupancyMap(isFlying);
    const occupants = map.get(key);
    if (!occupants) return;

    occupants.delete(unitId);
    if (occupants.size === 0) {
      map.delete(key);
    }
  }

  /**
   * @summary Rebuilds the occupancy maps from the current live unit positions.
   * Must be called at the beginning of each update() before movement processing.
   */
  /**
   * @summary Marks occupancy maps as dirty, forcing a full rebuild on next update().
   * Call when units are spawned or killed outside the normal movement loop.
   */
  markOccupancyDirty(): void {
    this.occupancyDirty = true;
  }

  rebuildOccupancy(units: Iterable<UnitRuntime>): void {
    if (!this.occupancyDirty) return;
    this.occupancyDirty = false;

    this.groundOccupancyMap.clear();
    this.airOccupancyMap.clear();
    for (const unit of units) {
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      // A multi-cell building occupies its whole footprint (Buildings/BuildingFootprint).
      for (const cell of occupiedCellsOf(unit)) {
        this.addOccupant(cell, unit.id, unit.stats.movement === "Flying");
      }
    }
  }

  /**
   * @summary Returns true if the cell is occupied by a unit in the same layer.
   * @param isFlying Whether the checking unit is flying (true) or ground (false).
   */
  isCellOccupiedByOther(cell: GridCoord, unitId: number, isFlying = false): boolean {
    const key = cell.y * this.map.width + cell.x;
    const map = this.getOccupancyMap(isFlying);
    const occupants = map.get(key);
    if (!occupants || occupants.size === 0) {
      return false;
    }

    for (const occupant of occupants) {
      if (occupant !== unitId) {
        return true;
      }
    }

    return false;
  }

  /**
   * @summary Claims a cell for a newly spawned unit directly in the occupancy map.
   * Called from BattleSimulation.spawnUnit so that multi-unit batch spawns
   * see each other and avoid cell collisions.
   * @param isFlying Whether the unit is flying (separate occupancy layer).
   */
  claimCellForSpawn(cell: GridCoord, unitId: number, isFlying = false): void {
    this.addOccupant(cell, unitId, isFlying);
    this.occupancyDirty = true;
  }

  /**
   * @summary Claims a cell for a unit in the occupancy map.
   * Releases any previously held cell by this unit.
   */
  private claimCell(unit: UnitRuntime, newCell: GridCoord): void {
    const isFlying = unit.stats.movement === "Flying";
    this.removeOccupant(unit.cell, unit.id, isFlying);
    this.addOccupant(newCell, unit.id, isFlying);
  }

  /**
   * @summary Finds the nearest unoccupied walkable cell around origin.
   * Used for spawning when the target cell is already occupied.
   * @param isFlying Whether the unit is flying (checks only same-layer occupancy).
   */
  findNearestFreeCell(origin: GridCoord, unitId: number, isFlying = false): GridCoord {
    if (
      this.navMesh.isWalkableCell(origin) &&
      !this.isCellOccupiedByOther(origin, unitId, isFlying) &&
      !this.hasNearbyAlly(origin, unitId, isFlying, 1)
    ) {
      return { ...origin };
    }
    const maxRadius = Math.min(8, Math.max(this.map.width, this.map.height));
    // Collect all candidate cells for this ring, then pick the one farthest from
    // nearby allies so spawned units spread out instead of clumping.
    for (let r = 1; r <= maxRadius; r++) {
      let best: GridCoord | null = null;
      let bestMinAllyDist = -1;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const cell = { x: origin.x + dx, y: origin.y + dy };
          if (
            this.navMesh.isWalkableCell(cell) &&
            !this.isCellOccupiedByOther(cell, unitId, isFlying)
          ) {
            const minAllyDist = this.minAllyDistance(cell, unitId, isFlying);
            if (minAllyDist > bestMinAllyDist) {
              best = cell;
              bestMinAllyDist = minAllyDist;
            }
          }
        }
      }
      if (best) return best;
    }
    return { ...origin };
  }

  /**
   * Returns true if any allied (same-layer) unit occupies a cell within the
   * given Chebyshev radius of `cell`.
   */
  private hasNearbyAlly(cell: GridCoord, unitId: number, isFlying: boolean, radius: number): boolean {
    const map = isFlying ? this.airOccupancyMap : this.groundOccupancyMap;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx === 0 && dy === 0) continue;
        const key = (cell.y + dy) * this.map.width + (cell.x + dx);
        const set = map.get(key);
        if (set) {
          for (const id of set) {
            if (id !== unitId) return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Returns the minimum Chebyshev distance to the nearest same-layer unit.
   * Returns Infinity if no nearby unit is found.
   */
  private minAllyDistance(cell: GridCoord, unitId: number, isFlying: boolean): number {
    const map = isFlying ? this.airOccupancyMap : this.groundOccupancyMap;
    let minDist = Number.POSITIVE_INFINITY;
    // Scan within radius 3 for nearby allies
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (dx === 0 && dy === 0) continue;
        const key = (cell.y + dy) * this.map.width + (cell.x + dx);
        const set = map.get(key);
        if (set) {
          for (const id of set) {
            if (id !== unitId) {
              const dist = Math.max(Math.abs(dx), Math.abs(dy));
              if (dist < minDist) minDist = dist;
            }
          }
        }
      }
    }
    return minDist;
  }

  private findAdjacentFreeCellToward(
    origin: GridCoord,
    goal: GridCoord,
    unitId: number,
    isFlying = false,
  ): GridCoord | null {
    const directions = [
      { dx: 1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
      { dx: -1, dy: 0 },
      { dx: 1, dy: 1 },
      { dx: 1, dy: -1 },
      { dx: -1, dy: 1 },
      { dx: -1, dy: -1 },
    ];

    let best: GridCoord | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const dir of directions) {
      const cell = { x: origin.x + dir.dx, y: origin.y + dir.dy };
      if (!this.navMesh.isWalkableCell(cell)) continue;
      if (this.isCellOccupiedByOther(cell, unitId, isFlying)) continue;

      if (Math.abs(dir.dx) === 1 && Math.abs(dir.dy) === 1) {
        const sideA = { x: origin.x + dir.dx, y: origin.y };
        const sideB = { x: origin.x, y: origin.y + dir.dy };
        if (!this.navMesh.isWalkableCell(sideA) || !this.navMesh.isWalkableCell(sideB)) {
          continue;
        }
      }

      const dist = this.distanceSquared(cell, goal);
      if (!best || dist < bestDist) {
        best = cell;
        bestDist = dist;
        continue;
      }

      if (dist === bestDist) {
        if (cell.y < best.y || (cell.y === best.y && cell.x < best.x)) {
          best = cell;
        }
      }
    }

    return best;
  }

  private prependPathStart(start: GridCoord, path: GridCoord[]): GridCoord[] {
    if (!path || path.length === 0) {
      return [{ ...start }];
    }

    if (this.sameCell(path[0], start)) {
      return path;
    }

    return [{ ...start }, ...path];
  }

  /**
   * @summary Resolves a lane id using the painted lane corridor as a soft hint.
   */
  resolveLaneForSpawn(spawnCell: GridCoord, team: BattleTeam): number | null {
    if (!this.map.lanes || this.map.lanes.length === 0) return 0;

    const isP1 = team === BattleTeam.Player1;
    const width = this.map.width;
    const height = this.map.height;

    const idx = (cell: GridCoord) =>
      cell.x >= 0 && cell.y >= 0 && cell.x < width && cell.y < height
        ? cell.y * width + cell.x
        : -1;

    let best: { laneId: number; dist: number } | null = null;

    for (const lane of this.map.lanes) {
      const field = isP1 ? lane.team1DistToCorridor : lane.team2DistToCorridor;
      if (field) {
        const i = idx(spawnCell);
        const dist = i >= 0 ? field[i] : Number.POSITIVE_INFINITY;
        if (Number.isFinite(dist)) {
          if (!best || dist < best.dist) {
            best = { laneId: lane.laneId, dist };
          }
          continue;
        }
      }

      const cells = isP1 ? lane.team1Path : lane.team2Path;
      if (!cells || cells.length === 0) continue;
      const dist = this.closestSquaredDistance(spawnCell, cells);
      if (!best || dist < best.dist) {
        best = { laneId: lane.laneId, dist };
      }
    }

    if (best)
      return best.laneId;

    const fallback = this.resolveFallbackLaneWithoutGuidance(spawnCell, team);
    return fallback;
  }

  private resolveFallbackLaneWithoutGuidance(spawnCell: GridCoord, team: BattleTeam): number | null {
    if (!this.map.lanes || this.map.lanes.length === 0)
      return null;

    // Side of the cell across the king-to-king axis (Navigation/LaneFallback).
    const ordered = this.map.lanes
      .map((l) => l.laneId)
      .sort((a, b) => a - b);
    return resolveSideLane(spawnCell, team, this.towers.values(), ordered, this.map.width);
  }

  /**
   * @summary Builds initial path and objective data for a spawned unit.
   */
  buildSpawnPath(
    team: BattleTeam,
    laneId: number,
    spawnCell: GridCoord,
  ): { objective: ObjectiveResolveResult; path: GridCoord[]; goal: GridCoord } | null {
    const startCell = this.findNearestWalkable(spawnCell) ?? spawnCell;
    const candidates = this.resolveObjectiveCandidates(team, laneId, startCell);
    if (candidates.length === 0) return null;

    for (const objective of candidates) {
      const result = this.buildPathToTowerWithLaneBias({
        start: startCell,
        tower: objective.tower,
        laneId,
        team,
      });

      if (result) {
        return { objective, path: result.path, goal: result.goal };
      }
    }

    return null;
  }

  /**
   * @summary Reusable per-tick buffer holding the materialized unit list.
   *
   * The movement update needs to iterate the units several times in the same
   * tick (occupancy rebuild + movement loop + avoid lists during repath).
   * Allocating a fresh array every tick adds up under multi-room load, so we
   * keep one buffer per simulator and refill it in place. The buffer is
   * per-instance (one per battle room), so concurrent rooms never share
   * state.
   */
  private readonly tickUnitsBuffer: UnitRuntime[] = [];

  /**
   * @summary Updates movement for all mobile units.
   */
  update(units: Iterable<UnitRuntime>, deltaSeconds: number, currentTick: number): void {
    this.anyUnitMovedCell = false;
    // Materialize the iterator into the reusable buffer so we can iterate
    // multiple times (rebuildOccupancy + movement loop + avoidCells in
    // ensureObjectiveAndPath) without re-allocating per tick.
    const unitArray = this.tickUnitsBuffer;
    unitArray.length = 0;
    for (const u of units) unitArray.push(u);
    this.rebuildOccupancy(unitArray);

    for (const unit of unitArray) {
      if (unit.state === UnitState.Dead) continue;
      if (!this.canUnitMove(unit)) continue;
      // Skip movement for stunned units
      if ((unit.stunRemaining ?? 0) > 0) continue;
      // A lingering zone drags this unit: its own walk is held (Spells/SpellPull).
      if (SpellPull.isHeld(unit)) continue;
      if (unit.state !== UnitState.Walking) continue;
      // An ability owns this unit's position (dash flight, spirit leap).
      if (unit.abilityMotionLock === true) continue;

      const pathResult = this.ensureObjectiveAndPath(unit, unitArray, currentTick);
      if (!pathResult) {
        this.enterIdleDueToPath(unit, "no_path", currentTick);
        continue;
      }

      // Charge ramp + rage status + zone slow (Abilities/ChargeSystem, Abilities/RageSystem, Spells/SpellSlowStatus).
      const distance =
        unit.stats.moveSpeedCellsPerSecond *
        deltaSeconds *
        this.charge.getSpeedMultiplier(unit) *
        RageSystem.moveSpeedMultiplierOf(unit) *
        SpellSlowStatus.moveSpeedMultiplierOf(unit);
      if (distance <= 0) continue;

      const carryBefore = Math.max(0, unit.moveCarryCells ?? 0);
      const totalBudget = Math.min(this.moveCarryCap, carryBefore + distance);
      const spendBudget = Math.min(this.maxSpendPerTick, totalBudget);
      const remainingCarry = totalBudget - spendBudget;

      const remainingFromAdvance = this.advanceAlongPath(
        unit,
        spendBudget,
        currentTick,
      );
      unit.moveCarryCells = Math.min(
        this.moveCarryCap,
        remainingCarry + remainingFromAdvance,
      );
      this.charge.accumulate(unit, spendBudget - remainingFromAdvance);

      if (this.movementTickDebugEnabled) {
        this.debugMovementTick(unit, currentTick, deltaSeconds, carryBefore);
      }

      this.detectStuck(unit, currentTick);
    }
  }

  /**
   * @summary Invalidates objectives and cached paths for units targeting a destroyed tower.
   */
  onTowerDestroyed(tower: TowerRuntime, units: Iterable<UnitRuntime>): void {
    for (const unit of units) {
      if (unit.targetTowerId === tower.id) {
        unit.targetTowerId = null;
        unit.targetUnitId = null;
        if (this.canUnitMove(unit)) unit.state = UnitState.Walking;
      }

      if (unit.objectiveTowerId === tower.id) {
        unit.objectiveTowerId = null;
        unit.objectiveType = undefined;
        unit.lastRepathTick = undefined;
        unit.noProgressTicks = 0;
        unit.path = [];
        unit.pathSegmentIndex = 0;
        unit.pathSegmentProgress = 0;
        unit.pathSegmentLengths = [];
        unit.moveCarryCells = 0;
        unit.segmentStartTick = undefined;
        unit.segmentEndTick = undefined;
        unit.segmentStartCell = undefined;
        unit.segmentEndCell = undefined;
        if (this.canUnitMove(unit)) {
          unit.state = UnitState.Walking;
        }
      }
    }
  }

  private ensureObjectiveAndPath(
    unit: UnitRuntime,
    units: Iterable<UnitRuntime>,
    currentTick: number,
  ): PathBuildResult | null {
    const currentCell = unit.cell;

    // The unit just finished a fight (its engage/attack target died) and
    // the targeting controller asked us to pick a fresh lane. Re-run the
    // spawn-time lane resolver from the unit's CURRENT position - that
    // gives us a new objective + new committed lane to stick to. This is
    // the only path where a unit changes lanes mid-match (Clash Royale
    // parity: never sidestep into another lane just to dodge congestion).
    if (unit.needsLaneReselection === true) {
      unit.needsLaneReselection = false;
      const isFlying = unit.stats.movement === "Flying";
      const newLaneId = this.resolveLaneForSpawn(currentCell, unit.team);
      if (newLaneId !== null && newLaneId !== unit.laneId) {
        unit.laneId = newLaneId;
      }
      // Clear sticky objective so the path-finding below re-picks the
      // best tower for the (possibly new) lane.
      unit.objectiveTowerId = null;
      unit.objectiveType = undefined;
      unit.committedStructureTargetKey = null;
      void isFlying; // (kept for future flying-specific repath rules)
    }

    const objectiveCandidates = this.resolveObjectiveCandidates(
      unit.team,
      unit.laneId,
      currentCell,
    );

    if (objectiveCandidates.length === 0) {
      unit.objectiveTowerId = null;
      unit.objectiveType = undefined;
      unit.path = [];
      unit.pathSegmentIndex = 0;
      unit.pathSegmentProgress = 0;
      unit.pathSegmentLengths = [];
      unit.moveCarryCells = 0;
      unit.segmentStartTick = currentTick;
      unit.segmentEndTick = currentTick;
      unit.segmentStartCell = { ...unit.cell };
      unit.segmentEndCell = { ...unit.cell };
      return null;
    }

    // Sticky objective: once a unit picks a tower, it stays committed to it
    // until that tower is destroyed. This prevents units from switching routes
    // mid-path just because they walked closer to a different tower.
    const currentObjTower = unit.objectiveTowerId
      ? this.towers.get(unit.objectiveTowerId) ?? null
      : null;
    const currentObjectiveAlive =
      !!currentObjTower && currentObjTower.alive && currentObjTower.hp > 0;

    const hasCurrentObjective =
      currentObjectiveAlive &&
      objectiveCandidates.some((c) => c.tower.id === unit.objectiveTowerId);

    const referenceObjective = hasCurrentObjective
      ? objectiveCandidates.find((c) => c.tower.id === unit.objectiveTowerId)!
      : objectiveCandidates[0];

    const goalCells = this.getTowerApproachCells(referenceObjective.tower);
    const goalCell = this.pickClosestCell(goalCells, currentCell) ?? currentCell;
    const objectiveChanged = !hasCurrentObjective;

    const atEnd = !unit.path || unit.pathSegmentIndex >= unit.path.length - 1;
    const atEndAndNotAtGoal =
      atEnd && !this.isAtAnyCell(currentCell, goalCells);

    const pathInvalid =
      !unit.path ||
      unit.path.length < 2 ||
      unit.pathSegmentIndex < 0 ||
      unit.pathSegmentIndex >= unit.path.length ||
      !this.navMesh.isWalkableCell(currentCell);

    const blockedByOccupancy = unit.blockedByOccupancy === true;

    const minIntervalTicks = blockedByOccupancy
      ? 2 // Allow faster repath when blocked by occupancy
      : Math.max(4, Math.floor(this.tickRate * 0.5));
    const canRepath =
      unit.lastRepathTick === undefined ||
      currentTick - unit.lastRepathTick >= minIntervalTicks;
    const shouldRepath =
      objectiveChanged || atEndAndNotAtGoal || pathInvalid || unit.forceRepath === true || blockedByOccupancy;

    if (this.movementTickDebugEnabled) {
      if (objectiveChanged) {
        this.debugMovementEvent(unit, currentTick, "objective_changed", {
          objectiveTowerId: unit.objectiveTowerId,
          objectiveType: unit.objectiveType,
        });
      }
      if (pathInvalid) {
        this.debugMovementEvent(unit, currentTick, "path_invalid");
      }
      if (atEndAndNotAtGoal) {
        this.debugMovementEvent(unit, currentTick, "at_end_not_at_goal");
      }
      if (unit.forceRepath === true) {
        this.debugMovementEvent(unit, currentTick, "force_repath");
      }
    }

    if (!shouldRepath || !canRepath) {
      return { path: unit.path, goal: goalCell };
    }

    const engageTarget = this.resolveEngagementTarget(unit, units);
    const targetGoal = engageTarget?.cell ?? goalCell;

    const startCell = this.navMesh.isWalkableCell(currentCell)
      ? currentCell
      : this.findNearestWalkable(currentCell) ?? currentCell;
    const unitIsFlying = unit.stats.movement === "Flying";
    const sharedStartCell = this.isCellOccupiedByOther(startCell, unit.id, unitIsFlying);
    const escapeCell = sharedStartCell
      ? this.findAdjacentFreeCellToward(startCell, targetGoal, unit.id, unitIsFlying)
      : null;
    const buildStartCell = escapeCell ?? startCell;
    if (!this.sameCell(startCell, currentCell) && this.pathingDebugEnabled) {
      this.debugPathing("repath_start_snap", unit, {
        from: currentCell,
        to: startCell,
      });
    }

    // Build avoidCells. Cells occupied by units in the same movement layer
    // are treated as IMPASSABLE (Infinity penalty) so A* keeps re-routing
    // through whatever is open. If no detour exists the path-finding fails
    // and the unit simply waits this tick - that is intentional: we never
    // pile two units onto the same cell visually.
    const avoidCells: { x: number; y: number; penalty: number }[] = [];
    if (unit.prevCell) {
      avoidCells.push({ x: unit.prevCell.x, y: unit.prevCell.y, penalty: 1.5 });
    }
    for (const other of units) {
      if (other.id === unit.id || other.state === UnitState.Dead) continue;
      if (other.hp <= 0) continue;
      if (other.cell.x === startCell.x && other.cell.y === startCell.y) continue;
      // Only avoid units in the same movement layer (ground vs air).
      const otherIsFlying = other.stats.movement === "Flying";
      if (unitIsFlying !== otherIsFlying) continue;
      if (other.footprintCells && other.footprintCells.length > 1) {
        // Multi-cell building: every footprint cell blocks the path.
        for (const cell of other.footprintCells) {
          if (cell.x === startCell.x && cell.y === startCell.y) continue;
          avoidCells.push({ x: cell.x, y: cell.y, penalty: Number.POSITIVE_INFINITY });
        }
        continue;
      }
      avoidCells.push({
        x: other.cell.x,
        y: other.cell.y,
        penalty: Number.POSITIVE_INFINITY,
      });
    }

    // Clear blocked flag after handling
    if (blockedByOccupancy) {
      unit.blockedByOccupancy = false;
    }

    let chosenObjective: ObjectiveResolveResult = referenceObjective;
    let pathResult: PathBuildResult | null = null;

    if (engageTarget) {
      // The melee approach cell may be held by an ally (queue behind it,
      // Navigation/MeleeApproach): keep the GOAL reachable so the unit walks up
      // and waits in line instead of losing the engagement. Every other
      // occupied cell stays blocked (no stacking on the way).
      const engageAvoid = avoidCells.filter(
        (c) => c.x !== targetGoal.x || c.y !== targetGoal.y,
      );
      pathResult = this.buildPathWithLaneBias({
        start: buildStartCell,
        goal: targetGoal,
        laneId: unit.laneId,
        team: unit.team,
        laneBiasEnabled: false,
        avoidCells: engageAvoid.length > 0 ? engageAvoid : undefined,
      });

      // If the engagement path failed, fall back to the tower objective path
      // instead of returning null (which would idle the unit and lose the engage).
      if (!pathResult || pathResult.path.length < 2) {
        pathResult = null;
        // Clear the engagement target so the unit doesn't keep trying
        unit.engageTargetUnitId = null;
        unit.engageTargetTowerId = null;
        // Fall through to tower objective path building below
      }
    }

    if (!pathResult) {
      // When the unit has a sticky objective, try that tower FIRST.
      // Only fall back to other candidates if the primary path completely fails
      // (e.g. all approach cells are unreachable).
      const orderedCandidates = hasCurrentObjective
        ? [referenceObjective]  // Committed tower only; don't offer alternatives
        : this.orderObjectiveCandidates(
            objectiveCandidates,
            unit.objectiveTowerId ?? null,
          );

      for (const candidate of orderedCandidates) {
          const attempt = this.buildPathToTowerWithLaneBias({
          start: buildStartCell,
          tower: candidate.tower,
          laneId: unit.laneId,
          team: unit.team,
          laneBiasEnabled: true,
          avoidCells: avoidCells.length > 0 ? avoidCells : undefined,
          // Lock the unit inside its committed lane corridor so a transient
          // obstacle doesn't make it drift to another lane while still
          // aiming at the original tower (Clash Royale parity: pick a side
          // and stick to it; switch only after the current target dies or
          // the lane corridor is structurally unreachable). The KING is exempt:
          // it is the central objective between the lanes, outside the painted
          // corridors, and hard-restricting to them would strand the unit
          // (Navigation/LaneObjectiveRules: the king follows a fallen lane
          // princess). The soft lane bias still keeps the unit on its side.
          restrictToLaneAllowed: hasCurrentObjective && candidate.kind !== "king",
        });

        if (attempt && attempt.path.length >= 2) {
          pathResult = attempt;
          chosenObjective = candidate;
          break;
        }
      }

      // If the lane corridor is structurally unreachable AND the unit has
      // a sticky objective, we try ONE last thing: a no-avoidCells retry
      // inside the same lane to distinguish "temporarily congested" from
      // "truly walled off". A successful retry just means "wait - units
      // ahead of us will clear the path or we'll share their cells once
      // occupancyBlockedTicks crosses the share threshold". We never
      // sidestep to another lane just because of congestion: that mid-
      // match lane swap is reserved for `needsLaneReselection` (set by
      // the targeting controller when an engage target dies).
      if (!pathResult && hasCurrentObjective) {
        const retryNoAvoid = this.buildPathToTowerWithLaneBias({
          start: buildStartCell,
          tower: referenceObjective.tower,
          laneId: unit.laneId,
          team: unit.team,
          laneBiasEnabled: true,
          // The king is exempt from the corridor restriction (see above).
          restrictToLaneAllowed: referenceObjective.kind !== "king",
          // No avoidCells - purely structural reachability check.
        });
        if (retryNoAvoid && retryNoAvoid.path.length >= 2) {
          pathResult = retryNoAvoid;
          chosenObjective = referenceObjective;
        }
      }
    }

    if (!pathResult || pathResult.path.length < 2) {
      // No path inside the committed lane right now. Keep the existing
      // path (if any) so the unit just waits at its current segment;
      // the next repath cooldown will retry. This is intentional - a
      // Clash Royale unit waits on a congested lane, it does not pick
      // another route.
      if (unit && unit.path && unit.path.length >= 2) {
        return { path: unit.path, goal: goalCell };
      }
      return null;
    }

    if (escapeCell && !this.sameCell(escapeCell, startCell)) {
      pathResult = {
        ...pathResult,
        path: this.prependPathStart(startCell, pathResult.path),
      };
    }

    unit.path = pathResult.path;
    unit.pathSegmentLengths = this.buildSegmentLengths(unit.path);
    unit.pathSegmentIndex = 0;
    unit.moveCarryCells = 0;

    // Instead of snapping unit.position to cell center (which causes a visual
    // backward jump), keep the current fractional position and calculate how
    // far along the first path segment the unit already is.
    const seg0Start = pathResult.path[0];
    const seg0End = pathResult.path.length > 1 ? pathResult.path[1] : seg0Start;
    const seg0Dx = seg0End.x - seg0Start.x;
    const seg0Dy = seg0End.y - seg0Start.y;
    const seg0Len = unit.pathSegmentLengths[0] ?? Math.hypot(seg0Dx, seg0Dy);

    if (seg0Len > 1e-4) {
      // Project current position onto the first segment direction
      const relX = unit.position.x - seg0Start.x;
      const relY = unit.position.y - seg0Start.y;
      const dot = (relX * seg0Dx + relY * seg0Dy) / seg0Len;
      unit.pathSegmentProgress = Math.max(0, Math.min(seg0Len, dot));
    } else {
      unit.pathSegmentProgress = 0;
    }
    // unit.position stays fractional - no snap

    this.updateSegmentTiming(unit, currentTick);
    unit.objectiveTowerId = chosenObjective.tower.id;
    unit.objectiveType = chosenObjective.kind;
    unit.lastRepathTick = currentTick;
    unit.forceRepath = false;

    if (this.movementTickDebugEnabled) {
      this.debugMovementEvent(unit, currentTick, "repath", {
        pathLen: unit.path.length,
      });
    }

    if (this.pathingDebugEnabled) {
      this.debugPathing("repath", unit, {
        objectiveChanged,
        pathInvalid,
        atEndAndNotAtGoal,
        goal: targetGoal,
      });
    }

    return pathResult;
  }

  private resolveEngagementTarget(
    unit: UnitRuntime,
    units: Iterable<UnitRuntime>,
  ): { cell: GridCoord } | null {
    if (unit.engageTargetUnitId !== null && unit.engageTargetUnitId !== undefined) {
      for (const candidate of units) {
        if (candidate.id === unit.engageTargetUnitId && candidate.hp > 0) {
          // Find the best adjacent attack cell around the target
          // (so multiple units surround the target instead of all trying the same cell)
          // A multi-cell building is approached next to its nearest footprint cell.
          const adjacentCell = this.findBestAdjacentAttackCell(
            aimCellOf(candidate, unit.position ?? unit.cell),
            unit,
          );
          return { cell: adjacentCell ?? candidate.cell };
        }
      }
    }

    if (unit.engageTargetTowerId) {
      const tower = this.towers.get(unit.engageTargetTowerId);
      if (tower && tower.alive && tower.hp > 0) {
        return {
          cell:
            this.getTowerApproachCell(tower, unit.cell) ??
            tower.config.cell,
        };
      }
    }

    return null;
  }

  /**
   * @summary Cell a melee attacker walks to in order to hit a target standing
   * on `targetCell`. Delegates to {@link pickMeleeApproachCell}: the neighbor
   * nearest the attacker, a free one only when it is not a detour past it, so
   * surplus attackers queue behind their allies instead of walking around the
   * target to a far free slot.
   */
  private findBestAdjacentAttackCell(
    targetCell: GridCoord,
    attacker: UnitRuntime,
  ): GridCoord | null {
    const isFlying = attacker.stats.movement === "Flying";
    return pickMeleeApproachCell(targetCell, attacker.cell, {
      isWalkable: (cell) => this.navMesh.isWalkableCell(cell),
      isOccupied: (cell) => this.isCellOccupiedByOther(cell, attacker.id, isFlying),
      detourToleranceCells: this.tuning.meleeApproachDetourToleranceCells,
    });
  }

  private resolvePrimaryObjective(
    attackerTeam: BattleTeam,
    laneId: number,
    fromCell: GridCoord,
  ): ObjectiveResolveResult | null {
    const candidates = this.resolveObjectiveCandidates(attackerTeam, laneId, fromCell);
    return candidates.length > 0 ? candidates[0] : null;
  }

  private resolveObjectiveCandidates(
    attackerTeam: BattleTeam,
    laneId: number,
    fromCell: GridCoord,
  ): ObjectiveResolveResult[] {
    const defender = this.getEnemyTeam(attackerTeam);
    const laneMeta = this.map.lanes.find((lane) => lane.laneId === laneId);
    const preferredPrincessId =
      attackerTeam === BattleTeam.Player1
        ? laneMeta?.team2PrincessTowerId
        : laneMeta?.team1PrincessTowerId;

    const candidates: ObjectiveResolveResult[] = [];
    const seen = new Set<string>();

    const pushTower = (tower: TowerRuntime | null | undefined, kind: ObjectiveKind): void => {
      if (!tower || !tower.alive || tower.hp <= 0) return;
      if (seen.has(tower.id)) return;
      seen.add(tower.id);
      candidates.push({ tower, kind });
    };

    const princesses = this.getPrincessesForTeam(defender);
    const princessCandidates = [princesses.left, princesses.right].filter(
      (t): t is TowerRuntime => !!t && t.alive && t.hp > 0,
    );
    const king = this.getKingForTeam(defender);

    const preferredPrincess =
      preferredPrincessId ? this.towers.get(preferredPrincessId) ?? null : null;
    const preferredPrincessAlive =
      !!preferredPrincess && preferredPrincess.alive && preferredPrincess.hp > 0;

    const byDistance = (a: TowerRuntime, b: TowerRuntime): number =>
      this.distanceSquaredToTowerApproach(fromCell, a) -
      this.distanceSquaredToTowerApproach(fromCell, b);

    // Order rules (lane princess / no backtracking / king after the lane
    // princess fell / nearest structure): Navigation/LaneObjectiveRules.ts.
    const aliveKing = king && king.alive && king.hp > 0 ? king : null;
    const ordered = orderLaneObjectives<TowerRuntime>({
      king: aliveKing,
      lanePrincess: preferredPrincess,
      lanePrincessAlive: preferredPrincessAlive,
      alivePrincesses: princessCandidates.slice().sort(byDistance),
      distanceSq: (tower) => this.distanceSquaredToTowerApproach(fromCell, tower),
    });
    for (const tower of ordered) {
      pushTower(
        tower,
        tower === aliveKing ? "king" : this.resolvePrincessKind(defender, tower),
      );
    }

    return candidates;
  }

  private orderObjectiveCandidates(
    candidates: ObjectiveResolveResult[],
    objectiveTowerId: string | null,
  ): ObjectiveResolveResult[] {
    if (!objectiveTowerId || candidates.length <= 1)
      return candidates;

    const out = candidates.slice();
    const idx = out.findIndex((c) => c.tower.id === objectiveTowerId);
    if (idx <= 0)
      return out;

    const [current] = out.splice(idx, 1);
    out.unshift(current);
    return out;
  }

  private buildPathToTowerWithLaneBias(params: {
    start: GridCoord;
    tower: TowerRuntime;
    laneId: number;
    team: BattleTeam;
    laneBiasEnabled?: boolean;
    avoidCells?: { x: number; y: number; penalty: number }[];
    /**
     * When true, the A* search is hard-restricted to cells inside the
     * lane's `teamXAllowed` mask. Use for committed objectives so the
     * unit cannot drift to a different lane while a transient obstacle
     * blocks its corridor - it must wait the blockage out instead.
     */
    restrictToLaneAllowed?: boolean;
  }): PathBuildResult | null {
    const goals = this.getTowerApproachCells(params.tower);
    if (goals.length === 0) return null;

    let best: { result: PathBuildResult; cost: number } | null = null;

    for (const goal of goals) {
      const attempt = this.buildPathWithLaneBias({
        start: params.start,
        goal,
        laneId: params.laneId,
        team: params.team,
        laneBiasEnabled: params.laneBiasEnabled,
        avoidCells: params.avoidCells,
        restrictToLaneAllowed: params.restrictToLaneAllowed,
      });

      if (!attempt) continue;

      const cost = this.computePathCost(attempt.path);
      if (!best || cost < best.cost) {
        best = { result: attempt, cost };
      }
    }

    return best?.result ?? null;
  }

  private buildPathWithLaneBias(params: {
    start: GridCoord;
    goal: GridCoord;
    laneId: number;
    team: BattleTeam;
    laneBiasEnabled?: boolean;
    avoidCells?: { x: number; y: number; penalty: number }[];
    /**
     * When true and the lane exposes a `teamXAllowed` corridor mask, A* is
     * hard-restricted to cells inside that mask. Cells outside the corridor
     * are treated as non-walkable for this search only - the unit will
     * either find a path inside its committed lane or wait for the blockage
     * to clear instead of drifting to another lane.
     */
    restrictToLaneAllowed?: boolean;
  }): PathBuildResult | null {
    const startCell = this.navMesh.isWalkableCell(params.start)
      ? params.start
      : this.findNearestWalkable(params.start) ?? params.start;
    const goalCell = this.navMesh.isWalkableCell(params.goal)
      ? params.goal
      : this.findNearestWalkable(params.goal) ?? params.goal;

    const lane = this.map.lanes.find((l) => l.laneId === params.laneId);
    const laneField =
      params.team === BattleTeam.Player1
        ? lane?.team1DistToCorridor
        : lane?.team2DistToCorridor;

    const laneWeight = params.laneBiasEnabled === false ? 0 : this.tuning.laneBiasWeight;
    const lanePenaltyCap = this.tuning.lanePenaltyCapCells;

    const extraCost = laneField
      ? (x: number, y: number) => {
          const idx = y * this.map.width + x;
          const dist = laneField[idx];
          if (!Number.isFinite(dist)) return lanePenaltyCap;
          return Math.min(dist, lanePenaltyCap) * laneWeight;
        }
      : undefined;

    const allowedMask =
      params.restrictToLaneAllowed === true
        ? params.team === BattleTeam.Player1
          ? lane?.team1Allowed ?? null
          : lane?.team2Allowed ?? null
        : null;

    const path = this.navMesh.findPathAStarWithBias(startCell, goalCell, {
      extraCost,
      avoidCells: params.avoidCells,
      allowedMask: allowedMask ?? null,
    });

    return path.length >= 2 ? { path, goal: goalCell } : null;
  }

  private computePathCost(path: GridCoord[]): number {
    if (!path || path.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      total += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return total;
  }

  private advanceAlongPath(
    unit: UnitRuntime,
    distanceBudget: number,
    currentTick: number,
  ): number {
    if (!unit.path || unit.path.length < 2 || distanceBudget <= 0) {
      return 0;
    }

    const initialSegIndex = unit.pathSegmentIndex;
    while (
      unit.pathSegmentIndex < unit.path.length - 1 &&
      this.sameCell(
        unit.path[unit.pathSegmentIndex],
        unit.path[unit.pathSegmentIndex + 1],
      )
    ) {
      unit.pathSegmentIndex++;
    }

    if (unit.pathSegmentIndex >= unit.path.length - 1) {
      return 0;
    }

    if (unit.pathSegmentIndex !== initialSegIndex) {
      this.updateSegmentTiming(unit, currentTick);
    }

    if (unit.segmentStartTick === undefined || unit.segmentEndTick === undefined) {
      this.updateSegmentTiming(unit, currentTick);
    }

    const prevCell = { ...unit.cell };
    unit.prevCell = prevCell;

    let remaining = Math.max(0, distanceBudget);
    let completedTransitions = 0;
    const maxTransitionsPerTick = this.tuning.maxCellTransitionsPerTick;

    // Cell sharing is NOT allowed. If the next cell on the path is occupied
    // by another unit (same movement layer) we stop the advance, mark the
    // unit blockedByOccupancy and request a repath so the next tick of
    // `ensureObjectiveAndPath` looks for a sideways detour. If no detour
    // exists, the path-finder returns null and the unit simply waits. This
    // matches the behaviour requested by design: prefer waiting over
    // visually stacking units onto the same cell.
    const blockedTicks = unit.occupancyBlockedTicks ?? 0;
    const isFlying = unit.stats.movement === "Flying";
    const nextBlockedTicks = blockedTicks + 1;
    const transitionStopEpsilon = 0.001;

    /** Helper: marks the unit as blocked + requests a repath next tick. */
    const markBlocked = (): void => {
      unit.blockedByOccupancy = true;
      unit.occupancyBlockedTicks = nextBlockedTicks;
      // Asking for a fresh path lets us discover any sideways cell that
      // opened up since the last repath. If none exists the repath
      // returns null (no allowed move) and the unit stays put.
      unit.forceRepath = true;
    };

    while (remaining > 0 && unit.pathSegmentIndex < unit.path.length - 1) {
      const start = unit.path[unit.pathSegmentIndex];
      const end = unit.path[unit.pathSegmentIndex + 1];

      const segLength =
        unit.pathSegmentLengths[unit.pathSegmentIndex] ??
        Math.hypot(end.x - start.x, end.y - start.y);

      if (segLength <= 0) {
        // Zero-length segment: still check occupancy of next cell.
        if (this.isCellOccupiedByOther(end, unit.id, isFlying)) {
          markBlocked();
          break;
        }
        unit.pathSegmentIndex++;
        unit.pathSegmentProgress = 0;
        continue;
      }

      if (
        unit.pathSegmentProgress <= transitionStopEpsilon &&
        this.isCellOccupiedByOther(end, unit.id, isFlying)
      ) {
        markBlocked();
        remaining = 0;
        break;
      }

      const segRemaining = Math.max(0, segLength - unit.pathSegmentProgress);
      const step = Math.min(segRemaining, remaining);

      const t = segLength > 0 ? (unit.pathSegmentProgress + step) / segLength : 1;

      unit.position = {
        x: start.x + (end.x - start.x) * t,
        y: start.y + (end.y - start.y) * t,
      };

      unit.pathSegmentProgress += step;
      remaining -= step;

      if (unit.pathSegmentProgress + 1e-5 >= segLength) {
        // About to commit the transition onto `end`. If `end` is now
        // occupied (another unit slipped in while we were advancing) we
        // stop just before the cell boundary and request a repath.
        if (this.isCellOccupiedByOther(end, unit.id, isFlying)) {
          const blockedProgress = Math.max(0, segLength - transitionStopEpsilon);
          unit.pathSegmentProgress = blockedProgress;
          const blockedT = segLength > 0 ? blockedProgress / segLength : 0;
          unit.position = {
            x: start.x + (end.x - start.x) * blockedT,
            y: start.y + (end.y - start.y) * blockedT,
          };
          markBlocked();
          remaining = 0;
          break;
        }

        unit.pathSegmentIndex++;
        unit.pathSegmentProgress = 0;
        unit.position = { x: end.x, y: end.y };
        completedTransitions++;
        // Claim the new cell in the occupancy map immediately so the
        // very next unit that resolves a path this tick treats it as
        // taken. This is the "notification" between units mentioned in
        // the design: whoever lands on a cell first holds it.
        this.claimCell(unit, end);
        this.updateSegmentTiming(unit, currentTick);

        // Successfully moved - reset blocked counter.
        unit.occupancyBlockedTicks = 0;

        if (completedTransitions >= maxTransitionsPerTick) {
          break;
        }
      }
    }

    this.updateCellFromSegment(unit);

    if (!this.sameCell(prevCell, unit.cell)) {
      this.anyUnitMovedCell = true;
      // Successfully moved to a new cell - reset blocked counter
      unit.occupancyBlockedTicks = 0;
      if (this.movementTickDebugEnabled) {
        this.debugMovementEvent(unit, currentTick, "cell_changed", {
          from: prevCell,
          to: unit.cell,
        });
      }
    }

    if (completedTransitions > 0 && this.movementTickDebugEnabled) {
      this.debugMovementEvent(unit, currentTick, "segment_transition", {
        completedTransitions,
      });
    }

    if (this.movementDebugFlag) {
      this.debugMovement(unit, "advance", { prevCell, nextCell: unit.cell });
    }

    return remaining;
  }

  private detectStuck(unit: UnitRuntime, currentTick: number): void {
    const path = unit.path ?? [];
    const segIndex = Math.min(unit.pathSegmentIndex, Math.max(0, path.length - 2));
    const segLength =
      path.length > 1
        ? unit.pathSegmentLengths[segIndex] ??
          Math.hypot(
            path[segIndex + 1].x - path[segIndex].x,
            path[segIndex + 1].y - path[segIndex].y,
          )
        : 0;

    const normalizedProgress =
      segLength > 0 ? unit.pathSegmentProgress / segLength : 0;
    const sample = segIndex + normalizedProgress;

    const lastSample = unit.lastPathProgressSample ?? sample;
    const moved = Math.abs(sample - lastSample) > 1e-4;

    unit.noProgressTicks = moved ? 0 : (unit.noProgressTicks ?? 0) + 1;
    unit.lastPathProgressSample = sample;

    if (
      unit.noProgressTicks &&
      unit.noProgressTicks >= Math.max(3, Math.floor(this.tickRate * 0.5))
    ) {
      unit.noProgressTicks = 0;
      unit.forceRepath = true;
      unit.lastRepathTick = currentTick - Math.floor(this.tickRate * 0.5);
      if (this.pathingDebugEnabled) {
        this.debugPathing("stuck", unit, { reason: "no_progress" });
      }
    }
  }

  private enterIdleDueToPath(unit: UnitRuntime, reason: string, currentTick: number): void {
    unit.state = UnitState.Idle;
    unit.nextPathRetryTick = currentTick + Math.max(2, Math.floor(this.tickRate * 0.5));
    unit.moveCarryCells = 0;
    unit.pathSegmentProgress = 0;
    unit.segmentStartTick = currentTick;
    unit.segmentEndTick = currentTick;
    unit.segmentStartCell = { ...unit.cell };
    unit.segmentEndCell = { ...unit.cell };
    if (this.movementDebugFlag) {
      this.debugMovement(unit, reason, { walkable: this.navMesh.isWalkableCell(unit.cell) });
    }
  }

  private findNearestWalkable(origin: GridCoord): GridCoord | null {
    if (this.navMesh.isWalkableCell(origin)) return { ...origin };

    const maxRadius = Math.min(this.tuning.walkableSearchRadiusCells, Math.max(this.map.width, this.map.height));
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const cell = { x: origin.x + dx, y: origin.y + dy };
          if (this.navMesh.isWalkableCell(cell)) {
            return cell;
          }
        }
      }
    }

    return null;
  }

  private getTowerApproachCells(tower: TowerRuntime): GridCoord[] {
    const raw: GridCoord[] = [];
    if (tower.config.approachCells && tower.config.approachCells.length > 0) {
      raw.push(...tower.config.approachCells);
    }
    if (tower.config.approachCell) {
      raw.push(tower.config.approachCell);
    }
    raw.push(tower.config.cell);

    const byKey = new Map<string, GridCoord>();
    for (const c of raw) {
      byKey.set(`${c.x}:${c.y}`, { x: c.x, y: c.y });
    }

    return Array.from(byKey.values()).sort((a, b) => {
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
  }

  private getTowerApproachCell(
    tower: TowerRuntime,
    fromCell?: GridCoord,
  ): GridCoord | null {
    const cells = this.getTowerApproachCells(tower);
    if (cells.length === 0) return null;
    if (!fromCell) return { ...cells[0] };
    return this.pickClosestCell(cells, fromCell);
  }

  private distanceSquaredToTowerApproach(
    from: GridCoord,
    tower: TowerRuntime,
  ): number {
    const closest = this.getTowerApproachCell(tower, from);
    if (!closest) return Number.POSITIVE_INFINITY;
    return this.distanceSquared(from, closest);
  }

  private getEnemyTeam(team: BattleTeam): BattleTeam {
    return team === BattleTeam.Player1 ? BattleTeam.Player2 : BattleTeam.Player1;
  }

  private resolvePrincessKind(team: BattleTeam, tower: TowerRuntime): ObjectiveKind {
    const princesses = this.getPrincessesForTeam(team);
    if (princesses.left?.id === tower.id) return "princess_left";
    if (princesses.right?.id === tower.id) return "princess_right";
    return "princess_left";
  }

  private getPrincessesForTeam(team: BattleTeam): { left?: TowerRuntime; right?: TowerRuntime } {
    const list: TowerRuntime[] = [];
    for (const t of this.towers.values()) {
      if (t.team === team && !t.config.isKing) {
        list.push(t);
      }
    }

    list.sort((a, b) => {
      const dx = a.config.cell.x - b.config.cell.x;
      if (dx !== 0) return dx;
      return a.config.cell.y - b.config.cell.y;
    });

    return {
      left: list[0],
      right: list.length > 1 ? list[list.length - 1] : undefined,
    };
  }

  private getKingForTeam(team: BattleTeam): TowerRuntime | null {
    for (const t of this.towers.values()) {
      if (t.team === team && t.config.isKing) return t;
    }
    return null;
  }

  private canUnitMove(unit: UnitRuntime): boolean {
    return this.canUnitMoveByStats(unit.stats);
  }

  private canUnitMoveByStats(stats: UnitRuntimeStats): boolean {
    if (stats.isBuilding) return false;
    if (stats.movement === "Static") return false;
    if (stats.archetype === "Building") return false;
    if (stats.moveSpeedCellsPerSecond <= 0) return false;
    return true;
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

  private sameCell(a: GridCoord, b: GridCoord): boolean {
    return a.x === b.x && a.y === b.y;
  }

  private isAtAnyCell(current: GridCoord, cells: GridCoord[]): boolean {
    if (!cells || cells.length === 0) return false;
    return cells.some((c) => this.sameCell(current, c));
  }

  private pickClosestCell(
    cells: GridCoord[],
    from: GridCoord,
  ): GridCoord | null {
    if (!cells || cells.length === 0) return null;
    let best = cells[0];
    let bestDist = this.distanceSquared(from, best);
    for (let i = 1; i < cells.length; i++) {
      const c = cells[i];
      const d = this.distanceSquared(from, c);
      if (d < bestDist) {
        best = c;
        bestDist = d;
        continue;
      }
      if (d === bestDist) {
        if (c.y < best.y || (c.y === best.y && c.x < best.x)) {
          best = c;
        }
      }
    }
    return { x: best.x, y: best.y };
  }

  private distanceSquared(a: GridCoord, b: GridCoord): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return dx * dx + dy * dy;
  }

  private closestSquaredDistance(from: GridCoord, cells: GridCoord[]): number {
    let best = Number.POSITIVE_INFINITY;
    for (const cell of cells) {
      const d = this.distanceSquared(from, cell);
      if (d < best) best = d;
    }
    return best;
  }

  private updateCellFromSegment(unit: UnitRuntime): void {
    const path = unit.path;
    if (!path || path.length === 0) return;

    if (unit.pathSegmentIndex >= path.length - 1) {
      unit.cell = { ...path[path.length - 1] };
      return;
    }

    const start = path[unit.pathSegmentIndex];
    unit.cell = { ...start };
  }

  private updateSegmentTiming(unit: UnitRuntime, currentTick: number): void {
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
    const end =
      segIndex + 1 < path.length ? path[segIndex + 1] : path[segIndex];
    const segLength =
      segIndex + 1 < path.length
        ? unit.pathSegmentLengths[segIndex] ??
          Math.hypot(end.x - start.x, end.y - start.y)
        : 0;
    const speed = unit.stats.moveSpeedCellsPerSecond;
    const durationSeconds = speed > 0 ? segLength / speed : 0;
    const durationTicks = Math.max(1, Math.ceil(durationSeconds * this.tickRate));

    // If the unit already has progress along this segment (e.g. repath kept
    // the fractional position), offset the start tick backward so the client's
    // segment-based interpolation places the unit at the correct position.
    const progress = unit.pathSegmentProgress ?? 0;
    if (progress > 0 && segLength > 1e-4) {
      const progressFraction = progress / segLength;
      const alreadyElapsedTicks = Math.floor(progressFraction * durationTicks);
      unit.segmentStartTick = currentTick - alreadyElapsedTicks;
    } else {
      unit.segmentStartTick = currentTick;
    }
    unit.segmentEndTick = unit.segmentStartTick + durationTicks;
    unit.segmentStartCell = { ...start };
    unit.segmentEndCell = { ...end };
  }

  private debugMovementTick(
    unit: UnitRuntime,
    currentTick: number,
    deltaSeconds: number,
    carryBefore: number,
  ): void {
    const path = unit.path ?? [];
    const segIndex = Math.min(unit.pathSegmentIndex, Math.max(0, path.length - 2));
    const segLength =
      path.length > 1
        ? unit.pathSegmentLengths[segIndex] ??
          Math.hypot(
            path[segIndex + 1].x - path[segIndex].x,
            path[segIndex + 1].y - path[segIndex].y,
          )
        : 0;
    const nextCell =
      path.length > 1 && unit.pathSegmentIndex < path.length - 1
        ? path[unit.pathSegmentIndex + 1]
        : unit.cell;

    console.log(
      `[MoveTick] tick=${currentTick} unit=${unit.id} dt=${deltaSeconds.toFixed(4)}` +
        ` speed=${unit.stats.moveSpeedCellsPerSecond.toFixed(3)}` +
        ` carryBefore=${carryBefore.toFixed(3)}` +
        ` carryAfter=${(unit.moveCarryCells ?? 0).toFixed(3)}` +
        ` segIndex=${unit.pathSegmentIndex}` +
        ` segProgress=${unit.pathSegmentProgress.toFixed(4)}` +
        ` segLen=${segLength.toFixed(4)}` +
        ` pos=(${unit.position.x.toFixed(3)},${unit.position.y.toFixed(3)})` +
        ` cell=(${unit.cell.x},${unit.cell.y})` +
        ` nextCell=(${nextCell.x},${nextCell.y})` +
        ` objectiveTowerId=${unit.objectiveTowerId ?? "none"}` +
        ` lastRepathTick=${unit.lastRepathTick ?? "none"}` +
        ` forceRepath=${unit.forceRepath === true}` +
        ` noProgressTicks=${unit.noProgressTicks ?? 0}`,
    );
  }

  private debugMovementEvent(
    unit: UnitRuntime,
    currentTick: number,
    event: string,
    extra: Record<string, unknown> = {},
  ): void {
    console.log(
      `[MoveEvent] tick=${currentTick} event=${event} unit=${unit.id} cell=(${unit.cell.x},${unit.cell.y}) ${JSON.stringify(extra)}`,
    );
  }

  private debugPathing(event: string, unit: UnitRuntime, extra: Record<string, unknown> = {}): void {
    if (!this.pathingDebugEnabled) return;
    const goal = extra["goal"] as GridCoord | undefined;
    console.log(
      `[PathDebug] event=${event} unit=${unit.id} team=${unit.team} lane=${unit.laneId}` +
        ` cell=(${unit.cell.x},${unit.cell.y})` +
        (goal ? ` goal=(${goal.x},${goal.y})` : "") +
        ` ${JSON.stringify(extra)}`,
    );
  }

  private debugMovement(unit: UnitRuntime, event: string, extra: Record<string, unknown> = {}): void {
    if (!this.movementDebugFlag) return;
    console.log(
      `[MoveDebug] event=${event} unit=${unit.id} team=${unit.team} lane=${unit.laneId}` +
        ` cell=(${unit.cell.x},${unit.cell.y})` +
        ` ${JSON.stringify(extra)}`,
    );
  }
}
