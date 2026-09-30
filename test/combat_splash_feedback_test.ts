import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { AttackPhaseController } from "../server/modules/BattleSimulation/Combat/AttackPhaseController.js";
import { DamageResolver } from "../server/modules/BattleSimulation/Combat/DamageResolver.js";
import { ProjectileSystem } from "../server/modules/BattleSimulation/Combat/ProjectileSystem.js";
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

// Combat feedback (combat_hit / unit_died / corpse hold) and splash rules:
// projectile splash never double-hits its primary target, splash respects the
// air/ground gate, melee AreaSplash (+ meleeSplashAroundSelf), homing impact.

function createSimulation(): BattleSimulation {
  const width = 20;
  const height = 12;
  const categories = new Uint8Array(width * height).fill(GridCellCategory.Neutral);
  const map: BattleMapConfig = {
    arenaId: "test_arena",
    width,
    height,
    cells: new Array(width * height).fill(CellKind.Path),
    categories: new Array(width * height).fill(GridCellCategory.Neutral),
    lanes: [],
    walkable: new Array(width * height).fill(true),
  };
  // Towers parked in the corners, far from every splash in these tests.
  const towers: TowerConfig[] = [
    makeTower("p1_princess", BattleTeam.Player1, { x: 0, y: 11 }, false),
    makeTower("p1_king", BattleTeam.Player1, { x: 0, y: 0 }, true),
    makeTower("p2_princess", BattleTeam.Player2, { x: 19, y: 0 }, false),
    makeTower("p2_king", BattleTeam.Player2, { x: 19, y: 11 }, true),
  ];
  return new BattleSimulation(map, towers, new GridNavMesh(width, height, categories), 180, 20);
}

function makeTower(
  id: string,
  team: BattleTeam,
  cell: { x: number; y: number },
  isKing: boolean,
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
    approachCell: cell,
    approachCells: [cell],
    isKing,
    laneId: null,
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
  id: number,
  team: BattleTeam,
  cell: { x: number; y: number },
  stats: UnitRuntimeStats,
): UnitRuntime {
  return {
    id,
    team,
    unitId: `unit_${id}`,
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
    lifetimeRemaining: null,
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
    forceRepath: false,
    moveCarryCells: 0,
  } as UnitRuntime;
}

function add(sim: BattleSimulation, unit: UnitRuntime): UnitRuntime {
  sim.units.set(unit.id, unit);
  return unit;
}

function flyProjectiles(sim: BattleSimulation, projectiles: ProjectileSystem, maxTicks = 200): void {
  for (let i = 0; i < maxTicks && sim.projectiles.size > 0; i++) {
    projectiles.update(0.05);
  }
  assert.strictEqual(sim.projectiles.size, 0, "projectile never landed");
}

function combatHits(sim: BattleSimulation): any[] {
  return sim.drainEvents().filter((e) => e.type === "combat_hit").map((e) => e.payload);
}

