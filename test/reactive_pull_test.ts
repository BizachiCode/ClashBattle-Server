import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  BattleMapConfig,
  BattleTeam,
  CellKind,
  TowerConfig,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";

function createSimulation(): BattleSimulation {
  const width = 12;
  const height = 5;
  const categories = new Uint8Array(width * height).fill(
    GridCellCategory.Neutral,
  );

  const map: BattleMapConfig = {
    arenaId: "test_arena",
    width,
    height,
    cells: new Array(width * height).fill(CellKind.Path),
    categories: new Array(width * height).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: new Array(width * height).fill(true),
  };

  const towers: TowerConfig[] = [
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 2 }, false, 0),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 2 }, true, null),
    makeTower("p2_princess", BattleTeam.Player2, { x: 10, y: 2 }, false, 0),
    makeTower("p2_king", BattleTeam.Player2, { x: 11, y: 2 }, true, null),
  ];

  return new BattleSimulation(
    map,
    towers,
    new GridNavMesh(width, height, categories),
    180,
    20,
  );
}

function makeTower(
  id: string,
  team: BattleTeam,
  cell: { x: number; y: number },
  isKing: boolean,
  laneId: number | null,
): TowerConfig {
  return {
    id,
    team,
    maxHp: 3000,
    rangeCells: 7.5,
    damagePerShot: 100,
    attackCooldownSeconds: 1,
    cell,
    footprintCells: [cell],
    approachCell: { x: Math.max(0, cell.x - 1), y: cell.y },
    approachCells: [{ x: Math.max(0, cell.x - 1), y: cell.y }],
    isKing,
    laneId,
  };
}

function createStats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return {
    level: 1,
    maxHp: 1000,
    damagePerHit: 100,
    attackCooldownSeconds: 1,
    spawnCount: 1,
    moveSpeedCellsPerSecond: 2.5,
    attackRangeCells: 1.6,
    projectileSpeedCellsPerSecond: 0,
    splashRadiusCells: 0,
    aggroRangeCells: 4,
    isRanged: false,
    isBuilding: false,
    buildingLifetimeSeconds: null,
    deployDelaySeconds: 0,
    attackAnimationDurationSeconds: 0,
    attackHitFraction: 0.5,
    firstAttackHitFraction: -1,
    isSpawner: false,
    spawnedUnitId: null,
    spawnInterval: 0,
    archetype: "Troop",
    movement: "Ground",
    targeting: "GroundAndAir",
    preferredTarget: "Any",
    attackStyle: "MeleeInstant",
    damagePattern: "SingleTarget",
    ...overrides,
  };
}

function createUnit(
  overrides: Partial<UnitRuntime> &
    Pick<UnitRuntime, "id" | "team" | "unitId" | "stats" | "cell">,
): UnitRuntime {
  const { id, team, unitId, stats, cell, ...rest } = overrides;

  return {
    ...rest,
    id,
    team,
    unitId,
    stats,
    path: rest.path ?? [cell, cell],
    hp: rest.hp ?? stats.maxHp,
    laneId: rest.laneId ?? 0,
    cell,
    pathSegmentIndex: rest.pathSegmentIndex ?? 0,
    pathSegmentProgress: rest.pathSegmentProgress ?? 0,
    pathSegmentLengths: rest.pathSegmentLengths ?? [0],
    state: rest.state ?? UnitState.Idle,
    deployDelayRemaining: rest.deployDelayRemaining ?? 0,
    deployEndTick: rest.deployEndTick ?? 0,
    attackCooldownRemaining: rest.attackCooldownRemaining ?? 0,
    attackPhase: rest.attackPhase ?? 0,
    attackPhaseStartTick: rest.attackPhaseStartTick ?? 0,
    attackPhaseHitTick: rest.attackPhaseHitTick ?? 0,
    attackPhaseEndTick: rest.attackPhaseEndTick ?? 0,
    attackPhaseEndAtSeconds: rest.attackPhaseEndAtSeconds ?? 0,
    attackPhaseHitAtSeconds: rest.attackPhaseHitAtSeconds ?? 0,
    attackLockedTargetUnitId: rest.attackLockedTargetUnitId ?? null,
    attackLockedTargetTowerId: rest.attackLockedTargetTowerId ?? null,
    attackLockedTargetCell: rest.attackLockedTargetCell ?? null,
    attackLockedIsFirstHit: rest.attackLockedIsFirstHit ?? false,
    lastAttackTick: rest.lastAttackTick ?? null,
    attackCooldownEndTick: rest.attackCooldownEndTick ?? null,
    lifetimeRemaining: rest.lifetimeRemaining ?? null,
    position: rest.position ?? { x: cell.x, y: cell.y },
    targetUnitId: rest.targetUnitId ?? null,
    targetTowerId: rest.targetTowerId ?? null,
    lastTargetUnitId: rest.lastTargetUnitId ?? null,
    engageTargetUnitId: rest.engageTargetUnitId ?? null,
    engageTargetTowerId: rest.engageTargetTowerId ?? null,
    engageUntilTick: rest.engageUntilTick,
    lastAttackAtSeconds: rest.lastAttackAtSeconds ?? null,
    attackCooldownEndAtSeconds: rest.attackCooldownEndAtSeconds ?? null,
    postAttackRetargetLockUntilSeconds: rest.postAttackRetargetLockUntilSeconds ?? 0,
    objectiveTowerId: rest.objectiveTowerId ?? null,
    objectiveType: rest.objectiveType,
    committedStructureTargetKey: rest.committedStructureTargetKey ?? null,
  };
}

