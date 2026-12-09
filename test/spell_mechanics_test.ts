import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import { UnitSpellConfig } from "../server/modules/DTOs/UnitConfigDTO.js";
import {
  BattleMapConfig,
  BattleTeam,
  CellKind,
  TowerConfig,
  UnitRuntime,
  UnitRuntimeStats,
  UnitState,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";
import { ragePhaseOf } from "../server/modules/BattleSimulation/Abilities/AbilitySystem.js";
import { RageSystem } from "../server/modules/BattleSimulation/Abilities/RageSystem.js";
import { toAbilityBroadcast } from "../server/modules/BattleSimulation/Abilities/AbilityEvents.js";
import { frozenPhaseOf } from "../server/modules/BattleSimulation/Spells/SpellFreezeStatus.js";
import { SpellSlowStatus } from "../server/modules/BattleSimulation/Spells/SpellSlowStatus.js";
import {
  parseSpellDeploy,
  parseSpellStrike,
  parseSpellZone,
} from "../server/modules/BattleSimulation/Spells/SpellConfigParser.js";
import { diffUnitPhases, packUnitPhases } from "../server/modules/Replay/ReplayUnitPhases.js";
import { ReplayCapture, SnapshotFrame } from "../server/modules/Replay/ReplayCapture.js";

// Spell mechanics (Spells/*): lingering zones (damage, slow, rage, heal, pull),
// the freeze look of a spell stun, strongest-target strikes, unit drops and
// the heavy delayed area hit. 14x8 open board, inert towers (range 0 /
// damage 0), 20 TPS fixed step. Casts happen between two steps, like a card
// played from BattleSession.

const TICK = 1 / 20;
type SimEvent = { type: string; payload: any; tick: number };

function createSimulation(walkable?: (x: number, y: number) => boolean): BattleSimulation {
  const width = 14;
  const height = 8;
  const categories = new Uint8Array(width * height).fill(GridCellCategory.Neutral);
  const walk = new Array(width * height).fill(true);
  if (walkable) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) walk[y * width + x] = walkable(x, y);
  }
  const map: BattleMapConfig = {
    arenaId: "spell_mechanics_test",
    width,
    height,
    cells: new Array(width * height).fill(CellKind.Path),
    categories: new Array(width * height).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: walk,
  };
  const towers: TowerConfig[] = [
    makeTower("p1_princess", BattleTeam.Player1, { x: 1, y: 1 }, false, 0),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 1 }, true, null),
    makeTower("p2_princess", BattleTeam.Player2, { x: 12, y: 1 }, false, 0),
    makeTower("p2_king", BattleTeam.Player2, { x: 13, y: 1 }, true, null),
  ];
  const sim = new BattleSimulation(map, towers, new GridNavMesh(width, height, categories), 600, 20);
  sim.abilities.setUnitStatsResolver((unitId, level) =>
    unitId === "unit_cutthroat" ? createStats({ level, maxHp: 300, damagePerHit: 0, moveSpeedCellsPerSecond: 1 }) : null,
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

const buildingStats = (overrides: Partial<UnitRuntimeStats> = {}): UnitRuntimeStats =>
  dummyStats({ isBuilding: true, archetype: "Building", movement: "Static", ...overrides });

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

function spellConfig(overrides: Partial<UnitSpellConfig>): UnitSpellConfig {
  return {
    castShape: "AreaOnGround",
    radius: 2,
    lineLength: 0,
    lineWidth: 0,
    duration: 1,
    speed: 0,
    knockbackCells: 0,
    knockbackHpThreshold: 0,
    stunSeconds: 0,
    tickCount: 1,
    spellTargets: "All",
    minImpactDelaySeconds: 0,
    maxImpactDelaySeconds: 0,
    delayMaxDistanceCells: 10,
    ...overrides,
  };
}

function cast(
  sim: BattleSimulation,
  team: BattleTeam,
  cell: { x: number; y: number },
  spell: UnitSpellConfig,
  stats: Partial<UnitRuntimeStats> = {},
): void {
  sim.castSpell({
    team,
    unitId: "spell_test",
    stats: createStats({ damagePerHit: 0, ...stats }),
    centerCell: cell,
    spellConfig: spell,
  });
}

function run(sim: BattleSimulation, ticks: number, events: SimEvent[] = []): SimEvent[] {
  for (let i = 0; i < ticks; i++) {
    sim.step(TICK);
    for (const e of sim.drainEvents()) events.push({ type: e.type, payload: e.payload, tick: sim.currentTick });
  }
  return events;
}

const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

describe("Spell mechanics: config parsing", () => {
  it("older units.json without the new blocks still resolves sane defaults", () => {
    const legacy = spellConfig({});
    assert.deepStrictEqual(parseSpellZone(legacy), {
      damagePerSecond: 0,
      damageIntervalSeconds: 0.5,
      slowMoveSpeedMultiplier: 1,
      slowAttackSpeedMultiplier: 1,
      pullCellsPerSecond: 0,
      rageMoveSpeedMultiplier: 1,
      rageAttackSpeedMultiplier: 1,
      rageLingerSeconds: 0.5,
      healPerSecond: 0,
    });
    assert.deepStrictEqual(parseSpellStrike(legacy), { maxTargets: 3 });
    assert.deepStrictEqual(parseSpellDeploy(legacy), {
      unitId: "",
      spawnCount: 3,
      deployDelaySeconds: 0.5,
      unitLevel: 0,
    });
    // Out-of-range values are clamped.
    const zone = parseSpellZone(spellConfig({ zone: { slowMoveSpeedMultiplier: 3, rageMoveSpeedMultiplier: 0.2 } }));
    assert.strictEqual(zone.slowMoveSpeedMultiplier, 1);
    assert.strictEqual(zone.rageMoveSpeedMultiplier, 1);
  });
});

describe("Spell mechanics: lingering zone", () => {
  it("is a replicated spell for its duration and deals its damage in pulses (crown share on towers)", () => {
    const sim = createSimulation();
    const enemy = addUnit(sim, 101, BattleTeam.Player2, dummyStats(), { x: 12, y: 2 });
    const outside = addUnit(sim, 102, BattleTeam.Player2, dummyStats(), { x: 9, y: 5 });
    const ally = addUnit(sim, 103, BattleTeam.Player1, dummyStats(), { x: 12, y: 3 });
    const princess = sim.getTower("p2_princess")!;
    const king = sim.getTower("p2_king")!;

    // 100 dps in 0.5 s pulses for 2 s -> 4 pulses of 50.
    cast(
      sim,
      BattleTeam.Player1,
      { x: 12, y: 2 },
      spellConfig({ castShape: "LingeringArea", radius: 1.2, duration: 2, zone: { damagePerSecond: 100, damageIntervalSeconds: 0.5 } }),
      { crownTowerDamagePercent: 25 },
    );

    run(sim, 1);
    assert.strictEqual(enemy.hp, 950, "first pulse on the landing tick");
    assert.strictEqual(princess.hp, 3000 - 12.5, "crown towers take the card's crown share");
    assert.strictEqual(king.hp, 3000, "the king is outside the radius");
    assert.strictEqual(ally.hp, 1000, "allies are never damaged");
    assert.strictEqual(outside.hp, 1000, "enemies outside the radius are untouched");

    const zones = [...sim.activeSpells.values()];
    assert.strictEqual(zones.length, 1, "the zone is a persistent spell");
    assert.strictEqual(zones[0].castShape, "LingeringArea");
    assert.strictEqual(zones[0].duration, 2);
    assert.strictEqual(zones[0].elapsed, 0);

    run(sim, 39);
    assert.strictEqual(enemy.hp, 800, "four pulses in two seconds");
    assert.strictEqual(sim.activeSpells.size, 1, "still on the ground on its last tick");
    assert.ok(Math.abs(zones[0].elapsed - 1.95) < 1e-9, "elapsed follows the ticks");

    run(sim, 1);
    assert.strictEqual(sim.activeSpells.size, 0, "removed once the duration is over");
    run(sim, 20);
    assert.strictEqual(enemy.hp, 800, "no damage after the zone ended");
  });

  it("the replay capture records the zone in the sp frames", () => {
    const sim = createSimulation();
    cast(sim, BattleTeam.Player1, { x: 6, y: 4 }, spellConfig({ castShape: "LingeringArea", radius: 2, duration: 1 }));
    run(sim, 1);
    const capture = new ReplayCapture("m", "s", 20, null, [], 4);
    capture.recordSnapshotIfDue(sim.currentTick, [], [], sim.activeSpells);
    const frames = (capture as any).snapshots as SnapshotFrame[];
    assert.strictEqual(frames[0].sp?.length, 1);
    assert.strictEqual(frames[0].sp![0].sid, "spell_test");
    assert.strictEqual(frames[0].sp![0].x, 600);
    assert.strictEqual(frames[0].sp![0].du, 1000);
  });

  it("slows the walk and the swings of enemies inside, only while they are inside", () => {
    const sim = createSimulation();
    const walker = createStats({ preferredTarget: "TowerOnly", damagePerHit: 0, moveSpeedCellsPerSecond: 1 });
    const slowed = addUnit(sim, 101, BattleTeam.Player2, walker, { x: 8, y: 6 }, { state: UnitState.Walking });
    const plain = addUnit(sim, 102, BattleTeam.Player2, walker, { x: 8, y: 1 }, { state: UnitState.Walking });
    cast(
      sim,
      BattleTeam.Player1,
      { x: 8, y: 6 },
      spellConfig({ castShape: "LingeringArea", radius: 3, duration: 5, zone: { slowMoveSpeedMultiplier: 0.5, slowAttackSpeedMultiplier: 0.5 } }),
    );
    const s0 = { ...slowed.position };
    const p0 = { ...plain.position };
    run(sim, 21);
    const dSlowed = distance(slowed.position, s0);
    const dPlain = distance(plain.position, p0);
    assert.ok(dPlain > 0.5, `plain walker moved (${dPlain})`);
    assert.ok(dSlowed < dPlain * 0.65 && dSlowed > dPlain * 0.4, `slowed walker at about half speed (${dSlowed} vs ${dPlain})`);
    assert.strictEqual(SpellSlowStatus.moveSpeedMultiplierOf(plain), 1);

    // Swing: 0.5 s animation becomes 1 s inside a 0.5 attack slow.
    const swingTicks = (withZone: boolean): number => {
      const s2 = createSimulation();
      const fighter = addUnit(
        s2,
        101,
        BattleTeam.Player1,
        createStats({ moveSpeedCellsPerSecond: 0, attackAnimationDurationSeconds: 0.5, damagePerHit: 1 }),
        { x: 6, y: 4 },
      );
      addUnit(s2, 102, BattleTeam.Player2, dummyStats({ maxHp: 100000 }), { x: 7, y: 4 });
      if (withZone) {
        cast(
          s2,
          BattleTeam.Player2,
          { x: 6, y: 4 },
          spellConfig({ castShape: "LingeringArea", radius: 0.6, duration: 10, zone: { slowAttackSpeedMultiplier: 0.5 } }),
        );
      }
      const swings = run(s2, 120).filter(
        (e) => e.type === "unit_attack_start" && e.payload.unitRuntimeId === fighter.id,
      );
      assert.ok(swings.length >= 2, "several swings");
      return swings[1].payload.endTick - swings[1].payload.startTick;
    };
    assert.strictEqual(swingTicks(false), 10, "normal animation 0.5 s");
    assert.strictEqual(swingTicks(true), 20, "slowed animation 1 s");
  });

  it("rages allied troops through the rage zones (troops only) and heals them", () => {
    const sim = createSimulation();
    const ally = addUnit(sim, 101, BattleTeam.Player1, dummyStats(), { x: 6, y: 5 }, { hp: 500 });
    const hut = addUnit(sim, 102, BattleTeam.Player1, buildingStats(), { x: 7, y: 4 }, { hp: 500 });
    const enemy = addUnit(sim, 103, BattleTeam.Player2, dummyStats(), { x: 6, y: 3 }, { hp: 500 });
    cast(
      sim,
      BattleTeam.Player1,
      { x: 6, y: 4 },
      spellConfig({
        castShape: "LingeringArea",
        radius: 2,
        duration: 1,
        zone: { rageMoveSpeedMultiplier: 1.5, rageAttackSpeedMultiplier: 1.4, rageLingerSeconds: 0, healPerSecond: 100 },
      }),
    );
    run(sim, 2);
    assert.strictEqual(ragePhaseOf(ally), 1, "ally troop raged");
    assert.strictEqual(RageSystem.moveSpeedMultiplierOf(ally), 1.5);
    assert.strictEqual(RageSystem.attackSpeedMultiplierOf(ally), 1.4);
    assert.strictEqual(ragePhaseOf(hut), 0, "buildings are never raged");
    assert.strictEqual(ragePhaseOf(enemy), 0, "enemies are never raged");

    run(sim, 18);
    assert.ok(Math.abs(ally.hp - 600) < 1e-6, `healed 100 HP in one second (${ally.hp})`);
    assert.strictEqual(hut.hp, 500, "buildings are not healed");
    assert.strictEqual(enemy.hp, 500, "enemies are not healed");

    run(sim, 5);
    assert.strictEqual(ragePhaseOf(ally), 0, "rage ends with the zone (no linger)");
    assert.ok(Math.abs(ally.hp - 600) < 1e-6, "no heal after the zone ended");
  });

  it("pulls enemy troops toward the center: buildings stay, ground stops at blocked cells, flyers cross", () => {
    // Column x = 7 is blocked (a river).
    const sim = createSimulation((x) => x !== 7);
    const ground = addUnit(sim, 101, BattleTeam.Player2, dummyStats(), { x: 10, y: 4 });
    const flyer = addUnit(sim, 102, BattleTeam.Player2, dummyStats({ movement: "Flying" }), { x: 10, y: 6 });
    const hut = addUnit(sim, 103, BattleTeam.Player2, buildingStats(), { x: 9, y: 2 });
    cast(
      sim,
      BattleTeam.Player1,
      { x: 5, y: 4 },
      spellConfig({ castShape: "LingeringArea", radius: 6, duration: 4, zone: { pullCellsPerSecond: 2 } }),
    );
    run(sim, 10);
    assert.ok(Math.abs(ground.position.x - 9) < 0.05, `about one cell in half a second (${ground.position.x})`);
    run(sim, 40);
    assert.ok(ground.position.x >= 7.5 && ground.position.x < 8, `ground troop stops before the blocked column (${ground.position.x})`);
    assert.ok(flyer.position.x < 6.5, `the flyer crosses the blocked column (${flyer.position.x})`);
    assert.deepStrictEqual(hut.position, { x: 9, y: 2 }, "buildings never move");
    assert.strictEqual(ground.cell.x, 8, "the logical cell follows the drag");
  });

  it("holds the walk of a pulled troop (it does not walk out on its own)", () => {
    const sim = createSimulation();
    const walker = createStats({ preferredTarget: "TowerOnly", damagePerHit: 0, moveSpeedCellsPerSecond: 2 });
    const held = addUnit(sim, 101, BattleTeam.Player2, walker, { x: 6, y: 4 }, { state: UnitState.Walking });
    cast(
      sim,
      BattleTeam.Player1,
      { x: 6, y: 4 },
      spellConfig({ castShape: "LingeringArea", radius: 2, duration: 1, zone: { pullCellsPerSecond: 1 } }),
    );
    run(sim, 20);
    assert.ok(distance(held.position, { x: 6, y: 4 }) < 0.15, `kept on the center (${JSON.stringify(held.position)})`);
    run(sim, 20);
    assert.ok(distance(held.position, { x: 6, y: 4 }) > 1, "walks again once the zone is gone");
  });
});

describe("Spell mechanics: freeze look", () => {
  it("an area stun with stunAsFreeze is replicated as frozenPhase while the stun lasts", () => {
    const sim = createSimulation();
    const frozen = addUnit(sim, 101, BattleTeam.Player2, dummyStats(), { x: 6, y: 4 });
    cast(sim, BattleTeam.Player1, { x: 6, y: 4 }, spellConfig({ radius: 1, stunSeconds: 1, stunAsFreeze: true }), {
      damagePerHit: 50,
    });
    assert.strictEqual(frozen.hp, 950);
    assert.strictEqual(frozenPhaseOf(frozen), 1, "frozen on the cast");
    assert.deepStrictEqual(diffUnitPhases(frozen.id, 0, packUnitPhases(frozen)), { i: frozen.id, fz: 1 });

    run(sim, 10);
    assert.strictEqual(frozenPhaseOf(frozen), 1, "still frozen half way");
    run(sim, 12);
    assert.strictEqual(frozen.stunRemaining ?? 0, 0);
    assert.strictEqual(frozenPhaseOf(frozen), 0, "thawed with the stun");

    const plain = addUnit(sim, 102, BattleTeam.Player2, dummyStats(), { x: 3, y: 4 });
    cast(sim, BattleTeam.Player1, { x: 3, y: 4 }, spellConfig({ radius: 1, stunSeconds: 1 }), { damagePerHit: 50 });
    assert.ok((plain.stunRemaining ?? 0) > 0, "stunned");
    assert.strictEqual(frozenPhaseOf(plain), 0, "a plain stun has no freeze look");
  });
});

describe("Spell mechanics: strike strongest", () => {
  it("hits the N highest-HP enemies in the radius, one spell_strike event each", () => {
    const sim = createSimulation();
    const big = addUnit(sim, 101, BattleTeam.Player2, dummyStats({ maxHp: 1000 }), { x: 6, y: 4 });
    const small = addUnit(sim, 102, BattleTeam.Player2, dummyStats({ maxHp: 500 }), { x: 7, y: 4 });
    const mid = addUnit(sim, 103, BattleTeam.Player2, dummyStats({ maxHp: 800 }), { x: 5, y: 5 });
    const far = addUnit(sim, 104, BattleTeam.Player2, dummyStats({ maxHp: 2000 }), { x: 11, y: 6 });
    const friend = addUnit(sim, 105, BattleTeam.Player1, dummyStats({ maxHp: 5000 }), { x: 6, y: 5 });

    cast(
      sim,
      BattleTeam.Player1,
      { x: 6, y: 4 },
      spellConfig({ castShape: "StrikeStrongest", radius: 3, stunSeconds: 0.5, stunAsFreeze: true, strike: { maxTargets: 2 } }),
      { damagePerHit: 300 },
    );
    const events = run(sim, 1).filter((e) => e.type === "spell_strike");
    assert.strictEqual(big.hp, 700, "highest HP struck");
    assert.strictEqual(mid.hp, 500, "second highest struck");
    assert.strictEqual(small.hp, 500, "third is spared");
    assert.strictEqual(far.hp, 2000, "outside the radius");
    assert.strictEqual(friend.hp, 5000, "allies are never struck");
    assert.strictEqual(frozenPhaseOf(big), 1, "the strike stun can be drawn as a freeze");

    assert.strictEqual(events.length, 2);
    assert.deepStrictEqual(
      events.map((e) => [e.payload.targetUnitId, e.payload.waveIndex, e.payload.count]),
      [
        [big.id, 0, 2],
        [mid.id, 1, 2],
      ],
    );
    const flat = toAbilityBroadcast("spell_strike", events[0].payload);
    assert.strictEqual(flat.unitId, "spell_test");
    assert.strictEqual(flat.cellX, 6);
    assert.strictEqual(flat.damage, 300);
    assert.strictEqual(flat.radiusCells, 3);
  });

  it("crown towers compete by HP and take the crown share", () => {
    const sim = createSimulation();
    const troop = addUnit(sim, 101, BattleTeam.Player2, dummyStats({ maxHp: 1000 }), { x: 11, y: 2 });
    const princess = sim.getTower("p2_princess")!;
    cast(
      sim,
      BattleTeam.Player1,
      { x: 11, y: 2 },
      spellConfig({ castShape: "StrikeStrongest", radius: 1.5, strike: { maxTargets: 1 } }),
      { damagePerHit: 400, crownTowerDamagePercent: 50 },
    );
    const events = run(sim, 1).filter((e) => e.type === "spell_strike");
    assert.strictEqual(princess.hp, 2800, "the tower (3000 HP) is the strongest, half damage");
    assert.strictEqual(troop.hp, 1000);
    assert.strictEqual(events[0].payload.targetUnitId, -1, "a tower target has no unit id");
    assert.deepStrictEqual([events[0].payload.cellX, events[0].payload.cellY], [12, 1]);
  });

  it("lands after the distance-scaled impact delay", () => {
    const sim = createSimulation();
    const target = addUnit(sim, 101, BattleTeam.Player2, dummyStats(), { x: 6, y: 4 });
    cast(
      sim,
      BattleTeam.Player1,
      { x: 6, y: 4 },
      spellConfig({ castShape: "StrikeStrongest", radius: 1, minImpactDelaySeconds: 0.5, maxImpactDelaySeconds: 0.5 }),
      { damagePerHit: 100 },
    );
    run(sim, 8);
    assert.strictEqual(target.hp, 1000, "not yet");
    run(sim, 4);
    assert.strictEqual(target.hp, 900, "struck after 0.5 s");
  });
});

describe("Spell mechanics: deploy units", () => {
  it("drops the troops for the caster around the cell after the delay, with a small impact hit", () => {
    const sim = createSimulation();
    const enemy = addUnit(sim, 101, BattleTeam.Player2, dummyStats(), { x: 6, y: 5 });
    cast(
      sim,
      BattleTeam.Player1,
      { x: 6, y: 4 },
      spellConfig({
        castShape: "DeployUnits",
        radius: 1.5,
        minImpactDelaySeconds: 0.5,
        maxImpactDelaySeconds: 0.5,
        deploy: { unitId: "unit_cutthroat", spawnCount: 3, deployDelaySeconds: 0.5 },
      }),
      { damagePerHit: 80, level: 4 },
    );
    const landed = () => [...sim.units.values()].filter((u) => u.unitId === "unit_cutthroat");

    run(sim, 8);
    assert.strictEqual(landed().length, 0, "nothing before the impact");
    const events = run(sim, 4);
    const troops = landed();
    assert.strictEqual(troops.length, 3, "three troops landed");
    assert.strictEqual(enemy.hp, 920, "impact damage on the enemy");
    assert.strictEqual(events.filter((e) => e.type === "unit_spawned").length, 3);
    for (const t of troops) {
      assert.strictEqual(t.team, BattleTeam.Player1, "caster's team");
      assert.strictEqual(t.stats.level, 4, "spell level when unitLevel is 0");
      assert.strictEqual(t.state, UnitState.Deploying, "a normal deploy");
      // Ring cells (7,5) (5,4) (7,3), each snapped to a free cell by spawnUnit.
      assert.ok(distance(t.cell, { x: 6, y: 4 }) <= 3, `around the cast cell (${t.cell.x},${t.cell.y})`);
    }
    assert.strictEqual(new Set(troops.map((t) => `${t.cell.x},${t.cell.y}`)).size, 3, "one cell each");

    run(sim, 12);
    assert.ok(troops.every((t) => t.state !== UnitState.Deploying), "deploy delay over");
  });

  it("without a unit id nothing lands (and nothing throws)", () => {
    const sim = createSimulation();
    cast(sim, BattleTeam.Player1, { x: 6, y: 4 }, spellConfig({ castShape: "DeployUnits", deploy: { spawnCount: 2 } }));
    run(sim, 2);
    assert.strictEqual(sim.units.size, 0);
  });
});

describe("Spell mechanics: heavy delayed area hit", () => {
  it("a long impact delay, a high damage and a knockback work on AreaOnGround (crown share on towers)", () => {
    const sim = createSimulation();
    const enemy = addUnit(sim, 101, BattleTeam.Player2, dummyStats({ maxHp: 2000 }), { x: 10, y: 2 });
    const princess = sim.getTower("p2_princess")!;
    cast(
      sim,
      BattleTeam.Player1,
      { x: 11, y: 2 },
      spellConfig({ radius: 1.6, knockbackCells: 1.5, minImpactDelaySeconds: 2.5, maxImpactDelaySeconds: 2.5 }),
      { damagePerHit: 1500, crownTowerDamagePercent: 40 },
    );
    run(sim, 45);
    assert.strictEqual(enemy.hp, 2000, "nothing before the delay");
    run(sim, 10);
    assert.strictEqual(enemy.hp, 500, "full hit on the troop");
    assert.strictEqual(princess.hp, 2400, "40% of the hit on the crown tower");
    assert.ok(enemy.position.x <= 9, `knocked back away from the center (${enemy.position.x})`);
  });
});
