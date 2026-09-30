import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  BattleMapConfig,
  BattleTeam,
  CellKind,
  TowerConfig,
  UnitAbilityStats,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";
import {
  chargePhaseOf,
  dashPhaseOf,
  spiritLeapPhaseOf,
} from "../server/modules/BattleSimulation/Abilities/AbilitySystem.js";
import { parseAbilityStats } from "../server/modules/BattleSimulation/Abilities/AbilityConfigParser.js";
import { toAbilityBroadcast } from "../server/modules/BattleSimulation/Abilities/AbilityEvents.js";

// Deterministic regression sims for Abilities/* (dash, charge, death spawn,
// spirit, death bomb, spawn damage, summon). 14×8 open board, inert towers
// (range 0 / damage 0), 20 TPS fixed step. Hand-placed units use ids >= 100
// so they never collide with the runtime ids the sim allocates for children.

const TICK = 1 / 20;

function createSimulation(): BattleSimulation {
  const width = 14;
  const height = 8;
  const categories = new Uint8Array(width * height).fill(GridCellCategory.Neutral);
  const map: BattleMapConfig = {
    arenaId: "abilities_test",
    width,
    height,
    cells: new Array(width * height).fill(CellKind.Path),
    categories: new Array(width * height).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: new Array(width * height).fill(true),
  };
  const towers: TowerConfig[] = [
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 1 }, false, 0),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 1 }, true, null),
    makeTower("p2_princess", BattleTeam.Player2, { x: 12, y: 1 }, false, 0),
    makeTower("p2_king", BattleTeam.Player2, { x: 13, y: 1 }, true, null),
  ];
  const sim = new BattleSimulation(map, towers, new GridNavMesh(width, height, categories), 600, 20);
  // Children resolve to a sturdy, slow dummy troop.
  sim.abilities.setUnitStatsResolver((unitId, level) =>
    unitId === "child" ? createStats({ level, maxHp: 60, damagePerHit: 0, moveSpeedCellsPerSecond: 0.5 }) : null,
  );
  return sim;
}

