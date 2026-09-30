import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  BattleMapConfig,
  BattleTeam,
  CellKind,
  HiddenBuildingPhase,
  TowerConfig,
  UnitBuildingRules,
  UnitRuntime,
  UnitRuntimeStats,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";
import { parseBuildingRules } from "../server/modules/BattleSimulation/Buildings/BuildingConfigParser.js";
import { BuildingPlacementRules } from "../server/modules/BattleSimulation/Buildings/BuildingPlacementRules.js";
import {
  aimCellOf,
  getFootprintCells,
} from "../server/modules/BattleSimulation/Buildings/BuildingFootprint.js";
import {
  hiddenPhaseOf,
  infernoStageOf,
} from "../server/modules/BattleSimulation/Buildings/BuildingSystems.js";

// Deterministic regression sims for Buildings/* (static targeting, beam +
// inferno ramp, footprint, lifetime decay, hidden pop-up, placement, dead
// zone, elixir collector). 16×10 open board, 20 TPS fixed step. Towers are
// inert (range 0) unless a test builds its own.

const TICK = 1 / 20;
const W = 16;
const H = 10;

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

function createSimulation(extraTowers: TowerConfig[] = []): BattleSimulation {
  const categories = new Uint8Array(W * H).fill(GridCellCategory.Neutral);
  const map: BattleMapConfig = {
    arenaId: "buildings_test",
    width: W,
    height: H,
    cells: new Array(W * H).fill(CellKind.Path),
    categories: new Array(W * H).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: new Array(W * H).fill(true),
  };
  const towers: TowerConfig[] = [
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 0 }, false),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 0 }, true),
    makeTower("p2_king", BattleTeam.Player2, { x: 15, y: 0 }, true),
    ...(extraTowers.length > 0
      ? extraTowers
      : [makeTower("p2_princess", BattleTeam.Player2, { x: 14, y: 0 }, false)]),
  ];
  const sim = new BattleSimulation(map, towers, new GridNavMesh(W, H, categories), 600, 20);
  sim.abilities.setUnitStatsResolver((unitId, level) =>
    unitId === "child" ? troopStats({ level, maxHp: 60, damagePerHit: 0 }) : null,
  );
  return sim;
}

function baseStats(overrides: Partial<UnitRuntimeStats>): UnitRuntimeStats {
  return {
    level: 1,
    maxHp: 1000,
    damagePerHit: 100,
    attackCooldownSeconds: 1,
    spawnCount: 1,
    moveSpeedCellsPerSecond: 0,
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
    archetype: "Troop",
    movement: "Ground",
    targeting: "GroundAndAir",
    preferredTarget: "Any",
    attackStyle: "MeleeInstant",
    damagePattern: "SingleTarget",
    ...overrides,
  };
}

/** A stationary troop (speed 0): it never walks, so it fights in place. */
function troopStats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return baseStats({ damagePerHit: 0, ...overrides });
}

function buildingStats(
  rules: Partial<UnitBuildingRules> | null,
  overrides: Partial<UnitRuntimeStats> = {},
): UnitRuntimeStats {
  return baseStats({
    isBuilding: true,
    archetype: "Building",
    movement: "Static",
    buildingLifetimeSeconds: 60,
    buildingRules: rules
      ? {
          footprintWidth: 1,
          footprintHeight: 1,
          decayHpOverLifetime: false,
          minAttackRangeCells: 0,
          ...rules,
        }
      : null,
    ...overrides,
  });
}

function spawn(
  sim: BattleSimulation,
  team: BattleTeam,
  stats: UnitRuntimeStats,
  cell: { x: number; y: number },
  deployDelaySeconds = 0,
): UnitRuntime {
  const unit = sim.spawnUnit({
    team,
    unitId: stats.isBuilding ? "building" : "troop",
    stats,
    deployDelaySeconds,
    spawnCell: cell,
  });
  assert.ok(unit, "spawn should succeed");
  return unit!;
}

function run(sim: BattleSimulation, ticks: number, events: { type: string; payload: any; tick: number }[] = []) {
  for (let i = 0; i < ticks; i++) {
    sim.step(TICK);
    for (const e of sim.drainEvents()) events.push({ type: e.type, payload: e.payload, tick: sim.currentTick });
  }
  return events;
}

