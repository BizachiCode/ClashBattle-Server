import assert from "assert";
import { BattleSimulation, BattleSimulationRuntimeConfig } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { BattleSession } from "../server/modules/BattleSimulation/Session/BattleSession.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import { CrownRules } from "../server/modules/BattleSimulation/Towers/CrownRules.js";
import { KingTowerRules } from "../server/modules/BattleSimulation/Towers/KingTowerRules.js";
import { ReplayCapture, TowerFrame } from "../server/modules/Replay/ReplayCapture.js";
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

// Clash Battle king-tower rules (Towers/KingTowerRules + Towers/CrownRules):
// dormant king, activation on damage / fallen princess, king = 3 crowns.
// 18x8 open board, 20 TPS fixed step. Every tower shoots (range 6).

const TICK = 1 / 20;
const W = 18;
const H = 8;

function makeTower(
  id: string,
  team: BattleTeam,
  cell: { x: number; y: number },
  isKing: boolean,
): TowerConfig {
  const approach = { x: team === BattleTeam.Player1 ? cell.x + 1 : cell.x - 1, y: cell.y };
  return {
    id,
    team,
    maxHp: 3000,
    rangeCells: 6,
    damagePerShot: 10,
    attackCooldownSeconds: 0.5,
    cell,
    footprintCells: [cell],
    approachCell: approach,
    approachCells: [approach],
    isKing,
    laneId: isKing ? null : 0,
  };
}

function createSimulation(runtime: BattleSimulationRuntimeConfig = {}): BattleSimulation {
  const categories = new Uint8Array(W * H).fill(GridCellCategory.Neutral);
  const map: BattleMapConfig = {
    arenaId: "king_tower_test",
    width: W,
    height: H,
    cells: new Array(W * H).fill(CellKind.Path),
    categories: new Array(W * H).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: new Array(W * H).fill(true),
  };
  const towers: TowerConfig[] = [
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 3 }, true),
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 6 }, false),
    // P2 princess far from the dummy (x=10) so only the king could reach it.
    makeTower("p2_princess", BattleTeam.Player2, { x: 16, y: 0 }, false),
    makeTower("p2_king", BattleTeam.Player2, { x: 16, y: 5 }, true),
  ];
  return new BattleSimulation(map, towers, new GridNavMesh(W, H, categories), 600, 20, runtime);
}

function stats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return {
    level: 1,
    maxHp: 5000,
    damagePerHit: 0,
    attackCooldownSeconds: 1,
    spawnCount: 1,
    moveSpeedCellsPerSecond: 0,
    attackRangeCells: 1,
    projectileSpeedCellsPerSecond: 0,
    splashRadiusCells: 0,
    aggroRangeCells: 0,
    isRanged: false,
    isBuilding: false,
    buildingLifetimeSeconds: null,
    deployDelaySeconds: 0,
    attackAnimationDurationSeconds: 0,
    attackHitFraction: 0.5,
    firstAttackHitFraction: -1,
    archetype: "Troop",
    movement: "Static",
    targeting: "GroundOnly",
    preferredTarget: "Any",
    attackStyle: "MeleeInstant",
    damagePattern: "SingleTarget",
    ...overrides,
  };
}

/** Static P1 dummy standing in range of the P2 king (x=16,y=5), not of the P2 princess. */
function dummy(sim: BattleSimulation, id = 1, cell = { x: 12, y: 6 }): UnitRuntime {
  const unit = {
    id,
    team: BattleTeam.Player1,
    unitId: "dummy",
    stats: stats(),
    path: [cell, cell],
    hp: 5000,
    laneId: 0,
    cell,
    position: { x: cell.x, y: cell.y },
    pathSegmentIndex: 0,
    pathSegmentProgress: 0,
    pathSegmentLengths: [0],
    state: UnitState.Idle,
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
  } as unknown as UnitRuntime;
  sim.units.set(id, unit);
  return unit;
}

function run(sim: BattleSimulation, ticks: number): void {
  for (let t = 0; t < ticks; t++) sim.step(TICK);
}

