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
  ragePhaseOf,
  stealthPhaseOf,
} from "../server/modules/BattleSimulation/Abilities/AbilitySystem.js";
import { RageSystem } from "../server/modules/BattleSimulation/Abilities/RageSystem.js";
import { parseAbilityStats } from "../server/modules/BattleSimulation/Abilities/AbilityConfigParser.js";
import { toAbilityBroadcast } from "../server/modules/BattleSimulation/Abilities/AbilityEvents.js";
import {
  diffUnitPhases,
  packUnitPhases,
} from "../server/modules/Replay/ReplayUnitPhases.js";

// Card mechanics added for the new roster: stealth, rage (aura + death zone),
// kamikaze through the Spirit ability (effect "None" + BuildingOnly) and the
// crown tower damage share. Deploy-anywhere placement is covered with the
// other placement rules in battle_parity_test.ts. 14x8 open board, inert
// towers (range 0 / damage 0), 20 TPS fixed step.

const TICK = 1 / 20;

function createSimulation(): BattleSimulation {
  const width = 14;
  const height = 8;
  const categories = new Uint8Array(width * height).fill(GridCellCategory.Neutral);
  const map: BattleMapConfig = {
    arenaId: "card_mechanics_test",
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
  return new BattleSimulation(map, towers, new GridNavMesh(width, height, categories), 600, 20);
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

/** A body that never moves nor attacks. */
function dummyStats(overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats {
  return createStats({
    damagePerHit: 0,
    moveSpeedCellsPerSecond: 0,
    attackRangeCells: 0,
    aggroRangeCells: 0,
    ...overrides,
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

function rage(overrides: Partial<NonNullable<UnitAbilityStats["rage"]>> = {}): UnitAbilityStats {
  return {
    rage: {
      moveSpeedMultiplier: 2,
      attackSpeedMultiplier: 2,
      lingerSeconds: 0,
      aura: true,
      auraRadiusCells: 3,
      auraAffectsSelf: false,
      deathZone: false,
      deathZoneRadiusCells: 2,
      deathZoneSeconds: 1,
      ...overrides,
    },
  };
}

type SimEvent = { type: string; payload: any; tick: number };

/** Steps `ticks` fixed ticks, collecting every simulation event. */
function run(sim: BattleSimulation, ticks: number, events: SimEvent[] = []): SimEvent[] {
  for (let i = 0; i < ticks; i++) {
    sim.step(TICK);
    for (const e of sim.drainEvents()) events.push({ type: e.type, payload: e.payload, tick: sim.currentTick });
  }
  return events;
}

/** Steps until `predicate` holds (max `limit` ticks). Returns the events seen. */
function runUntil(sim: BattleSimulation, predicate: (events: SimEvent[]) => boolean, limit = 200): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < limit && !predicate(events); i++) run(sim, 1, events);
  return events;
}

describe("Card mechanics: stealth", () => {
  it("hidden after the deploy: enemy troops ignore it, spells and splash still hit it", () => {
    const sim = createSimulation();
    const ghost = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(dummyStats(), { stealth: { revealSeconds: 1 } }),
      { x: 6, y: 4 },
    );
    const enemy = addUnit(
      sim,
      102,
      BattleTeam.Player2,
      createStats({ damagePerHit: 50, attackRangeCells: 2, moveSpeedCellsPerSecond: 0 }),
      { x: 8, y: 4 },
    );

    run(sim, 30);
    assert.strictEqual(stealthPhaseOf(ghost), 1, "hidden");
    assert.ok((ghost.untargetableRemaining ?? 0) > 0, "guard asserted");
    assert.strictEqual(ghost.invulnerableRemaining ?? 0, 0, "never invulnerable");
    assert.notStrictEqual(enemy.targetUnitId, ghost.id, "the enemy cannot pick it");
    assert.strictEqual(ghost.hp, 1000, "never attacked");

    sim.castSpell({
      team: BattleTeam.Player2,
      unitId: "zap",
      stats: createStats({ damagePerHit: 120 }),
      centerCell: { x: 6, y: 4 },
      spellConfig: {
        castShape: "AreaOnGround",
        radius: 1.5,
        lineLength: 0,
        lineWidth: 0,
        duration: 0,
        speed: 0,
        knockbackCells: 0,
        knockbackHpThreshold: 0,
        stunSeconds: 0,
        tickCount: 1,
        spellTargets: "All",
        minImpactDelaySeconds: 0,
        maxImpactDelaySeconds: 0,
        delayMaxDistanceCells: 10,
      },
    });
    run(sim, 1);
    assert.strictEqual(ghost.hp, 880, "spells still hit a hidden unit");
  });

  it("an attack reveals it for revealSeconds, then it hides again", () => {
    const sim = createSimulation();
    const ghost = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(
        createStats({ damagePerHit: 10, attackRangeCells: 1.5, moveSpeedCellsPerSecond: 0, attackCooldownSeconds: 3 }),
        { stealth: { revealSeconds: 0.5 } },
      ),
      { x: 6, y: 4 },
    );
    addUnit(sim, 102, BattleTeam.Player2, dummyStats(), { x: 7, y: 4 });

    run(sim, 1);
    assert.strictEqual(stealthPhaseOf(ghost), 1, "hidden before its first swing");

    const events = runUntil(sim, (e) =>
      e.some((x) => x.type === "unit_attack_start" && x.payload.unitRuntimeId === ghost.id),
    );
    assert.ok(events.some((x) => x.type === "unit_attack_start"), "the ghost swings");
    assert.strictEqual(stealthPhaseOf(ghost), 0, "revealed the tick the swing starts");
    assert.strictEqual(ghost.untargetableRemaining ?? 0, 0, "targetable while revealed");

    run(sim, 6);
    assert.strictEqual(stealthPhaseOf(ghost), 0, "still revealed inside the window");
    run(sim, 14);
    assert.strictEqual(stealthPhaseOf(ghost), 1, "hidden again once the window passed without attacking");
  });

  it("a crown tower drops its lock on a unit that goes hidden", () => {
    const sim = createSimulation();
    const tower = sim.towers.get("p2_princess")!;
    tower.config.rangeCells = 6;
    tower.config.damagePerShot = 10;
    // Comes out of a short deploy right inside the tower range.
    const ghost = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(dummyStats(), { stealth: { revealSeconds: 1 } }),
      { x: 10, y: 1 },
      { state: UnitState.Deploying, deployEndTick: 3, deployDelayRemaining: 0.15 },
    );
    run(sim, 1);
    assert.strictEqual(stealthPhaseOf(ghost), 1, "already hidden while deploying");
    run(sim, 60);
    assert.strictEqual(ghost.hp, 1000, "a hidden unit is never shot by the tower");

    // Revealed (it attacked): the tower may shoot it again.
    ghost.abilityState!.stealthRevealUntilTick = sim.currentTick + 100;
    run(sim, 30);
    assert.ok(ghost.hp < 1000, "a revealed unit is a normal target");
  });
});

describe("Card mechanics: rage", () => {
  it("aura: allied troops in the radius are raged, the source, buildings and far allies are not", () => {
    const sim = createSimulation();
    const bard = addUnit(sim, 101, BattleTeam.Player1, withAbilities(dummyStats(), rage()), { x: 6, y: 4 });
    const near = addUnit(sim, 102, BattleTeam.Player1, dummyStats(), { x: 6, y: 6 });
    const far = addUnit(sim, 103, BattleTeam.Player1, dummyStats(), { x: 11, y: 6 });
    const hut = addUnit(sim, 104, BattleTeam.Player1, dummyStats({ isBuilding: true, archetype: "Building", movement: "Static" }), { x: 7, y: 4 });
    const enemy = addUnit(sim, 105, BattleTeam.Player2, dummyStats(), { x: 5, y: 4 });

    run(sim, 1);
    assert.strictEqual(ragePhaseOf(near), 1, "ally in range raged");
    assert.strictEqual(RageSystem.moveSpeedMultiplierOf(near), 2);
    assert.strictEqual(RageSystem.attackSpeedMultiplierOf(near), 2);
    assert.strictEqual(ragePhaseOf(bard), 0, "the source is not raged by default");
    assert.strictEqual(ragePhaseOf(far), 0, "ally out of range");
    assert.strictEqual(ragePhaseOf(hut), 0, "buildings are never raged");
    assert.strictEqual(ragePhaseOf(enemy), 0, "enemies are never raged");

    // auraAffectsSelf
    bard.stats = withAbilities(dummyStats(), rage({ auraAffectsSelf: true }));
    run(sim, 1);
    assert.strictEqual(ragePhaseOf(bard), 1, "auraAffectsSelf rages the source");

    // Leaving the aura: linger 0 -> the status ends on the next tick.
    near.position = { x: 6, y: 0 };
    near.cell = { x: 6, y: 0 };
    run(sim, 2);
    assert.strictEqual(ragePhaseOf(near), 0, "rage ends after leaving the aura");
  });

  it("raged troops walk and swing faster", () => {
    const sim = createSimulation();
    addUnit(sim, 100, BattleTeam.Player1, withAbilities(dummyStats(), rage({ auraRadiusCells: 30 })), { x: 6, y: 0 });
    const walkerStats = createStats({ preferredTarget: "TowerOnly", damagePerHit: 0, moveSpeedCellsPerSecond: 1 });
    const raged = addUnit(sim, 101, BattleTeam.Player1, walkerStats, { x: 4, y: 6 }, { state: UnitState.Walking });
    const plain = addUnit(sim, 102, BattleTeam.Player2, walkerStats, { x: 9, y: 6 }, { state: UnitState.Walking });

    const r0 = { ...raged.position };
    const p0 = { ...plain.position };
    run(sim, 20);
    const dRaged = Math.hypot(raged.position.x - r0.x, raged.position.y - r0.y);
    const dPlain = Math.hypot(plain.position.x - p0.x, plain.position.y - p0.y);
    assert.ok(dPlain > 0.5, `plain walker moved (${dPlain})`);
    assert.ok(dRaged > dPlain * 1.6, `raged walker is about twice as fast (${dRaged} vs ${dPlain})`);

    // Swing: 0.5 s animation + 1 s cooldown, halved by the rage.
    const swingTiming = (raged: boolean) => {
      const s2 = createSimulation();
      if (raged) {
        addUnit(s2, 100, BattleTeam.Player1, withAbilities(dummyStats(), rage({ auraRadiusCells: 30 })), { x: 6, y: 0 });
      }
      const fighter = addUnit(
        s2,
        101,
        BattleTeam.Player1,
        createStats({ moveSpeedCellsPerSecond: 0, attackAnimationDurationSeconds: 0.5, damagePerHit: 1 }),
        { x: 6, y: 4 },
      );
      addUnit(s2, 102, BattleTeam.Player2, dummyStats({ maxHp: 100000 }), { x: 7, y: 4 });
      const swings = run(s2, 120).filter(
        (e) => e.type === "unit_attack_start" && e.payload.unitRuntimeId === fighter.id,
      );
      assert.ok(swings.length >= 2, "several swings");
      return {
        animTicks: swings[0].payload.endTick - swings[0].payload.startTick,
        intervalTicks: swings[1].tick - swings[0].tick,
      };
    };
    const normal = swingTiming(false);
    const fast = swingTiming(true);
    assert.strictEqual(normal.animTicks, 10, "normal animation 0.5 s");
    assert.strictEqual(fast.animTicks, 5, "animation 10 ticks -> 5 ticks while raged");
    assert.ok(
      Math.abs(fast.intervalTicks * 2 - normal.intervalTicks) <= 2,
      `swing interval halved (${fast.intervalTicks} vs ${normal.intervalTicks})`,
    );
  });

  it("death zone: dropped where the unit dies, rages allies inside for its duration", () => {
    const sim = createSimulation();
    const slugger = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(dummyStats({ maxHp: 10 }), rage({ aura: false, deathZone: true, deathZoneRadiusCells: 2, deathZoneSeconds: 1 })),
      { x: 6, y: 4 },
    );
    const ally = addUnit(sim, 102, BattleTeam.Player1, dummyStats(), { x: 6, y: 5 });
    const outside = addUnit(sim, 103, BattleTeam.Player1, dummyStats(), { x: 10, y: 5 });

    run(sim, 2);
    assert.strictEqual(ragePhaseOf(ally), 0, "no aura while alive");

    sim.applyDamageToUnit(slugger, 50);
    const events = run(sim, 1);
    const zone = events.find((e) => e.type === "rage_zone_spawn");
    assert.ok(zone, "rage_zone_spawn emitted on the death tick");
    assert.strictEqual(zone!.payload.cellX, 6);
    assert.strictEqual(zone!.payload.cellY, 4);
    assert.strictEqual(zone!.payload.radiusCells, 2);
    assert.strictEqual(zone!.payload.delaySeconds, 1);
    const flat = toAbilityBroadcast(zone!.type, zone!.payload);
    assert.strictEqual(flat.endTick, zone!.payload.endTick, "endTick reaches the client payload");

    run(sim, 1);
    assert.strictEqual(ragePhaseOf(ally), 1, "ally inside the zone raged");
    assert.strictEqual(ragePhaseOf(outside), 0, "ally outside the zone not raged");

    run(sim, 22);
    assert.strictEqual(ragePhaseOf(ally), 0, "zone expired after its duration");
    assert.strictEqual(sim.abilities.rage.activeZoneCount, 0);
  });
});

