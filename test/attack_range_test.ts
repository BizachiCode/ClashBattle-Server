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
  const width = 14;
  const height = 8;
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
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 3 }, false, 0),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 3 }, true, null),
    makeTower("p2_princess", BattleTeam.Player2, { x: 12, y: 3 }, false, 0),
    makeTower("p2_king", BattleTeam.Player2, { x: 13, y: 3 }, true, null),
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
    rangeCells: 0,
    damagePerShot: 0,
    attackCooldownSeconds: 1,
    cell,
    footprintCells: [cell],
    approachCell: { x: team === BattleTeam.Player1 ? cell.x + 1 : cell.x - 1, y: cell.y },
    approachCells: [
      { x: team === BattleTeam.Player1 ? cell.x + 1 : cell.x - 1, y: cell.y },
    ],
    isKing,
    laneId,
  };
}

function createStats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return {
    level: 1,
    maxHp: 1000,
    damagePerHit: 100,
    attackCooldownSeconds: 0.1,
    spawnCount: 1,
    moveSpeedCellsPerSecond: 2.5,
    attackRangeCells: 1,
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
    targeting: "GroundOnly",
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
  const path = rest.path ?? [cell, cell];

  return {
    ...rest,
    id,
    team,
    unitId,
    stats,
    path,
    rawPath: rest.rawPath ?? path,
    simplifiedPath: rest.simplifiedPath ?? path,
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
    forceRepath: rest.forceRepath ?? false,
    moveCarryCells: rest.moveCarryCells ?? 0,
  };
}

describe("BattleSimulation attack range", () => {
  it("attacks adjacent melee targets from every neighboring direction", () => {
    const offsets = [
      { dx: -1, dy: -1 },
      { dx: 0, dy: -1 },
      { dx: 1, dy: -1 },
      { dx: -1, dy: 0 },
      { dx: 1, dy: 0 },
      { dx: -1, dy: 1 },
      { dx: 0, dy: 1 },
      { dx: 1, dy: 1 },
    ];

    for (const [index, offset] of offsets.entries()) {
      const sim = createSimulation();

      const attacker = createUnit({
        id: 100 + index,
        team: BattleTeam.Player1,
        unitId: "knight",
        stats: createStats(),
        cell: { x: 5 + offset.dx, y: 3 + offset.dy },
        state: UnitState.Idle,
      });

      const defender = createUnit({
        id: 200 + index,
        team: BattleTeam.Player2,
        unitId: "skeleton",
        stats: createStats({
          maxHp: 80,
        }),
        cell: { x: 5, y: 3 },
        state: UnitState.Idle,
      });

      sim.units.set(attacker.id, attacker);
      sim.units.set(defender.id, defender);

      (sim as any).updateTargeting();

      assert.strictEqual(
        attacker.state,
        UnitState.Attacking,
        `expected adjacent offset (${offset.dx}, ${offset.dy}) to be attackable`,
      );
      assert.strictEqual(attacker.targetUnitId, defender.id);
    }
  });

  it("attacks on the same tick after moving into diagonal melee range", () => {
    const sim = createSimulation();

    const attacker = createUnit({
      id: 1,
      team: BattleTeam.Player1,
      unitId: "knight",
      stats: createStats({
        attackRangeCells: 1,
        moveSpeedCellsPerSecond: 3,
      }),
      cell: { x: 2, y: 2 },
      path: [{ x: 2, y: 2 }, { x: 2, y: 2 }],
      pathSegmentLengths: [0],
      state: UnitState.Walking,
      engageTargetUnitId: 2,
      forceRepath: true,
    });

    const defender = createUnit({
      id: 2,
      team: BattleTeam.Player2,
      unitId: "skeleton",
      stats: createStats({
        maxHp: 150,
        moveSpeedCellsPerSecond: 0,
      }),
      cell: { x: 4, y: 3 },
      state: UnitState.Idle,
    });

    sim.units.set(attacker.id, attacker);
    sim.units.set(defender.id, defender);

    sim.step(1);

    assert.strictEqual(attacker.state, UnitState.Attacking);
    assert.strictEqual(attacker.targetUnitId, defender.id);
    assert.ok(
      defender.hp < defender.stats.maxHp,
      "defender should take damage on the same tick the attacker enters range",
    );
  });
});

describe("GridNavMesh 8-way movement", () => {
  it("allows direct lateral and diagonal steps in every direction", () => {
    const width = 5;
    const height = 5;
    const categories = new Uint8Array(width * height).fill(
      GridCellCategory.Neutral,
    );
    const nav = new GridNavMesh(width, height, categories);
    const start = { x: 2, y: 2 };
    const neighbors = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 1, y: 2 },
      { x: 3, y: 2 },
      { x: 1, y: 3 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
    ];

    for (const goal of neighbors) {
      const path = nav.findPathAStar(start, goal);
      assert.deepStrictEqual(path, [start, goal]);
    }
  });
});
