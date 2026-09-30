import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { BattleSession } from "../server/modules/BattleSimulation/Session/BattleSession.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { orderLaneObjectives } from "../server/modules/BattleSimulation/Navigation/LaneObjectiveRules.js";
import { ChaseLeash } from "../server/modules/BattleSimulation/Targeting/ChaseLeash.js";
import { ResultCrown } from "../server/modules/BattleSimulation/Towers/ResultCrown.js";
import { CrownRules } from "../server/modules/BattleSimulation/Towers/CrownRules.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  AttackPhase,
  BattleMapConfig,
  BattleTeam,
  CellKind,
  GridCoord,
  TowerConfig,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";

// (1) Result crown: a crown-less win (HP tiebreak / opponent left) is 1 crown
//     (Towers/ResultCrown). (2) Lane re-pick after an expired chase
//     (Targeting/ChaseLeash) + objective order without backtracking or lane
//     crossing (Navigation/LaneObjectiveRules).

// ---------------------------------------------------------------------------
// (1) Result crown
// ---------------------------------------------------------------------------

type TestTower = { team: BattleTeam; hp: number; maxHp: number; isKing?: boolean };

function makeSession(towers: TestTower[], modeRules: Record<string, unknown> = {}) {
  const session = Object.create(BattleSession.prototype) as any;
  const towerMap = new Map<string, unknown>();
  towers.forEach((tower, index) => {
    towerMap.set(`tower_${index}`, {
      id: `tower_${index}`,
      team: tower.team,
      hp: tower.hp,
      alive: tower.hp > 0,
      config: { maxHp: tower.maxHp, isKing: tower.isKing ?? false },
    });
  });
  session.sim = {
    towers: towerMap,
    elapsedSeconds: 0,
    getResult: () => ({ winnerTeam: null, reason: "none" }),
  };
  session.resultOverride = null;
  session.overtimeStarted = false;
  session.overtimeStartCrowns = null;
  session.modeRules = {
    regularDurationSeconds: 180,
    enableOvertime: true,
    overtimeDurationSeconds: 60,
    suddenDeathInOvertime: true,
    decideWinnerByCrownsAtTimeout: true,
    useTowerHpTieBreak: true,
    defaultWinnerTrophyDelta: 30,
    defaultLoserTrophyDelta: -30,
    drawTrophyDelta: 0,
    trophyRules: [
      { princessTowersDestroyed: 0, kingTowerDestroyed: false, winnerDelta: 25, loserDelta: -25 },
    ],
    ...modeRules,
  };
  return session;
}

/** P2 chipped harder: P1 wins the HP tiebreak with 0 crowns on both sides. */
function tiebreakTowers(): TestTower[] {
  return [
    { team: BattleTeam.Player1, hp: 4000, maxHp: 4000, isKing: true },
    { team: BattleTeam.Player1, hp: 2500, maxHp: 2500 },
    { team: BattleTeam.Player1, hp: 2500, maxHp: 2500 },
    { team: BattleTeam.Player2, hp: 4000, maxHp: 4000, isKing: true },
    { team: BattleTeam.Player2, hp: 1200, maxHp: 2500 },
    { team: BattleTeam.Player2, hp: 2500, maxHp: 2500 },
  ];
}

describe("Result crown (HP tiebreak win = 1 crown)", () => {
  it("gives the tiebreak winner 1 crown in the result snapshot and the trophy outcome", () => {
    const session = makeSession(tiebreakTowers());
    const result = session.resolveTimeoutResult("time_out");
    assert.strictEqual(result.winnerTeam, BattleTeam.Player1);

    const crowns = session.getResultCrownSnapshot(result);
    assert.strictEqual(crowns.player1Crowns, 1);
    assert.strictEqual(crowns.player2Crowns, 0);
    // Raw breakdown untouched: no tower was destroyed or marked.
    assert.strictEqual(crowns.player1EnemyPrincessDestroyed, 0);
    assert.strictEqual(crowns.player1EnemyKingDestroyed, false);

    const outcome = session.getTrophyOutcome(result);
    assert.strictEqual(outcome.player1Crowns, 1);
    assert.strictEqual(outcome.player1ThreeCrownWin, false);
    assert.strictEqual(outcome.princessDestroyedByWinner, 0, "trophy rules still match the raw 0-tower row");
    assert.strictEqual(outcome.ruleMatched, true);
    assert.strictEqual(outcome.player1Delta, 25);
  });

  it("never adds a phantom crown while running, on a draw, or on top of a crown lead", () => {
    const running = makeSession(tiebreakTowers());
    assert.strictEqual(running.getResultCrownSnapshot().player1Crowns, 0, "reason none");

    const draw = CrownRules.snapshot([]);
    assert.deepStrictEqual(ResultCrown.apply(draw, { winnerTeam: null, reason: "time_out" }), draw);

    const lead = { ...CrownRules.snapshot([]), player2Crowns: 2 };
    assert.strictEqual(
      ResultCrown.apply(lead, { winnerTeam: BattleTeam.Player2, reason: "time_out" }).player2Crowns,
      2,
    );
    const king = { ...CrownRules.snapshot([]), player1Crowns: 3, player1EnemyKingDestroyed: true };
    assert.strictEqual(
      ResultCrown.apply(king, { winnerTeam: BattleTeam.Player1, reason: "king_destroyed" }).player1Crowns,
      3,
    );
    // The opponent leaving is a crown-less win too (previous game's rule).
    assert.strictEqual(
      ResultCrown.apply(draw, { winnerTeam: BattleTeam.Player2, reason: "all_disconnected" }).player2Crowns,
      1,
    );
  });

  it("does not leak into the result flow: sudden death still needs a real crown", () => {
    const session = makeSession(tiebreakTowers());
    session.overtimeStarted = true;
    session.overtimeStartCrowns = session.getCrownSnapshot();
    assert.strictEqual(session.decideWinnerBySuddenDeath(), null);
  });
});