describe("Card mechanics: kamikaze (Spirit, effect None, BuildingOnly)", () => {
  it("runs past troops and explodes on the crown tower", () => {
    const sim = createSimulation();
    const bomber = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      withAbilities(
        createStats({
          damagePerHit: 300,
          moveSpeedCellsPerSecond: 2,
          attackRangeCells: 1.2,
          preferredTarget: "BuildingOnly",
        }),
        {
          spirit: {
            effectType: "None",
            triggerRangeCells: 0,
            aoeRadiusCells: 1,
            impactDamageMultiplier: 1,
            leapSeconds: 0.1,
            burnDps: 5,
            burnDurationSeconds: 5,
            freezeDurationSeconds: 0,
            healPerSecond: 0,
            healDurationSeconds: 0,
          },
        },
      ),
      { x: 7, y: 3 },
      { state: UnitState.Walking },
    );
    const troop = addUnit(sim, 102, BattleTeam.Player2, dummyStats(), { x: 8, y: 4 });

    const events = runUntil(sim, (e) => e.some((x) => x.type === "spirit_explode"), 200);
    const blast = events.find((e) => e.type === "spirit_explode");
    assert.ok(blast, "the bomber exploded");
    assert.strictEqual(blast!.payload.effectType, "None");
    assert.strictEqual(blast!.payload.cellX, 12, "on the princess tower footprint");
    assert.strictEqual(blast!.payload.cellY, 1);
    assert.strictEqual(sim.towers.get("p2_princess")!.hp, 2700, "full blast on the tower");
    assert.ok(bomber.hp <= 0, "the bomber died in its own blast");
    assert.strictEqual(troop.hp, 1000, "the troop on the way was ignored");
    assert.strictEqual(troop.abilityState?.burnRemaining ?? 0, 0, "effect None adds no burn");
  });

  it("parser keeps effectType None", () => {
    const parsed = parseAbilityStats({
      spirit: { effectType: "None" } as any,
    });
    assert.strictEqual(parsed?.spirit?.effectType, "None");
  });
});