describe("BattleSimulation reactive pull", () => {
  it("pulls an uncommitted troop off the tower toward a troop behind it", () => {
    const sim = createSimulation();

    const attacker = createUnit({
      id: 1,
      team: BattleTeam.Player1,
      unitId: "knight",
      stats: createStats({
        preferredTarget: "Any",
        targeting: "GroundOnly",
      }),
      cell: { x: 9, y: 2 },
      state: UnitState.Attacking,
      targetTowerId: "p2_princess",
      objectiveTowerId: "p2_princess",
    });

    const defender = createUnit({
      id: 2,
      team: BattleTeam.Player2,
      unitId: "skeleton",
      stats: createStats({
        maxHp: 80,
        preferredTarget: "Any",
        targeting: "GroundOnly",
      }),
      cell: { x: 6, y: 2 },
    });

    sim.units.set(attacker.id, attacker);
    sim.units.set(defender.id, defender);

    (sim as any).updateTargeting();

    assert.strictEqual(attacker.state, UnitState.Walking);
    assert.strictEqual(attacker.targetTowerId, null);
    assert.strictEqual(attacker.engageTargetUnitId, defender.id);
  });

  it("pulls a building-targeting unit toward a defensive building before the first tower hit", () => {
    const sim = createSimulation();

    const attacker = createUnit({
      id: 10,
      team: BattleTeam.Player1,
      unitId: "hog_rider",
      stats: createStats({
        targeting: "BuildingsOnly",
        preferredTarget: "BuildingOnly",
      }),
      cell: { x: 9, y: 2 },
      state: UnitState.Attacking,
      targetTowerId: "p2_princess",
      objectiveTowerId: "p2_princess",
    });

    const defensiveBuilding = createUnit({
      id: 11,
      team: BattleTeam.Player2,
      unitId: "cannon",
      stats: createStats({
        maxHp: 800,
        isBuilding: true,
        moveSpeedCellsPerSecond: 0,
        targeting: "BuildingsOnly",
        preferredTarget: "Any",
        archetype: "Building",
        movement: "Static",
      }),
      cell: { x: 6, y: 2 },
      state: UnitState.Idle,
    });

    sim.units.set(attacker.id, attacker);
    sim.units.set(defensiveBuilding.id, defensiveBuilding);

    (sim as any).updateTargeting();

    assert.strictEqual(attacker.state, UnitState.Walking);
    assert.strictEqual(attacker.targetTowerId, null);
    assert.strictEqual(attacker.engageTargetUnitId, defensiveBuilding.id);
  });

  it("does not pull a unit away after it has already committed the first hit on that tower", () => {
    const sim = createSimulation();

    const attacker = createUnit({
      id: 20,
      team: BattleTeam.Player1,
      unitId: "knight",
      stats: createStats({
        preferredTarget: "Any",
        targeting: "GroundOnly",
      }),
      cell: { x: 9, y: 2 },
      state: UnitState.Attacking,
      targetTowerId: "p2_princess",
      objectiveTowerId: "p2_princess",
      committedStructureTargetKey: "tower:p2_princess",
    });

    const defender = createUnit({
      id: 21,
      team: BattleTeam.Player2,
      unitId: "skeleton",
      stats: createStats({
        maxHp: 80,
        preferredTarget: "Any",
        targeting: "GroundOnly",
      }),
      cell: { x: 6, y: 2 },
    });

    sim.units.set(attacker.id, attacker);
    sim.units.set(defender.id, defender);

    (sim as any).updateTargeting();

    assert.strictEqual(attacker.state, UnitState.Attacking);
    assert.strictEqual(attacker.targetTowerId, "p2_princess");
    assert.strictEqual(attacker.engageTargetUnitId, null);
  });
});