describe("Combat splash + realtime feedback", () => {
  it("projectile splash hits the primary target ONCE and centers on the impact", () => {
    const sim = createSimulation();
    const damage = new DamageResolver(sim);
    const projectiles = new ProjectileSystem(sim, damage);

    const shooter = add(sim, createUnit(1, BattleTeam.Player1, { x: 2, y: 5 }, createStats({
      isRanged: true,
      attackStyle: "Projectile",
      damagePattern: "AreaSplash",
      splashRadiusCells: 1.5,
      projectileSpeedCellsPerSecond: 6,
    })));
    const primary = add(sim, createUnit(2, BattleTeam.Player2, { x: 8, y: 5 }, createStats()));
    const neighbor = add(sim, createUnit(3, BattleTeam.Player2, { x: 9, y: 5 }, createStats()));
    const farAway = add(sim, createUnit(4, BattleTeam.Player2, { x: 12, y: 5 }, createStats()));

    projectiles.spawnFromUnit(shooter, { cell: primary.cell, unitId: primary.id });
    flyProjectiles(sim, projectiles);

    assert.strictEqual(primary.hp, 900, "primary must take the hit exactly once");
    assert.strictEqual(neighbor.hp, 900, "neighbor inside the radius takes splash");
    assert.strictEqual(farAway.hp, 1000, "outside the radius is untouched");

    const hits = combatHits(sim);
    assert.strictEqual(hits.length, 2);
    for (const hit of hits) {
      assert.strictEqual(hit.hitKind, "projectile");
      assert.strictEqual(hit.attackerRuntimeId, shooter.id);
      assert.strictEqual(hit.hpAfter, 900);
    }
  });

  it("homing bolt follows the target and splashes where it lands", () => {
    const sim = createSimulation();
    const damage = new DamageResolver(sim);
    const projectiles = new ProjectileSystem(sim, damage);

    const shooter = add(sim, createUnit(1, BattleTeam.Player1, { x: 2, y: 5 }, createStats({
      isRanged: true,
      attackStyle: "Projectile",
      damagePattern: "AreaSplash",
      splashRadiusCells: 1,
      projectileSpeedCellsPerSecond: 4,
    })));
    const runner = add(sim, createUnit(2, BattleTeam.Player2, { x: 6, y: 5 }, createStats()));
    // Stands next to where the runner ENDS, far from where it started.
    const bystander = add(sim, createUnit(3, BattleTeam.Player2, { x: 6, y: 9 }, createStats()));

    projectiles.spawnFromUnit(shooter, { cell: runner.cell, unitId: runner.id });
    for (let i = 0; i < 200 && sim.projectiles.size > 0; i++) {
      // Runner walks up 3 cells/s until it reaches y = 8 (well before the bolt lands).
      if (runner.position.y < 8) {
        runner.position = { x: 6, y: Math.min(8, runner.position.y + 0.15) };
        runner.cell = { x: 6, y: Math.round(runner.position.y) };
      }
      projectiles.update(0.05);
    }

    assert.strictEqual(runner.hp, 900);
    assert.strictEqual(bystander.hp, 900, "splash follows the victim to its landing point");
  });

  it("GroundOnly splash never clips flyers", () => {
    const sim = createSimulation();
    const damage = new DamageResolver(sim);
    const projectiles = new ProjectileSystem(sim, damage);

    const bomber = add(sim, createUnit(1, BattleTeam.Player1, { x: 2, y: 5 }, createStats({
      isRanged: true,
      targeting: "GroundOnly",
      attackStyle: "Projectile",
      damagePattern: "AreaSplash",
      splashRadiusCells: 2,
      projectileSpeedCellsPerSecond: 8,
    })));
    const ground = add(sim, createUnit(2, BattleTeam.Player2, { x: 8, y: 5 }, createStats()));
    const flyer = add(sim, createUnit(3, BattleTeam.Player2, { x: 8, y: 6 }, createStats({ movement: "Flying" })));

    projectiles.spawnFromUnit(bomber, { cell: ground.cell, unitId: ground.id });
    flyProjectiles(sim, projectiles);

    assert.strictEqual(ground.hp, 900);
    assert.strictEqual(flyer.hp, 1000, "a GroundOnly attacker's splash must not hit air units");
  });

  it("melee AreaSplash splashes around the struck target (or the attacker when AroundSelf)", () => {
    for (const aroundSelf of [false, true]) {
      const sim = createSimulation();
      const damage = new DamageResolver(sim);
      const attacks = new AttackPhaseController(sim, damage, new ProjectileSystem(sim, damage));

      const valkyrie = add(sim, createUnit(1, BattleTeam.Player1, { x: 6, y: 5 }, createStats({
        targeting: "GroundOnly",
        damagePattern: "AreaSplash",
        splashRadiusCells: 1.5,
        meleeSplashAroundSelf: aroundSelf,
      })));
      const target = add(sim, createUnit(2, BattleTeam.Player2, { x: 7, y: 5 }, createStats()));
      const besideTarget = add(sim, createUnit(3, BattleTeam.Player2, { x: 8, y: 5 }, createStats()));
      const behindAttacker = add(sim, createUnit(4, BattleTeam.Player2, { x: 5, y: 5 }, createStats()));
      const flyer = add(sim, createUnit(5, BattleTeam.Player2, { x: 7, y: 6 }, createStats({ movement: "Flying" })));

      valkyrie.state = UnitState.Attacking;
      assert.ok(attacks.tryStartSwing(valkyrie, { cell: target.cell, unitId: target.id }, true));

      assert.strictEqual(target.hp, 900, "primary hit exactly once");
      assert.strictEqual(flyer.hp, 1000, "GroundOnly melee splash never hits flyers");
      if (aroundSelf) {
        assert.strictEqual(behindAttacker.hp, 900, "spin hits the unit behind the attacker");
        assert.strictEqual(besideTarget.hp, 1000, "2 cells from the attacker is outside the spin");
      } else {
        assert.strictEqual(besideTarget.hp, 900, "cleave hits the unit next to the struck target");
        assert.strictEqual(behindAttacker.hp, 1000, "2 cells from the target is outside the cleave");
      }

      const splashHits = combatHits(sim).filter((h) => h.hitKind === "splash");
      assert.strictEqual(splashHits.length, 1);
      assert.strictEqual(splashHits[0].attackerRuntimeId, valkyrie.id);
    }
  });

  it("unit_died carries the killer and the corpse stays DEATH_SNAPSHOT_HOLD_TICKS ticks", () => {
    const sim = createSimulation();
    const damage = new DamageResolver(sim);
    (sim as any).simulationTick = 10;

    const killer = add(sim, createUnit(1, BattleTeam.Player1, { x: 5, y: 5 }, createStats()));
    const victim = add(sim, createUnit(2, BattleTeam.Player2, { x: 6, y: 5 }, createStats({ maxHp: 50 })));

    damage.applyToUnit(victim, 80, { attacker: killer, kind: "attack" });
    const lethal = combatHits(sim)[0];
    assert.strictEqual(lethal.hpAfter, 0);
    assert.strictEqual(lethal.overkill, 30);
    assert.strictEqual(lethal.tick, 10);

    (sim as any).cleanupDeadUnits();
    const died = sim.drainEvents().find((e) => e.type === "unit_died")?.payload as any;
    assert.ok(died, "unit_died emitted");
    assert.strictEqual(died.killerRuntimeId, killer.id);
    assert.strictEqual(died.cause, "attack");
    assert.strictEqual(died.tick, 10);

    (sim as any).simulationTick = 11;
    (sim as any).cleanupDeadUnits();
    assert.ok(sim.units.has(victim.id), "corpse held on tick +1");

    (sim as any).simulationTick = 12;
    (sim as any).cleanupDeadUnits();
    assert.ok(!sim.units.has(victim.id), "corpse removed on tick +2");
  });

  it("a death without a lethal hit never credits an older attacker", () => {
    const sim = createSimulation();
    const damage = new DamageResolver(sim);

    const attacker = add(sim, createUnit(1, BattleTeam.Player1, { x: 5, y: 5 }, createStats()));
    const building = add(sim, createUnit(2, BattleTeam.Player2, { x: 6, y: 5 }, createStats()));

    damage.applyToUnit(building, 100, { attacker, kind: "attack" });
    building.hp = 0; // lifetime expiry writes hp directly
    sim.drainEvents();

    (sim as any).cleanupDeadUnits();
    const died = sim.drainEvents().find((e) => e.type === "unit_died")?.payload as any;
    assert.strictEqual(died.killerRuntimeId, 0);
    assert.strictEqual(died.cause, "other");
  });
});
