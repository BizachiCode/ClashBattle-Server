import assert from "assert";
import { BattleSession } from "../server/modules/BattleSimulation/Session/BattleSession.js";
import { BattleTeam } from "../server/modules/BattleSimulation/Session/BattleTypes.js";

type TestTower = { team: BattleTeam; hp: number; maxHp: number; isKing?: boolean };

/**
 * Builds a BattleSession shell that exposes only what the result-flow and
 * tie-break paths touch (modeRules + sim.towers + sim clock). Avoids standing
 * up a full simulation for what are pure decision functions.
 */
function makeSession(
  towers: TestTower[],
  modeRules: Record<string, unknown> = {},
  simState: Record<string, unknown> = {},
) {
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
    ...simState,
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
    ...modeRules,
  };

  return session;
}

/** Destroys a tower in a session built by makeSession. */
function destroyTower(session: any, index: number): void {
  const tower = session.sim.towers.get(`tower_${index}`);
  tower.hp = 0;
  tower.alive = false;
}

/** Untouched king + two princess towers per side. */
function fullHealthTowers(): TestTower[] {
  return [
    { team: BattleTeam.Player1, hp: 4000, maxHp: 4000, isKing: true },
    { team: BattleTeam.Player1, hp: 2500, maxHp: 2500 },
    { team: BattleTeam.Player1, hp: 2500, maxHp: 2500 },
    { team: BattleTeam.Player2, hp: 4000, maxHp: 4000, isKing: true },
    { team: BattleTeam.Player2, hp: 2500, maxHp: 2500 },
    { team: BattleTeam.Player2, hp: 2500, maxHp: 2500 },
  ];
}

describe("BattleSession timeout tie-break", () => {
  it("compares remaining tower HP as a FRACTION, not as absolute HP", () => {
    // Player1 fields bigger towers chipped down to 60%; Player2 fields smaller
    // towers still at 80%. Absolute HP favors Player1 (10768 vs 9806) purely
    // because their pool is bigger; the fraction correctly favors Player2.
    const session = makeSession([
      { team: BattleTeam.Player1, hp: 8281 * 0.6, maxHp: 8281, isKing: true },
      { team: BattleTeam.Player1, hp: 4833 * 0.6, maxHp: 4833 },
      { team: BattleTeam.Player1, hp: 4833 * 0.6, maxHp: 4833 },
      { team: BattleTeam.Player2, hp: 5656 * 0.8, maxHp: 5656, isKing: true },
      { team: BattleTeam.Player2, hp: 3301 * 0.8, maxHp: 3301 },
      { team: BattleTeam.Player2, hp: 3301 * 0.8, maxHp: 3301 },
    ]);

    const result = session.resolveTimeoutResult("time_out");
    assert.strictEqual(result.winnerTeam, BattleTeam.Player2);
    assert.strictEqual(result.reason, "time_out");
  });

  it("falls back to whoever pushed a single enemy tower closest to death", () => {
    // Identical totals (2700/3000 = 90% each), different distribution.
    // Player2 got an enemy tower down to 70%; Player1 only reached 85%.
    const session = makeSession([
      { team: BattleTeam.Player1, hp: 1000, maxHp: 1000, isKing: true },
      { team: BattleTeam.Player1, hp: 700, maxHp: 1000 },
      { team: BattleTeam.Player1, hp: 1000, maxHp: 1000 },
      { team: BattleTeam.Player2, hp: 1000, maxHp: 1000, isKing: true },
      { team: BattleTeam.Player2, hp: 850, maxHp: 1000 },
      { team: BattleTeam.Player2, hp: 850, maxHp: 1000 },
    ]);

    assert.strictEqual(session.decideWinnerByTowerHp(), null, "totals must tie");
    assert.strictEqual(
      session.resolveTimeoutResult("time_out").winnerTeam,
      BattleTeam.Player2,
    );
  });

  it("returns a real draw on a perfectly even match instead of favoring Player1", () => {
    // Nobody chipped anything all match. This used to hand Player1 the win
    // (the removed allowDraws flag): a standing bias in every bot match,
    // where the human is always Player1.
    const session = makeSession(fullHealthTowers());
    const result = session.resolveTimeoutResult("time_out");
    assert.strictEqual(result.winnerTeam, null);
    assert.strictEqual(result.reason, "time_out");
  });

  it("ends a tied overtime on the fraction tie-break when the clock runs out", () => {
    const session = makeSession(
      [
        { team: BattleTeam.Player1, hp: 4000, maxHp: 4000, isKing: true },
        { team: BattleTeam.Player1, hp: 2500, maxHp: 2500 },
        { team: BattleTeam.Player1, hp: 2500, maxHp: 2500 },
        { team: BattleTeam.Player2, hp: 4000, maxHp: 4000, isKing: true },
        { team: BattleTeam.Player2, hp: 2000, maxHp: 2500 },
        { team: BattleTeam.Player2, hp: 2500, maxHp: 2500 },
      ],
      {},
      { elapsedSeconds: 240 }, // regular 180 + overtime 60
    );
    session.overtimeStarted = true;

    session.updateResultFlow();

    assert.strictEqual(session.resultOverride?.winnerTeam, BattleTeam.Player1);
    assert.strictEqual(session.resultOverride?.reason, "time_out");
  });
});