describe("King tower activation", () => {
  it("starts dormant: a unit in the king's range is not shot while nothing woke it", () => {
    const sim = createSimulation();
    const unit = dummy(sim);
    const king = sim.towers.get("p2_king")!;

    assert.strictEqual(king.activated, false);
    assert.strictEqual(KingTowerRules.isActive(sim.towers.get("p2_princess")!), true);

    run(sim, 60);
    assert.strictEqual(unit.hp, 5000, "a dormant king never fires");
    assert.strictEqual(king.lastAttackTick ?? null, null);
  });

  it("wakes the instant it takes damage (any source) and stays active", () => {
    const sim = createSimulation();
    const unit = dummy(sim);
    const king = sim.towers.get("p2_king")!;

    sim.applyDamageToTower(king, 1); // a spell / arrow / unit hit all land here
    assert.strictEqual(king.activated, true);

    run(sim, 40);
    assert.ok(unit.hp < 5000, "the awake king fires");
    assert.strictEqual(king.activated, true, "stays active");
  });

  it("wakes when one of its princess towers is destroyed", () => {
    const sim = createSimulation();
    const unit = dummy(sim);
    const king = sim.towers.get("p2_king")!;
    const princess = sim.towers.get("p2_princess")!;

    sim.applyDamageToTower(princess, 100);
    assert.strictEqual(king.activated, false, "a damaged princess does not wake the king (CR)");

    sim.applyDamageToTower(princess, princess.hp);
    assert.strictEqual(princess.alive, false);
    assert.strictEqual(king.activated, true);
    assert.strictEqual(sim.towers.get("p1_king")!.activated, false, "only its own team's king");

    run(sim, 40);
    assert.ok(unit.hp < 5000);
  });

  it("honors kingTowerActiveFromStart and activateKingTowerOnPrincessDamage", () => {
    const fromStart = createSimulation({ kingTowerActiveFromStart: true });
    assert.strictEqual(fromStart.towers.get("p2_king")!.activated, true);

    const onPrincessDamage = createSimulation({ activateKingTowerOnPrincessDamage: true });
    onPrincessDamage.applyDamageToTower(onPrincessDamage.towers.get("p2_princess")!, 1);
    assert.strictEqual(onPrincessDamage.towers.get("p2_king")!.activated, true);
  });
});

describe("Crowns (king = 3)", () => {
  const tower = (team: BattleTeam, isKing: boolean, destroyed: boolean) => ({
    team,
    hp: destroyed ? 0 : 100,
    alive: !destroyed,
    config: { isKing },
  });

  it("counts princess = 1, king = 3 (with or without princesses), raw breakdown kept", () => {
    const P2 = BattleTeam.Player2;
    assert.strictEqual(CrownRules.snapshot([tower(P2, false, true)]).player1Crowns, 1);
    assert.strictEqual(
      CrownRules.snapshot([tower(P2, false, true), tower(P2, false, true)]).player1Crowns,
      2,
    );
    const kingOnly = CrownRules.snapshot([tower(P2, true, true), tower(P2, false, false)]);
    assert.strictEqual(kingOnly.player1Crowns, 3);
    assert.strictEqual(kingOnly.player1EnemyPrincessDestroyed, 0);
    assert.strictEqual(kingOnly.player1EnemyKingDestroyed, true);
    const princessAndKing = CrownRules.snapshot([tower(P2, true, true), tower(P2, false, true)]);
    assert.strictEqual(princessAndKing.player1Crowns, 3);
    assert.strictEqual(princessAndKing.player1EnemyPrincessDestroyed, 1);
    assert.strictEqual(princessAndKing.player2Crowns, 0);
  });

  it("the session result flow, trophies and sudden death read the king as 3 crowns", () => {
    const session = Object.create(BattleSession.prototype) as any;
    const towers = new Map<string, unknown>([
      ["p1_king", tower(BattleTeam.Player1, true, false)],
      ["p1_a", tower(BattleTeam.Player1, false, true)],
      ["p2_king", tower(BattleTeam.Player2, true, true)],
    ]);
    session.sim = { towers, elapsedSeconds: 0, getResult: () => ({ winnerTeam: null, reason: "none" }) };
    session.overtimeStartCrowns = { player1Crowns: 0, player2Crowns: 0 };
    session.resultOverride = null;
    session.modeRules = {
      defaultWinnerTrophyDelta: 30,
      defaultLoserTrophyDelta: -30,
      drawTrophyDelta: 0,
      trophyRules: [],
    };

    const outcome = session.getTrophyOutcome({ winnerTeam: BattleTeam.Player1, reason: "king_destroyed" });
    assert.strictEqual(outcome.player1Crowns, 3);
    assert.strictEqual(outcome.player2Crowns, 1);
    assert.strictEqual(outcome.player1ThreeCrownWin, true);
    assert.strictEqual(outcome.kingDestroyedByWinner, true);
    assert.strictEqual(outcome.princessDestroyedByWinner, 0);
    assert.strictEqual(session.decideWinnerBySuddenDeath(), BattleTeam.Player1);
  });
});

describe("King activation replay recording", () => {
  it("writes `ac` on the first tower frame and when the king wakes", () => {
    const capture = new ReplayCapture("m", "s", 20, null, [], 20);
    const king = { id: "p2_king", team: 2, hp: 3000, activated: false, config: { isKing: true } };

    capture.recordSnapshotIfDue(1, [], [king]);
    capture.recordSnapshotIfDue(2, [], [king]);
    king.activated = true;
    capture.recordSnapshotIfDue(3, [], [king]);

    const frames = (capture as any).snapshots as Array<{ w: TowerFrame[] }>;
    assert.strictEqual(frames[0].w[0].ac, 0);
    assert.strictEqual(frames[1].w.length, 0, "unchanged tower is not re-sent");
    assert.strictEqual(frames[2].w[0].ac, 1);
  });
});