describe("Buildings", () => {
  it("static building acquires a target in range and shoots it (server gap fix)", () => {
    const sim = createSimulation();
    const cannon = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats(null, {
        isRanged: true,
        attackStyle: "Projectile",
        attackRangeCells: 5,
        projectileSpeedCellsPerSecond: 20,
        damagePerHit: 100,
      }),
      { x: 4, y: 5 },
    );
    const enemy = spawn(sim, BattleTeam.Player2, troopStats({ maxHp: 1000 }), { x: 7, y: 5 });

    const events = run(sim, 60);
    assert.strictEqual(cannon.targetUnitId, enemy.id, "cannon locked on the troop in range");
    assert.ok(events.some((e) => e.type === "projectile_spawned"), "projectile shot");
    assert.ok(enemy.hp < 1000, "troop took damage");
  });

  it("damage-less building (spawner / collector) never targets", () => {
    const sim = createSimulation();
    const hut = spawn(sim, BattleTeam.Player1, buildingStats(null, { damagePerHit: 0, attackRangeCells: 5 }), { x: 4, y: 5 });
    spawn(sim, BattleTeam.Player2, troopStats(), { x: 5, y: 5 });
    const events = run(sim, 40);
    assert.strictEqual(hut.targetUnitId, null);
    assert.ok(!events.some((e) => e.type === "unit_attack_start" && e.payload.unitRuntimeId === hut.id));
  });

  it("beam is hitscan and the inferno ramp escalates; a stun resets it", () => {
    const sim = createSimulation();
    const inferno = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats(
        {
          inferno: {
            stages: [
              { afterSeconds: 0, damageMultiplier: 1 },
              { afterSeconds: 1, damageMultiplier: 3 },
              { afterSeconds: 2, damageMultiplier: 10 },
            ],
            resetOnStun: true,
            resetGraceSeconds: 0,
          },
        },
        {
          isRanged: true,
          attackStyle: "Beam",
          attackRangeCells: 5,
          attackCooldownSeconds: 0.4,
          damagePerHit: 10,
        },
      ),
      { x: 4, y: 5 },
    );
    const tank = spawn(sim, BattleTeam.Player2, troopStats({ maxHp: 100000 }), { x: 6, y: 5 });

    const events = run(sim, 70); // 3.5 s
    assert.ok(!events.some((e) => e.type === "projectile_spawned"), "a beam never flies a projectile");
    const hits = events.filter((e) => e.type === "combat_hit" && e.payload.unitRuntimeId === tank.id);
    assert.ok(hits.length >= 5, "several beam ticks landed");
    const damages = hits.map((h) => h.payload.damage as number);
    assert.strictEqual(damages[0], 10, "opening stage x1");
    assert.ok(damages.includes(30), "second stage x3");
    assert.strictEqual(damages[damages.length - 1], 100, "third stage x10");
    assert.strictEqual(infernoStageOf(inferno), 2);

    (sim as any).applyStun(inferno, 0.5);
    assert.strictEqual(infernoStageOf(inferno), 0, "stun wipes the charge at once");
  });

  it("2x2 footprint: centered body, blocks 4 cells, melee on the far side and towers hit the nearest cell", () => {
    const sim = createSimulation([
      makeTower("p2_princess", BattleTeam.Player2, { x: 9, y: 4 }, false, {
        rangeCells: 3,
        damagePerShot: 50,
      }),
    ]);
    const wall = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats({ footprintWidth: 2, footprintHeight: 2 }, { damagePerHit: 0, maxHp: 5000 }),
      { x: 5, y: 4 },
    );
    assert.deepStrictEqual(wall.cell, { x: 5, y: 4 }, "anchor kept");
    assert.deepStrictEqual(wall.position, { x: 5.5, y: 4.5 }, "body centered on the footprint");
    assert.deepStrictEqual(
      wall.footprintCells,
      [
        { x: 5, y: 4 },
        { x: 6, y: 4 },
        { x: 5, y: 5 },
        { x: 6, y: 5 },
      ],
    );
    assert.deepStrictEqual(aimCellOf(wall, { x: 7, y: 5 }), { x: 6, y: 5 }, "nearest footprint cell");

    // The tower at (9,4) with range 3 only reaches the footprint cell (6,4):
    // both the anchor (4 cells) and the body center (~3.54) are out of range.
    run(sim, 30);
    assert.ok(wall.hp < 5000, `the tower hits the nearest footprint cell (hp=${wall.hp})`);
    const hpAfterTower = wall.hp;

    // Melee attacker coming from the FAR side (+x): it must engage next to the
    // nearest footprint cell (x = 6), two cells away from the anchor.
    const knight = spawn(
      sim,
      BattleTeam.Player2,
      troopStats({
        damagePerHit: 50,
        attackRangeCells: 1,
        targeting: "GroundOnly",
        moveSpeedCellsPerSecond: 1,
        preferredTarget: "BuildingOnly",
      }),
      { x: 9, y: 6 },
    );

    const events = run(sim, 120);
    assert.ok(knight.targetUnitId === wall.id, "melee locked on the building through its nearest cell");
    assert.ok(
      events.some(
        (e) => e.type === "combat_hit" && e.payload.unitRuntimeId === wall.id && e.payload.attackerRuntimeId === knight.id,
      ),
      "the knight's swings land on the building",
    );
    assert.ok(wall.hp < hpAfterTower);
    assert.ok(
      !wall.footprintCells!.some((c) => c.x === knight.cell.x && c.y === knight.cell.y),
      `the knight stands outside the footprint (${knight.cell.x},${knight.cell.y})`,
    );

    const occupied = (sim as any).movementSimulator.isCellOccupiedByOther({ x: 6, y: 5 }, -1, false);
    assert.strictEqual(occupied, true, "every footprint cell blocks ground pathing");
  });

  it("lifetime decay drains HP linearly without combat hits and ends at the lifetime", () => {
    const sim = createSimulation();
    const tomb = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats({ decayHpOverLifetime: true }, { maxHp: 1000, damagePerHit: 0, buildingLifetimeSeconds: 10 }),
      { x: 4, y: 5 },
    );

    const events = run(sim, 100); // 5 s
    assert.ok(Math.abs(tomb.hp - 500) < 1, `half the HP after half the lifetime (hp=${tomb.hp})`);
    assert.ok(
      !events.some((e) => e.type === "combat_hit" && e.payload.unitRuntimeId === tomb.id),
      "decay never reaches the combat_hits channel",
    );

    run(sim, 101, events);
    const died = events.find((e) => e.type === "unit_died" && e.payload.unitRuntimeId === tomb.id);
    assert.ok(died, "died at the end of its lifetime");
    assert.strictEqual(died!.payload.cause, "other");
  });

  it("hidden building: underground and immune until an enemy comes, then rises, shoots and sinks again", () => {
    const sim = createSimulation([
      // An enemy crown tower covering the Tesla: it must never hit a hidden body.
      makeTower("p2_princess", BattleTeam.Player2, { x: 8, y: 5 }, false, { rangeCells: 6, damagePerShot: 50 }),
    ]);
    const tesla = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats(
        {
          hidden: { revealRangeCells: 0, popupSeconds: 0.4, sinkSeconds: 0.4, hideDelaySeconds: 0.6 },
        },
        { isRanged: true, attackStyle: "Beam", attackRangeCells: 4, attackCooldownSeconds: 0.5, damagePerHit: 40, maxHp: 1000 },
      ),
      { x: 4, y: 5 },
      0.05,
    );

    run(sim, 10);
    assert.strictEqual(hiddenPhaseOf(tesla), HiddenBuildingPhase.Hidden, "hidden with no enemy around");
    assert.strictEqual(tesla.hp, 1000, "the crown tower cannot touch a hidden body");
    sim.applyDamageToUnit(tesla, 300, { kind: "spell" });
    assert.strictEqual(tesla.hp, 1000, "immune to spells while hidden");

    const enemy = spawn(sim, BattleTeam.Player2, troopStats({ maxHp: 5000 }), { x: 7, y: 5 });
    run(sim, 1);
    assert.strictEqual(hiddenPhaseOf(tesla), HiddenBuildingPhase.Rising, "pops up when an enemy is in range");
    assert.strictEqual(tesla.untargetableRemaining ?? 0, 0, "targetable while rising");

    run(sim, 30);
    assert.strictEqual(hiddenPhaseOf(tesla), HiddenBuildingPhase.Surfaced);
    assert.ok(enemy.hp < 5000, "shoots once surfaced");

    enemy.hp = 0; // the threat is gone
    run(sim, 14); // hide delay (12 ticks) + sink start
    assert.ok(
      hiddenPhaseOf(tesla) === HiddenBuildingPhase.Sinking || hiddenPhaseOf(tesla) === HiddenBuildingPhase.Hidden,
      "starts sinking after the hide delay",
    );
    run(sim, 12);
    assert.strictEqual(hiddenPhaseOf(tesla), HiddenBuildingPhase.Hidden, "back underground");
    assert.ok((tesla.untargetableRemaining ?? 0) > 0 && (tesla.invulnerableRemaining ?? 0) > 0);
  });

  it("dead zone: a Mortar-style building ignores targets inside its minimum range", () => {
    const sim = createSimulation();
    const mortar = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats(
        { minAttackRangeCells: 3 },
        { isRanged: true, attackStyle: "Projectile", attackRangeCells: 8, projectileSpeedCellsPerSecond: 20 },
      ),
      { x: 4, y: 5 },
    );
    const close = spawn(sim, BattleTeam.Player2, troopStats(), { x: 6, y: 5 });
    run(sim, 20);
    assert.notStrictEqual(mortar.targetUnitId, close.id, "blind spot: too close to be hit");

    const far = spawn(sim, BattleTeam.Player2, troopStats(), { x: 9, y: 5 });
    run(sim, 20);
    assert.strictEqual(mortar.targetUnitId, far.id, "targets outside the blind spot");
  });

  it("elixir collector pays its owner through the session host", () => {
    const sim = createSimulation();
    const granted: { team: BattleTeam; amount: number }[] = [];
    sim.buildings.setElixirHost((team, amount) => {
      granted.push({ team, amount });
      return amount;
    });
    spawn(
      sim,
      BattleTeam.Player1,
      buildingStats({ elixirCollector: { intervalSeconds: 1, firstIntervalSeconds: 0, amount: 1 } }, { damagePerHit: 0 }),
      { x: 4, y: 5 },
    );
    const events = run(sim, 62); // 3.1 s
    assert.strictEqual(granted.length, 3, "one payout per second");
    assert.ok(granted.every((g) => g.team === BattleTeam.Player1 && g.amount === 1));
    assert.strictEqual(events.filter((e) => e.type === "building_elixir").length, 3);
  });

  it("death spawn ring hugs a 2x2 footprint", () => {
    const sim = createSimulation();
    const hut = spawn(
      sim,
      BattleTeam.Player1,
      buildingStats(
        { footprintWidth: 2, footprintHeight: 2 },
        {
          damagePerHit: 0,
          abilities: { deathSpawn: { spawnedUnitId: "child", count: 2, spawnedLevel: 0, spawnProtectionSeconds: 0 } },
        },
      ),
      { x: 6, y: 4 },
    );
    hut.hp = 0;
    run(sim, 2);
    const footprint = new Set(getFootprintCells({ x: 6, y: 4 }, 2, 2, W, H).map((c) => `${c.x},${c.y}`));
    const children = [...sim.units.values()].filter((u) => u.unitId === "child");
    assert.strictEqual(children.length, 2);
    for (const child of children) {
      assert.ok(!footprint.has(`${child.cell.x},${child.cell.y}`), `child outside the footprint (${child.cell.x},${child.cell.y})`);
    }
  });

  it("placement: every footprint cell must be legal for the team", () => {
    const width = 8;
    const height = 8;
    const categories = new Array(width * height).fill(GridCellCategory.TeamABase);
    for (let x = 0; x < width; x++) categories[4 * width + x] = GridCellCategory.Blocked; // river row
    const map: BattleMapConfig = {
      arenaId: "placement",
      width,
      height,
      cells: new Array(width * height).fill(CellKind.Path),
      categories,
      lanes: [],
    };
    const unlock = { teamALeftDestroyed: false, teamARightDestroyed: false, teamBLeftDestroyed: false, teamBRightDestroyed: false };
    assert.strictEqual(BuildingPlacementRules.validate(map, BattleTeam.Player1, { x: 2, y: 2 }, 2, 2, unlock), "ok");
    assert.strictEqual(BuildingPlacementRules.validate(map, BattleTeam.Player1, { x: 2, y: 3 }, 2, 2, unlock), "not_allowed");
    assert.strictEqual(BuildingPlacementRules.validate(map, BattleTeam.Player1, { x: 7, y: 1 }, 2, 2, unlock), "out_of_bounds");
    assert.strictEqual(BuildingPlacementRules.validate(map, BattleTeam.Player2, { x: 2, y: 2 }, 2, 2, unlock), "not_allowed");
  });

  it("config parser: missing = off, footprint clamped, inferno stages normalized", () => {
    assert.strictEqual(parseBuildingRules(null), null);
    assert.strictEqual(
      parseBuildingRules({ lifetimeSeconds: 30, forceStaticMovement: true, isSpawner: false, spawnedUnitId: null, spawnInterval: 0 }),
      null,
      "an old export (no new fields) keeps every rule off",
    );
    const rules = parseBuildingRules({
      lifetimeSeconds: 30,
      forceStaticMovement: true,
      isSpawner: false,
      spawnedUnitId: null,
      spawnInterval: 0,
      footprintWidth: 9,
      footprintHeight: 0,
      inferno: {
        stages: [
          { afterSeconds: 2, damageMultiplier: 4 },
          { afterSeconds: 0.5, damageMultiplier: 1 },
        ],
        resetOnStun: true,
        resetGraceSeconds: 0,
      },
    })!;
    assert.strictEqual(rules.footprintWidth, 4);
    assert.strictEqual(rules.footprintHeight, 1);
    assert.deepStrictEqual(rules.inferno!.stages, [
      { afterSeconds: 0, damageMultiplier: 1 },
      { afterSeconds: 2, damageMultiplier: 4 },
    ]);
  });
});
