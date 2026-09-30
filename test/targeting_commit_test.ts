import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { pickMeleeApproachCell } from "../server/modules/BattleSimulation/Navigation/MeleeApproach.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  AttackPhase,
  BattleMapConfig,
  BattleTeam,
  CellKind,
  TowerConfig,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";

// Deterministic regression sims for the target-commitment rules
// (Targeting/TargetRetention + StructureCommitment + TargetingController,
// Combat/TowerTargetLock, Navigation/MeleeApproach). 18x8 open board, 20 TPS
// fixed step, crown towers inert (range 0, no damage) unless a test arms one.

const TICK = 1 / 20;
const W = 18;
const H = 8;

function makeTower(
  id: string,
  team: BattleTeam,
  cell: { x: number; y: number },
  isKing: boolean,
  overrides: Partial<TowerConfig> = {},
): TowerConfig {
  const approach = { x: team === BattleTeam.Player1 ? cell.x + 1 : cell.x - 1, y: cell.y };
  return {
    id,
    team,
    maxHp: 3000,
    rangeCells: 0,
    damagePerShot: 0,
    attackCooldownSeconds: 1,
    cell,
    footprintCells: [cell],
    approachCell: approach,
    approachCells: [approach],
    isKing,
    laneId: isKing ? null : 0,
    ...overrides,
  };
}

function createSimulation(p2PrincessOverrides: Partial<TowerConfig> = {}): BattleSimulation {
  const categories = new Uint8Array(W * H).fill(GridCellCategory.Neutral);
  const map: BattleMapConfig = {
    arenaId: "targeting_commit_test",
    width: W,
    height: H,
    cells: new Array(W * H).fill(CellKind.Path),
    categories: new Array(W * H).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: new Array(W * H).fill(true),
  };
  const towers: TowerConfig[] = [
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 3 }, false),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 3 }, true),
    makeTower("p2_princess", BattleTeam.Player2, { x: 16, y: 3 }, false, p2PrincessOverrides),
    makeTower("p2_king", BattleTeam.Player2, { x: 17, y: 3 }, true),
  ];
  return new BattleSimulation(map, towers, new GridNavMesh(W, H, categories), 600, 20);
}

function createStats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return {
    level: 1,
    maxHp: 2000,
    damagePerHit: 100,
    attackCooldownSeconds: 1.8,
    spawnCount: 1,
    moveSpeedCellsPerSecond: 1.5,
    attackRangeCells: 1,
    projectileSpeedCellsPerSecond: 0,
    splashRadiusCells: 0,
    aggroRangeCells: 6,
    isRanged: false,
    isBuilding: false,
    buildingLifetimeSeconds: null,
    deployDelaySeconds: 0,
    attackAnimationDurationSeconds: 0.6,
    attackHitFraction: 0.5,
    firstAttackHitFraction: -1,
    archetype: "Troop",
    movement: "Ground",
    targeting: "GroundOnly",
    preferredTarget: "Any",
    attackStyle: "MeleeInstant",
    damagePattern: "SingleTarget",
    ...overrides,
  };
}

/** A troop that never moves nor hits back (static bait). */
function baitStats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return createStats({
    moveSpeedCellsPerSecond: 0,
    damagePerHit: 0,
    movement: "Static",
    maxHp: 5000,
    ...overrides,
  });
}

function createUnit(
  overrides: Partial<UnitRuntime> & Pick<UnitRuntime, "id" | "team" | "unitId" | "stats" | "cell">,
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
    attackPhase: rest.attackPhase ?? AttackPhase.Idle,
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
  } as UnitRuntime;
}

/** Melee attacker walking on the P2 princess tower from `x` (lane row 3). */
function marcher(id: number, x: number, overrides: Partial<UnitRuntimeStats> = {}): UnitRuntime {
  return createUnit({
    id,
    team: BattleTeam.Player1,
    unitId: "unit_melee",
    stats: createStats(overrides),
    cell: { x, y: 3 },
    state: UnitState.Walking,
    objectiveTowerId: "p2_princess",
    forceRepath: true,
  });
}