describe("Card mechanics: crown tower damage percent", () => {
  it("scales melee hits on crown towers only", () => {
    const sim = createSimulation();
    const shark = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      createStats({ damagePerHit: 100, moveSpeedCellsPerSecond: 0, crownTowerDamagePercent: 25, attackRangeCells: 1.2 }),
      { x: 11, y: 1 },
    );
    const tower = sim.towers.get("p2_princess")!;
    runUntil(sim, (e) => e.some((x) => x.type === "unit_attack_hit" && x.payload.unitRuntimeId === shark.id));
    assert.strictEqual(tower.hp, 3000 - 25, "25% of the hit on the tower");

    const dummy = addUnit(sim, 102, BattleTeam.Player2, dummyStats(), { x: 3, y: 5 });
    sim.applyDamageToUnit(dummy, 100, { attacker: shark });
    assert.strictEqual(dummy.hp, 900, "troops take the full hit");
  });

  it("a projectile keeps its shooter's share after the shooter dies", () => {
    const sim = createSimulation();
    const archer = addUnit(
      sim,
      101,
      BattleTeam.Player1,
      createStats({
        damagePerHit: 100,
        moveSpeedCellsPerSecond: 0,
        isRanged: true,
        attackStyle: "Projectile",
        attackRangeCells: 4,
        projectileSpeedCellsPerSecond: 2,
        crownTowerDamagePercent: 50,
      }),
      { x: 9, y: 1 },
    );
    const tower = sim.towers.get("p2_princess")!;
    runUntil(sim, (e) => e.some((x) => x.type === "projectile_spawned"));
    sim.applyDamageToUnit(archer, 5000);
    runUntil(sim, (e) => e.some((x) => x.type === "projectile_impact"));
    assert.strictEqual(tower.hp, 3000 - 50, "50% of the bolt on the tower");
  });

  it("parser: no source = no rage block; stealth defaults", () => {
    const off = parseAbilityStats({ rage: { aura: false, deathZone: false } as any });
    assert.strictEqual(off, null, "rage with no source stays off");
    const parsed = parseAbilityStats({ stealth: {} as any, rage: {} as any });
    assert.strictEqual(parsed?.stealth?.revealSeconds, 1.8);
    assert.strictEqual(parsed?.rage?.aura, true);
    assert.strictEqual(parsed?.rage?.moveSpeedMultiplier, 1.35);
  });
});

describe("Card mechanics: replay phases", () => {
  it("stealth and rage travel in unit_phases (st / rg) without touching the other phases", () => {
    const sim = createSimulation();
    const unit = addUnit(sim, 101, BattleTeam.Player1, dummyStats(), { x: 3, y: 3 });
    const before = packUnitPhases(unit);
    unit.abilityState = { stealthHidden: true, rageRemaining: 1, rageMoveMultiplier: 2, rageAttackMultiplier: 2 };
    const after = packUnitPhases(unit);
    assert.deepStrictEqual(diffUnitPhases(unit.id, before, after), { i: 101, st: 1, rg: 1 });
    unit.abilityState = { stealthHidden: false, rageRemaining: 1 };
    assert.deepStrictEqual(diffUnitPhases(unit.id, after, packUnitPhases(unit)), { i: 101, st: 0 });
  });
});