function makeTower(
  id: string,
  team: BattleTeam,
  cell: { x: number; y: number },
  isKing: boolean,
  laneId: number | null,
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
    moveSpeedCellsPerSecond: 1,
    attackRangeCells: 1,
    projectileSpeedCellsPerSecond: 0,
    splashRadiusCells: 0,
    aggroRangeCells: 6,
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

/** A dummy that never moves nor deals damage. */
function dummyStats(maxHp = 1000): UnitRuntimeStats {
  return createStats({
    maxHp,
    damagePerHit: 0,
    moveSpeedCellsPerSecond: 0,
    attackRangeCells: 0,
    aggroRangeCells: 0,
  });
}

function addUnit(
  sim: BattleSimulation,
  id: number,
  team: BattleTeam,
  stats: UnitRuntimeStats,
  cell: { x: number; y: number },
  extra: Partial<UnitRuntime> = {},
): UnitRuntime {
  const unit: UnitRuntime = {
    id,
    team,
    unitId: `u${id}`,
    stats,
    path: [cell, cell],
    rawPath: [cell, cell],
    simplifiedPath: [cell, cell],
    hp: stats.maxHp,
    laneId: 0,
    cell: { ...cell },
    pathSegmentIndex: 0,
    pathSegmentProgress: 0,
    pathSegmentLengths: [0],
    state: UnitState.Idle,
    deployDelayRemaining: 0,
    deployEndTick: 0,
    attackCooldownRemaining: 0,
    attackPhase: 0,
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
    lifetimeRemaining: stats.buildingLifetimeSeconds,
    position: { x: cell.x, y: cell.y },
    targetUnitId: null,
    targetTowerId: null,
    lastTargetUnitId: null,
    engageTargetUnitId: null,
    engageTargetTowerId: null,
    lastAttackAtSeconds: null,
    attackCooldownEndAtSeconds: null,
    postAttackRetargetLockUntilSeconds: 0,
    objectiveTowerId: null,
    committedStructureTargetKey: null,
    forceRepath: true,
    moveCarryCells: 0,
    ...extra,
  };
  sim.units.set(id, unit);
  return unit;
}

function withAbilities(stats: UnitRuntimeStats, abilities: UnitAbilityStats): UnitRuntimeStats {
  return { ...stats, abilities };
}

/** Steps `ticks` fixed ticks, collecting every simulation event. */
function run(sim: BattleSimulation, ticks: number, events: { type: string; payload: any; tick: number }[] = []) {
  for (let i = 0; i < ticks; i++) {
    sim.step(TICK);
    for (const e of sim.drainEvents()) events.push({ type: e.type, payload: e.payload, tick: sim.currentTick });
  }
  return events;
}

describe("Abilities", () => {
  it("dash: windup hold, invulnerable leap, lands in front and hits x2", () => {
    const sim = createSimulation();
    const dasher = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(createStats({ damagePerHit: 100, moveSpeedCellsPerSecond: 1 }), {
        dash: {
          minCells: 3,
          maxCells: 6,
          windupSeconds: 0.15,
          durationSeconds: 0.3,
          damageMultiplier: 2,
          cooldownSeconds: 1,
          invulnerableDuringDash: true,
          untargetableDuringDash: true,
        },
      }),
      { x: 3, y: 4 },
      { state: UnitState.Walking, engageTargetUnitId: 102 },
    );
    const target = addUnit(sim, 102, BattleTeam.Player2, dummyStats(1000), { x: 8, y: 4 });

    const events = run(sim, 1);
    assert.ok(events.some((e) => e.type === "unit_dash_start"), "dash should start on the first tick");
    assert.strictEqual(dashPhaseOf(dasher), 1, "windup phase");
    assert.strictEqual(dasher.abilityMotionLock, true);
    assert.deepStrictEqual(dasher.position, { x: 3, y: 4 }, "windup holds in place");

    run(sim, 3, events); // windup = 3 ticks
    assert.strictEqual(dashPhaseOf(dasher), 2, "leap phase");
    assert.ok((dasher.invulnerableRemaining ?? 0) > 0, "leap is invulnerable");
    const hpBefore = dasher.hp;
    sim.applyDamageToUnit(dasher, 500);
    assert.strictEqual(dasher.hp, hpBefore, "i-frames block damage during the leap");

    run(sim, 8, events);
    assert.strictEqual(dashPhaseOf(dasher), 0, "dash ended");
    assert.deepStrictEqual(dasher.cell, { x: 7, y: 4 }, "lands in front of the target");
    const hit = events.find((e) => e.type === "unit_dash_hit");
    assert.ok(hit, "arrival hit event");
    assert.strictEqual(hit!.payload.damage, 200);
    assert.ok(target.hp <= 800, "target took the x2 arrival hit");
    assert.strictEqual(dasher.invulnerableRemaining ?? 0, 0, "i-frames cleared on arrival");
  });

  it("dash: a stun during the windup cancels it with no arrival hit", () => {
    const sim = createSimulation();
    const dasher = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(createStats(), {
        dash: {
          minCells: 3,
          maxCells: 6,
          windupSeconds: 0.5,
          durationSeconds: 0.3,
          damageMultiplier: 2,
          cooldownSeconds: 5,
          invulnerableDuringDash: true,
          untargetableDuringDash: true,
        },
      }),
      { x: 3, y: 4 },
      { state: UnitState.Walking, engageTargetUnitId: 102 },
    );
    addUnit(sim, 102, BattleTeam.Player2, dummyStats(1000), { x: 8, y: 4 });

    const events = run(sim, 2);
    assert.strictEqual(dashPhaseOf(dasher), 1);
    (sim as any).applyStun(dasher, 1);
    assert.strictEqual(dashPhaseOf(dasher), 0, "stun cancels the windup");
    run(sim, 20, events);
    assert.ok(!events.some((e) => e.type === "unit_dash_hit"), "no arrival hit after a cancel");
  });

  it("charge: ramps after walking and doubles the next melee hit", () => {
    const sim = createSimulation();
    const charger = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(
        createStats({ damagePerHit: 100, moveSpeedCellsPerSecond: 2, aggroRangeCells: 12 }),
        { charge: { afterCells: 2, speedMultiplier: 2, damageMultiplier: 2 } },
      ),
      { x: 2, y: 4 },
      { state: UnitState.Walking, engageTargetUnitId: 102 },
    );
    const target = addUnit(sim, 102, BattleTeam.Player2, dummyStats(5000), { x: 10, y: 4 });

    const events: { type: string; payload: any; tick: number }[] = [];
    let sawCharging = false;
    for (let i = 0; i < 200 && target.hp === 5000; i++) {
      run(sim, 1, events);
      if (chargePhaseOf(charger) === 1) sawCharging = true;
    }
    assert.ok(sawCharging, "charge phase replicated while charging");
    assert.strictEqual(target.hp, 4800, "first hit is the x2 charge hit");
    assert.ok(events.some((e) => e.type === "unit_charge_hit" && e.payload.damage === 200));
    assert.strictEqual(chargePhaseOf(charger), 0, "the hit consumed the charge");
  });

  it("death spawn: children appear around the body, troops and buildings", () => {
    const sim = createSimulation();
    const golem = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(dummyStats(500), {
        deathSpawn: { spawnedUnitId: "child", count: 2, spawnedLevel: 0, spawnProtectionSeconds: 0.5 },
      }),
      { x: 6, y: 5 },
    );
    const hut = addUnit(
      sim,
      102,
      BattleTeam.Player1,
      withAbilities(
        createStats({ isBuilding: true, archetype: "Building", movement: "Static", moveSpeedCellsPerSecond: 0, buildingLifetimeSeconds: 0.1, damagePerHit: 0 }),
        { deathSpawn: { spawnedUnitId: "child", count: 3, spawnedLevel: 0, spawnProtectionSeconds: 0 } },
      ),
      { x: 9, y: 6 },
    );

    golem.hp = 0;
    const events = run(sim, 4);
    const spawns = events.filter((e) => e.type === "unit_death_spawn");
    assert.strictEqual(spawns.length, 2, "one death-spawn event per dying unit");
    const children = [...sim.units.values()].filter((u) => u.unitId === "child");
    assert.strictEqual(children.length, 5);
    for (const c of children) assert.strictEqual(c.team, BattleTeam.Player1);
    const golemKids = children.filter((c) => Math.abs(c.cell.x - 6) + Math.abs(c.cell.y - 5) <= 3);
    assert.ok(golemKids.length >= 2, "golem children spawn next to its body");
    assert.ok(hut.state === UnitState.Dead || !sim.units.has(hut.id), "lifetime building died");
  });

  it("spirit (Ice): leaps committed, explodes on the victim, freezes, dies", () => {
    const build = () => {
      const sim = createSimulation();
      const spirit = addUnit(
        sim,
        101,
        BattleTeam.Player1,
        withAbilities(createStats({ damagePerHit: 100, moveSpeedCellsPerSecond: 3, maxHp: 50 }), {
          spirit: {
            effectType: "Ice",
            triggerRangeCells: 2.5,
            aoeRadiusCells: 1.5,
            impactDamageMultiplier: 1,
            leapSeconds: 0.2,
            burnDps: 0,
            burnDurationSeconds: 0,
            freezeDurationSeconds: 1,
            healPerSecond: 0,
            healDurationSeconds: 0,
          },
        }),
        { x: 3, y: 4 },
        { state: UnitState.Walking, engageTargetUnitId: 102 },
      );
      const victim = addUnit(sim, 102, BattleTeam.Player2, dummyStats(1000), { x: 7, y: 4 });
      const bystander = addUnit(sim, 103, BattleTeam.Player2, dummyStats(1000), { x: 7, y: 5 });
      const far = addUnit(sim, 104, BattleTeam.Player2, dummyStats(1000), { x: 11, y: 7 });
      return { sim, spirit, victim, bystander, far };
    };

    const a = build();
    const events: { type: string; payload: any; tick: number }[] = [];
    let sawLeap = false;
    for (let i = 0; i < 120 && a.spirit.hp > 0; i++) {
      run(a.sim, 1, events);
      if (spiritLeapPhaseOf(a.spirit) === 1) sawLeap = true;
    }
    assert.ok(sawLeap, "leap phase replicated");
    assert.ok(events.some((e) => e.type === "spirit_explode"), "explosion event");
    assert.ok(
      !events.some((e) => e.type === "unit_attack_start" && e.payload.unitRuntimeId === 101),
      "the spirit never swings normally",
    );
    assert.strictEqual(a.spirit.hp, 0, "self-destructs");
    assert.strictEqual(a.victim.hp, 900);
    assert.strictEqual(a.bystander.hp, 900);
    assert.strictEqual(a.far.hp, 1000);
    assert.ok((a.victim.stunRemaining ?? 0) > 0, "victim frozen");

    // Determinism: the same scenario replays to the same event stream.
    const b = build();
    const eventsB: { type: string; payload: any; tick: number }[] = [];
    for (let i = 0; i < 120 && b.spirit.hp > 0; i++) run(b.sim, 1, eventsB);
    assert.deepStrictEqual(
      eventsB.map((e) => [e.tick, e.type]),
      events.map((e) => [e.tick, e.type]),
    );
  });

  it("spirit (Fire / Heal): burn ticks after the blast, heal restores allies", () => {
    const spiritStats = (effectType: "Fire" | "Heal") =>
      withAbilities(createStats({ damagePerHit: 100, moveSpeedCellsPerSecond: 3, maxHp: 50 }), {
        spirit: {
          effectType,
          triggerRangeCells: 2.5,
          aoeRadiusCells: 1.5,
          impactDamageMultiplier: 1,
          leapSeconds: 0.2,
          burnDps: 40,
          burnDurationSeconds: 1,
          freezeDurationSeconds: 0,
          healPerSecond: 100,
          healDurationSeconds: 1,
        },
      });

    const sim = createSimulation();
    const fire = addUnit(sim, 101, BattleTeam.Player1, spiritStats("Fire"), { x: 3, y: 4 }, {
      state: UnitState.Walking,
      engageTargetUnitId: 102,
    });
    const victim = addUnit(sim, 102, BattleTeam.Player2, dummyStats(1000), { x: 7, y: 4 });
    for (let i = 0; i < 120 && fire.hp > 0; i++) run(sim, 1);
    assert.strictEqual(victim.hp, 900, "impact damage");
    run(sim, 30);
    assert.ok(Math.abs(victim.hp - 860) < 0.01, `burn 40 dps × 1 s (hp=${victim.hp})`);

    const sim2 = createSimulation();
    const heal = addUnit(sim2, 101, BattleTeam.Player1, spiritStats("Heal"), { x: 3, y: 4 }, {
      state: UnitState.Walking,
      engageTargetUnitId: 102,
    });
    addUnit(sim2, 102, BattleTeam.Player2, dummyStats(1000), { x: 7, y: 4 });
    const ally = addUnit(sim2, 103, BattleTeam.Player1, dummyStats(1000), { x: 7, y: 5 }, { hp: 500 });
    for (let i = 0; i < 120 && heal.hp > 0; i++) run(sim2, 1);
    run(sim2, 30);
    assert.ok(Math.abs(ally.hp - 600) < 0.01, `heal 100 hps × 1 s (hp=${ally.hp})`);
  });

  it("death bomb: drops on death, explodes after the exact fuse", () => {
    const sim = createSimulation();
    const carrier = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(createStats({ damagePerHit: 100, moveSpeedCellsPerSecond: 0, attackRangeCells: 0 }), {
        deathBomb: { delaySeconds: 1, radiusCells: 1.5, damageMultiplier: 1, knockbackCells: 0 },
      }),
      { x: 5, y: 4 },
    );
    const near = addUnit(sim, 102, BattleTeam.Player2, dummyStats(1000), { x: 6, y: 4 });
    const far = addUnit(sim, 103, BattleTeam.Player2, dummyStats(1000), { x: 9, y: 4 });

    carrier.hp = 0;
    const events = run(sim, 30);
    const drop = events.find((e) => e.type === "death_bomb_drop");
    const boom = events.find((e) => e.type === "death_bomb_explode");
    assert.ok(drop && boom, "drop + explode events");
    assert.strictEqual(boom!.tick - drop!.tick, 20, "fuse = 1 s = 20 ticks");
    assert.strictEqual(near.hp, 900);
    assert.strictEqual(far.hp, 1000);
    assert.ok(!sim.units.has(carrier.id), "the corpse is gone before the blast");
  });

  it("spawn damage: one zap + stun the tick the deploy ends", () => {
    const sim = createSimulation();
    addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(createStats({ damagePerHit: 100, attackRangeCells: 0, aggroRangeCells: 0 }), {
        spawnDamage: { radiusCells: 2, damageMultiplier: 1, stunSeconds: 0.5, towerDamagePercent: 100 },
      }),
      { x: 5, y: 4 },
      { state: UnitState.Deploying, deployEndTick: 10, deployDelayRemaining: 0.5 },
    );
    const enemy = addUnit(sim, 102, BattleTeam.Player2, dummyStats(1000), { x: 6, y: 4 });

    const events = run(sim, 9);
    assert.strictEqual(enemy.hp, 1000, "no zap while deploying");
    run(sim, 3, events);
    const zaps = events.filter((e) => e.type === "unit_spawn_zap");
    assert.strictEqual(zaps.length, 1, "fires exactly once");
    assert.strictEqual(zaps[0].tick, 10);
    assert.strictEqual(enemy.hp, 900);
    assert.ok((enemy.stunRemaining ?? 0) > 0, "stunned");
  });

  it("summon: waves on an integer-tick timer, paused by stun; legacy spawner buildings too", () => {
    const sim = createSimulation();
    const witch = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(dummyStats(1000), {
        summon: {
          spawnedUnitId: "child",
          count: 3,
          intervalSeconds: 1,
          firstIntervalSeconds: 0.5,
          spawnedLevel: 0,
          spawnProtectionSeconds: 0,
        },
      }),
      { x: 5, y: 5 },
    );
    addUnit(
      sim,
      102,
      BattleTeam.Player1,
      createStats({
        isBuilding: true,
        archetype: "Building",
        movement: "Static",
        moveSpeedCellsPerSecond: 0,
        damagePerHit: 0,
        isSpawner: true,
        spawnedUnitId: "child",
        spawnInterval: 0.5,
      }),
      { x: 9, y: 6 },
    );

    const events = run(sim, 10);
    const waves = () => events.filter((e) => e.type === "unit_summon" && e.payload.unitRuntimeId === 101);
    assert.strictEqual(waves().length, 1, "first wave after firstIntervalSeconds");
    assert.strictEqual(waves()[0].payload.count, 3);
    assert.ok(events.some((e) => e.type === "unit_summon" && e.payload.unitRuntimeId === 102), "spawner building spawns");

    (sim as any).applyStun(witch, 0.5); // 10 ticks of pause
    run(sim, 20, events);
    assert.strictEqual(waves().length, 1, "stun pauses the timer");
    run(sim, 10, events);
    assert.strictEqual(waves().length, 2, "resumes after the stun");
  });

  it("config parser + broadcast: missing blocks stay off, payload is flat", () => {
    assert.strictEqual(parseAbilityStats(null), null);
    assert.strictEqual(parseAbilityStats({ deathSpawn: { spawnedUnitId: "", count: 2, spawnedLevel: 0, spawnProtectionSeconds: 0 } }), null);
    const parsed = parseAbilityStats({ dash: {} as any });
    assert.ok(parsed?.dash && parsed.dash.minCells === 3.5 && parsed.dash.invulnerableDuringDash === true);

    const flat = toAbilityBroadcast("spirit_explode", { unitRuntimeId: 4, cellX: 2.7, effectType: "Ice" });
    assert.strictEqual(flat.type, "spirit_explode");
    assert.strictEqual(flat.cellX, 2);
    assert.strictEqual(flat.targetUnitId, -1);
    assert.strictEqual(flat.spawnedUnitId, "");
  });
});