function bait(
  id: number,
  team: BattleTeam,
  cell: { x: number; y: number },
  overrides: Partial<UnitRuntimeStats> = {},
): UnitRuntime {
  return createUnit({
    id,
    team,
    unitId: "unit_bait",
    stats: baitStats(overrides),
    cell,
    state: UnitState.Idle,
  });
}

/** Ticks until `predicate` holds (fails the test after `maxTicks`). */
function stepUntil(sim: BattleSimulation, maxTicks: number, predicate: () => boolean): number {
  for (let t = 1; t <= maxTicks; t++) {
    sim.step(TICK);
    if (predicate()) return t;
  }
  assert.fail(`condition not reached within ${maxTicks} ticks`);
}

describe("Targeting commitment (attacking units keep their target)", () => {
  it("a unit that just reached the tower is NOT pulled by a troop dropped behind it", () => {
    // The reported bug: the structure commit only happened when the first
    // swing STARTED, so during the first-hit delay any troop inside the 5.5
    // reactive band stole a unit that was already attacking the tower.
    const sim = createSimulation();
    const attacker = marcher(1, 12);
    sim.units.set(attacker.id, attacker);

    stepUntil(
      sim,
      200,
      () => attacker.state === UnitState.Attacking && attacker.targetTowerId === "p2_princess",
    );
    assert.strictEqual(attacker.lastAttackTick, null, "still inside the first-hit delay");
    assert.strictEqual(attacker.committedStructureTargetKey, "tower:p2_princess");

    const behind = bait(2, BattleTeam.Player2, { x: Math.round(attacker.position.x) - 3, y: 3 });
    sim.units.set(behind.id, behind);

    const tower = sim.towers.get("p2_princess")!;
    for (let t = 0; t < 120; t++) {
      sim.step(TICK);
      assert.notStrictEqual(attacker.targetUnitId, behind.id, `tick ${t}: switched to the troop`);
      assert.notStrictEqual(attacker.engageTargetUnitId, behind.id, `tick ${t}: chased the troop`);
      assert.strictEqual(attacker.state, UnitState.Attacking, `tick ${t}: left the tower`);
    }
    assert.ok(tower.hp < tower.config.maxHp, "the tower kept taking hits");
    assert.strictEqual(behind.hp, behind.stats.maxHp);
  });

  it("keeps a troop target that drifts just past its range instead of switching to a closer enemy", () => {
    const sim = createSimulation();
    // Attacker mid-segment at x=10.6; A at chebyshev 1.4 (out of the strict
    // range 1, inside range + hysteresis); B at 1.0 (in range and closer).
    const attacker = createUnit({
      id: 1,
      team: BattleTeam.Player1,
      unitId: "unit_melee",
      stats: createStats(),
      cell: { x: 11, y: 3 },
      position: { x: 10.6, y: 3 },
      state: UnitState.Attacking,
      targetUnitId: 2,
      lastAttackTick: 1,
    });
    const a = bait(2, BattleTeam.Player2, { x: 12, y: 3 });
    const b = bait(3, BattleTeam.Player2, { x: 10, y: 4 });
    sim.units.set(attacker.id, attacker);
    sim.units.set(a.id, a);
    sim.units.set(b.id, b);

    (sim as any).updateTargeting();

    assert.strictEqual(attacker.state, UnitState.Attacking);
    assert.strictEqual(attacker.targetUnitId, a.id, "must keep A (commit), not jump to B");
    assert.strictEqual(attacker.engageTargetUnitId, null);
  });

  it("drops a target that becomes untargetable and re-acquires an enemy in range", () => {
    const sim = createSimulation();
    const attacker = createUnit({
      id: 1,
      team: BattleTeam.Player1,
      unitId: "unit_melee",
      stats: createStats(),
      cell: { x: 10, y: 3 },
      state: UnitState.Attacking,
      targetUnitId: 2,
      lastAttackTick: 1,
    });
    const a = bait(2, BattleTeam.Player2, { x: 11, y: 3 });
    const b = bait(3, BattleTeam.Player2, { x: 10, y: 4 });
    sim.units.set(attacker.id, attacker);
    sim.units.set(a.id, a);
    sim.units.set(b.id, b);

    a.untargetableRemaining = 1; // dash leap / stealth
    (sim as any).updateTargeting();

    assert.strictEqual(attacker.state, UnitState.Attacking);
    assert.strictEqual(attacker.targetUnitId, b.id);
  });

  it("after a kill it re-targets the adjacent enemy at once (never walks off) and keeps the hit cadence", () => {
    const sim = createSimulation();
    const attacker = createUnit({
      id: 1,
      team: BattleTeam.Player1,
      unitId: "unit_melee",
      stats: createStats({ damagePerHit: 100, attackCooldownSeconds: 1.0 }),
      cell: { x: 10, y: 3 },
      state: UnitState.Attacking,
      objectiveTowerId: "p2_princess",
    });
    // A is the nearest (acquired first); B is also inside the melee reach.
    const a = bait(2, BattleTeam.Player2, { x: 11, y: 3 }, { maxHp: 100 });
    const b = bait(3, BattleTeam.Player2, { x: 9, y: 4 }, { maxHp: 1000 });
    sim.units.set(attacker.id, attacker);
    sim.units.set(a.id, a);
    sim.units.set(b.id, b);

    let killTick = -1;
    let firstHitOnB = -1;
    for (let t = 1; t <= 120; t++) {
      sim.step(TICK);
      if (killTick < 0 && a.hp <= 0) killTick = t;
      if (killTick > 0) {
        assert.notStrictEqual(attacker.state, UnitState.Walking, `tick ${t}: walked off after the kill`);
      }
      if (firstHitOnB < 0 && b.hp < b.stats.maxHp) {
        firstHitOnB = t;
        break;
      }
    }
    assert.ok(killTick > 0, "A died");
    assert.ok(firstHitOnB > 0, "B was hit");
    // Hit speed 1.0 s = 20 ticks between the two hits (no free instant attack).
    assert.ok(firstHitOnB - killTick >= 19, `second hit came after ${firstHitOnB - killTick} ticks`);
  });

  it("a melee chasing a constantly moving target delivers its hits (swing commit)", () => {
    const run = (): number[] => {
      const sim = createSimulation();
      const attacker = marcher(1, 12, { moveSpeedCellsPerSecond: 1.8 });
      // Runner: only targets towers, walks to the P1 king, never fights back.
      const runner = createUnit({
        id: 2,
        team: BattleTeam.Player2,
        unitId: "unit_runner",
        stats: createStats({
          moveSpeedCellsPerSecond: 1.2,
          damagePerHit: 0,
          preferredTarget: "TowerOnly",
        }),
        cell: { x: 9, y: 3 },
        state: UnitState.Walking,
        objectiveTowerId: "p1_king",
        forceRepath: true,
      });
      sim.units.set(attacker.id, attacker);
      sim.units.set(runner.id, runner);

      const hits: number[] = [];
      let lastHp = runner.hp;
      for (let t = 1; t <= 200; t++) {
        sim.step(TICK);
        if (runner.hp < lastHp) {
          hits.push(t);
          lastHp = runner.hp;
        }
      }
      return hits;
    };

    const hits = run();
    assert.ok(hits.length >= 2, `hits at ticks [${hits.join(", ")}]`);
    assert.ok(hits[0] <= 100, `first hit at tick ${hits[0]}`);
    // Determinism: same inputs -> same hit ticks.
    assert.deepStrictEqual(run(), hits);
  });
});