// ---------------------------------------------------------------------------
// (2) Lane objective order
// ---------------------------------------------------------------------------

describe("LaneObjectiveRules.orderLaneObjectives", () => {
  const dist: Record<string, number> = {};
  const order = (input: {
    lanePrincess: string | null;
    lanePrincessAlive: boolean;
    alivePrincesses: string[];
    king: string | null;
  }) => orderLaneObjectives<string>({ ...input, distanceSq: (t) => dist[t] });

  it("goes for the lane princess while it stands and the king is farther", () => {
    Object.assign(dist, { top: 9, bottom: 30, king: 40 });
    assert.deepStrictEqual(
      order({ lanePrincess: "top", lanePrincessAlive: true, alivePrincesses: ["top", "bottom"], king: "king" })[0],
      "top",
    );
  });

  it("never backtracks: the king straight ahead wins over a lane princess behind", () => {
    Object.assign(dist, { top: 25, bottom: 60, king: 9 });
    assert.deepStrictEqual(
      order({ lanePrincess: "top", lanePrincessAlive: true, alivePrincesses: ["top", "bottom"], king: "king" })[0],
      "king",
    );
  });

  it("after the lane princess fell: the king, not the (closer) other lane princess", () => {
    Object.assign(dist, { bottom: 20, king: 36 });
    assert.deepStrictEqual(
      order({ lanePrincess: "top", lanePrincessAlive: false, alivePrincesses: ["bottom"], king: "king" }),
      ["king", "bottom"],
    );
  });

  it("without lane meta: the nearest structure", () => {
    Object.assign(dist, { top: 20, bottom: 50, king: 36 });
    assert.strictEqual(
      order({ lanePrincess: null, lanePrincessAlive: false, alivePrincesses: ["top", "bottom"], king: "king" })[0],
      "top",
    );
    Object.assign(dist, { top: 40 });
    assert.strictEqual(
      order({ lanePrincess: null, lanePrincessAlive: false, alivePrincesses: ["top", "bottom"], king: "king" })[0],
      "king",
    );
  });
});

// ---------------------------------------------------------------------------
// (2) Chase leash -> lane re-pick, on a board with painted lane meta
// ---------------------------------------------------------------------------

const W = 22;
const H = 12;
const TICK = 1 / 20;

function tower(id: string, team: BattleTeam, cell: GridCoord, isKing: boolean, laneId: number | null): TowerConfig {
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
    laneId,
  };
}

function row(y: number): GridCoord[] {
  const cells: GridCoord[] = [];
  for (let x = 0; x < W; x++) cells.push({ x, y });
  return cells;
}

/** Two painted lanes: 0 = top (y=2), 1 = bottom (y=9). P1 attacks towards +x. */
function laneSimulation(): BattleSimulation {
  const map: BattleMapConfig = {
    arenaId: "lane_repick_test",
    width: W,
    height: H,
    cells: new Array(W * H).fill(CellKind.Path),
    categories: new Array(W * H).fill(GridCellCategory.Neutral),
    lanes: [
      { laneId: 0, team1Path: row(2), team2Path: row(2), team1PrincessTowerId: "p2_top", team2PrincessTowerId: "p1_top" },
      { laneId: 1, team1Path: row(9), team2Path: row(9), team1PrincessTowerId: "p2_bottom", team2PrincessTowerId: "p1_bottom" },
    ],
    walkable: new Array(W * H).fill(true),
  } as BattleMapConfig;
  const towers = [
    tower("p1_top", BattleTeam.Player1, { x: 4, y: 2 }, false, 0),
    tower("p1_bottom", BattleTeam.Player1, { x: 4, y: 9 }, false, 1),
    tower("p1_king", BattleTeam.Player1, { x: 1, y: 5 }, true, null),
    tower("p2_top", BattleTeam.Player2, { x: 15, y: 2 }, false, 0),
    tower("p2_bottom", BattleTeam.Player2, { x: 15, y: 9 }, false, 1),
    tower("p2_king", BattleTeam.Player2, { x: 20, y: 5 }, true, null),
  ];
  const categories = new Uint8Array(W * H).fill(GridCellCategory.Neutral);
  return new BattleSimulation(map, towers, new GridNavMesh(W, H, categories), 600, 20);
}