describe("BattleSession sudden death", () => {
  it("enters overtime on tied crowns, then ends it on the first crown taken", () => {
    const session = makeSession(fullHealthTowers(), {}, { elapsedSeconds: 180 });

    session.updateResultFlow();
    assert.strictEqual(session.overtimeStarted, true, "tied crowns enter overtime");
    assert.strictEqual(session.resultOverride, null);

    // Mid-overtime, well before the 240s hard limit: Player2 takes a princess.
    session.sim.elapsedSeconds = 200;
    destroyTower(session, 1);
    session.updateResultFlow();

    assert.strictEqual(session.resultOverride?.winnerTeam, BattleTeam.Player2);
    assert.strictEqual(session.resultOverride?.reason, "sudden_death");
  });

  it("keeps playing overtime while crowns stay level", () => {
    const session = makeSession(fullHealthTowers(), {}, { elapsedSeconds: 180 });
    session.updateResultFlow();

    // One crown each in the same tick: still level, overtime goes on.
    session.sim.elapsedSeconds = 200;
    destroyTower(session, 1);
    destroyTower(session, 4);
    session.updateResultFlow();

    assert.strictEqual(session.resultOverride, null);
  });

  it("does not trigger when the mode disables sudden death", () => {
    const session = makeSession(
      fullHealthTowers(),
      { suddenDeathInOvertime: false },
      { elapsedSeconds: 180 },
    );
    session.updateResultFlow();

    session.sim.elapsedSeconds = 200;
    destroyTower(session, 4);
    session.updateResultFlow();

    assert.strictEqual(session.resultOverride, null);
  });

  it("counts only crowns taken during overtime when overtime starts with a lead", () => {
    // decideWinnerByCrownsAtTimeout off: a 1-0 lead at 180s still goes to
    // overtime, and must not end it on the very first overtime tick.
    const session = makeSession(
      fullHealthTowers(),
      { decideWinnerByCrownsAtTimeout: false },
      { elapsedSeconds: 180 },
    );
    destroyTower(session, 4); // Player1 leads 1-0 going into overtime.

    session.updateResultFlow();
    assert.strictEqual(session.overtimeStarted, true);
    assert.strictEqual(session.resultOverride, null, "the lead alone must not end overtime");

    // Player2 takes the first crown of overtime and wins it.
    session.sim.elapsedSeconds = 200;
    destroyTower(session, 1);
    session.updateResultFlow();

    assert.strictEqual(session.resultOverride?.winnerTeam, BattleTeam.Player2);
    assert.strictEqual(session.resultOverride?.reason, "sudden_death");
  });
});