describe("Targeting walk-up rules (tower lock corridor + aggro pull distance)", () => {
  it("a melee inside the tower lock corridor is not stolen by a troop dropped next to it", () => {
    const sim = createSimulation();
    const attacker = marcher(1, 10);
    sim.units.set(attacker.id, attacker);

    let baitDropped = false;
    let everTargetedBait = false;
    for (let t = 1; t <= 400; t++) {
      // Attack range 1 + corridor 1 = locked from x >= 14 (tower at x=16).
      if (!baitDropped && attacker.position.x >= 14.0) {
        sim.units.set(2, bait(2, BattleTeam.Player2, { x: Math.round(attacker.position.x), y: 4 }));
        baitDropped = true;
      }
      sim.step(TICK);
      if (attacker.targetUnitId === 2 || attacker.engageTargetUnitId === 2) everTargetedBait = true;
    }

    const tower = sim.towers.get("p2_princess")!;
    assert.ok(baitDropped, "the bait was dropped");
    assert.ok(!everTargetedBait, "the corridor lock must keep the unit on the tower");
    assert.ok(tower.hp < tower.config.maxHp, "the tower was attacked");
  });

  const pullScenario = (baitX: number): { chased: boolean; baitHit: boolean; towerHit: boolean } => {
    const sim = createSimulation();
    // Attacker 3.0 cells from the tower footprint (16,3).
    const attacker = marcher(1, 13);
    const b = createUnit({
      id: 2,
      team: BattleTeam.Player2,
      unitId: "unit_bait",
      stats: baitStats(),
      cell: { x: Math.round(baitX), y: 3 },
      position: { x: baitX, y: 3 },
      state: UnitState.Idle,
    });
    sim.units.set(attacker.id, attacker);
    sim.units.set(b.id, b);

    let chased = false;
    for (let t = 1; t <= 300; t++) {
      sim.step(TICK);
      if (attacker.targetUnitId === 2 || attacker.engageTargetUnitId === 2) chased = true;
    }
    const tower = sim.towers.get("p2_princess")!;
    return {
      chased,
      baitHit: b.hp < b.stats.maxHp,
      towerHit: tower.hp < tower.config.maxHp,
    };
  };

  it("a troop closer than the tower pulls the walking unit", () => {
    const r = pullScenario(13 - 2.0);
    assert.ok(r.chased && r.baitHit, JSON.stringify(r));
  });

  it("a troop farther than the tower does NOT pull the walking unit", () => {
    const r = pullScenario(13 - 3.4);
    assert.ok(!r.chased && r.towerHit, JSON.stringify(r));
  });

  it("buildings-only units ignore troops (even adjacent) and go for the tower", () => {
    const sim = createSimulation();
    const giant = marcher(1, 12, { targeting: "BuildingsOnly", preferredTarget: "BuildingOnly" });
    sim.units.set(giant.id, giant);
    sim.units.set(2, bait(2, BattleTeam.Player2, { x: 13, y: 4 }));

    for (let t = 1; t <= 300; t++) {
      sim.step(TICK);
      assert.notStrictEqual(giant.targetUnitId, 2);
      assert.notStrictEqual(giant.engageTargetUnitId, 2);
    }
    const tower = sim.towers.get("p2_princess")!;
    assert.ok(tower.hp < tower.config.maxHp);
  });

  it("ground-only units never chase a flyer", () => {
    const sim = createSimulation();
    const knight = marcher(1, 10, { targeting: "GroundOnly" });
    sim.units.set(knight.id, knight);
    sim.units.set(2, bait(2, BattleTeam.Player2, { x: 11, y: 4 }, { movement: "Flying" }));

    for (let t = 1; t <= 200; t++) {
      sim.step(TICK);
      assert.notStrictEqual(knight.targetUnitId, 2);
      assert.notStrictEqual(knight.engageTargetUnitId, 2);
    }
  });
});