function stats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return {
    level: 1,
    maxHp: 2000,
    damagePerHit: 100,
    attackCooldownSeconds: 1.5,
    spawnCount: 1,
    moveSpeedCellsPerSecond: 1.5,
    attackRangeCells: 1,
    projectileSpeedCellsPerSecond: 0,
    splashRadiusCells: 0,
    aggroRangeCells: 4,
    isRanged: false,
    isBuilding: false,
    buildingLifetimeSeconds: null,
    deployDelaySeconds: 0,
    attackAnimationDurationSeconds: 0.5,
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

function unit(id: number, team: BattleTeam, cell: GridCoord, extra: Partial<UnitRuntime> = {}, s = stats()): UnitRuntime {
  return {
    id,
    team,
    unitId: `u${id}`,
    stats: s,
    path: [cell, cell],
    hp: s.maxHp,
    laneId: 0,
    cell,
    position: { x: cell.x, y: cell.y },
    pathSegmentIndex: 0,
    pathSegmentProgress: 0,
    pathSegmentLengths: [0],
    state: UnitState.Walking,
    deployDelayRemaining: 0,
    deployEndTick: 0,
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
    lifetimeRemaining: null,
    targetUnitId: null,
    targetTowerId: null,
    engageTargetUnitId: null,
    engageTargetTowerId: null,
    objectiveTowerId: null,
    forceRepath: true,
    moveCarryCells: 0,
    ...extra,
  } as UnitRuntime;
}

describe("Chase leash -> lane re-pick without backtracking", () => {
  it("ChaseLeash expires a stale chase and flags a re-pick (no-op before the deadline)", () => {
    const u = { engageTargetUnitId: 5, engageTargetTowerId: null, engageUntilTick: 100 } as unknown as UnitRuntime;
    assert.strictEqual(ChaseLeash.expireIfDue(u, 99), false);
    assert.strictEqual(u.engageTargetUnitId, 5);
    assert.strictEqual(ChaseLeash.expireIfDue(u, 100), true);
    assert.strictEqual(u.engageTargetUnitId, null);
    assert.strictEqual(u.needsLaneReselection, true);
  });

  it("a unit that gave up a deep chase re-picks the king ahead instead of walking back to its lane princess", () => {
    const sim = laneSimulation();
    // P1 unit dragged past the top princess line (x=15) by a chase; its sticky
    // objective is still the top princess BEHIND it. The escaped troop is far
    // away (outside every aggro band) and the leash is already over.
    const runner = unit(2, BattleTeam.Player2, { x: 6, y: 10 }, { state: UnitState.Idle }, stats({ moveSpeedCellsPerSecond: 0, movement: "Static", damagePerHit: 0 }));
    const chaser = unit(1, BattleTeam.Player1, { x: 19, y: 2 }, {
      objectiveTowerId: "p2_top",
      engageTargetUnitId: runner.id,
      engageUntilTick: 0,
    });
    sim.units.set(chaser.id, chaser);
    sim.units.set(runner.id, runner);

    sim.step(TICK);

    assert.strictEqual(chaser.engageTargetUnitId, null, "chase dropped");
    assert.strictEqual(chaser.objectiveTowerId, "p2_king", "re-picked the king straight ahead");
    const start = { ...chaser.position };
    for (let t = 0; t < 40; t++) sim.step(TICK);
    assert.ok(chaser.position.x >= start.x - 0.01, "never walks back towards x=15");
  });

  it("after its lane princess fell a unit re-picks the king, not the other lane's princess", () => {
    const sim = laneSimulation();
    const p2Top = sim.towers.get("p2_top")!;
    p2Top.hp = 0;
    p2Top.alive = false;

    // Top-lane unit at (12,5): the bottom princess approach (14,9) is closer
    // than the king approach (19,5), but the king is its lane's next objective.
    const candidates = (sim as any).movementSimulator.resolveObjectiveCandidates(
      BattleTeam.Player1,
      0,
      { x: 12, y: 5 },
    );
    assert.strictEqual(candidates[0].tower.id, "p2_king");
    assert.strictEqual(candidates[0].kind, "king");
  });
});