describe("Tower and building target locks", () => {
  it("a crown tower keeps shooting its locked unit when a closer one walks in", () => {
    const sim = createSimulation({ rangeCells: 6, damagePerShot: 50, attackCooldownSeconds: 0.5 });
    const first = bait(1, BattleTeam.Player1, { x: 11, y: 3 }, { maxHp: 300 });
    sim.units.set(first.id, first);

    stepUntil(sim, 40, () => first.hp < first.stats.maxHp);

    const closer = bait(2, BattleTeam.Player1, { x: 14, y: 3 }, { maxHp: 1000 });
    sim.units.set(closer.id, closer);

    stepUntil(sim, 200, () => first.hp <= 0);
    assert.strictEqual(closer.hp, closer.stats.maxHp, "the tower must not switch while locked");

    stepUntil(sim, 40, () => closer.hp < closer.stats.maxHp);
  });

  it("a static building keeps its target when a closer troop appears", () => {
    const sim = createSimulation();
    const cannon = createUnit({
      id: 1,
      team: BattleTeam.Player2,
      unitId: "cannon",
      stats: createStats({
        isBuilding: true,
        archetype: "Building",
        movement: "Static",
        moveSpeedCellsPerSecond: 0,
        isRanged: true,
        attackStyle: "Beam",
        attackRangeCells: 5,
        attackCooldownSeconds: 0.5,
        attackAnimationDurationSeconds: 0.2,
        damagePerHit: 50,
      }),
      cell: { x: 10, y: 3 },
      state: UnitState.Attacking,
    });
    const far = bait(2, BattleTeam.Player1, { x: 6, y: 3 }, { maxHp: 400 });
    sim.units.set(cannon.id, cannon);
    sim.units.set(far.id, far);

    stepUntil(sim, 60, () => cannon.targetUnitId === far.id);

    const near = bait(3, BattleTeam.Player1, { x: 9, y: 3 }, { maxHp: 1000 });
    sim.units.set(near.id, near);

    stepUntil(sim, 400, () => far.hp <= 0);
    assert.strictEqual(near.hp, near.stats.maxHp, "the building must not switch while locked");

    stepUntil(sim, 60, () => cannon.targetUnitId === near.id);
  });
});

describe("MeleeApproach.pickMeleeApproachCell", () => {
  const allWalkable = (): boolean => true;
  const occupied = (cells: Array<[number, number]>) => {
    const set = new Set(cells.map(([x, y]) => `${x},${y}`));
    return (c: { x: number; y: number }): boolean => set.has(`${c.x},${c.y}`);
  };
  const target = { x: 5, y: 5 };
  const attacker = { x: 2, y: 5 }; // approaching from the left

  it("picks the neighbor nearest the attacker when it is free", () => {
    const cell = pickMeleeApproachCell(target, attacker, {
      isWalkable: allWalkable,
      isOccupied: occupied([]),
    });
    assert.deepStrictEqual(cell, { x: 4, y: 5 });
  });

  it("queues behind the nearest (occupied) neighbor instead of going around to a far free slot", () => {
    const cell = pickMeleeApproachCell(target, attacker, {
      isWalkable: allWalkable,
      isOccupied: occupied([
        [4, 5],
        [4, 4],
        [4, 6],
        [5, 4],
        [5, 6],
      ]),
    });
    assert.deepStrictEqual(cell, { x: 4, y: 5 });
  });

  it("allows a small spread to a near free slot (within tolerance)", () => {
    const cell = pickMeleeApproachCell(target, attacker, {
      isWalkable: allWalkable,
      isOccupied: occupied([[4, 5]]),
    });
    assert.ok(cell);
    assert.strictEqual(cell!.x, 4, "should stay on the near side");
  });

  it("returns null when no neighbor is walkable", () => {
    const cell = pickMeleeApproachCell(target, attacker, {
      isWalkable: () => false,
      isOccupied: occupied([]),
    });
    assert.strictEqual(cell, null);
  });
});
