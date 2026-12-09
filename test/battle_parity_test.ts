import assert from "assert";
import { BattleSimulation } from "../server/modules/BattleSimulation/BattleSimulation.js";
import { BattleSession } from "../server/modules/BattleSimulation/Session/BattleSession.js";
import { BattleMapAdapter } from "../server/modules/BattleSimulation/Navigation/BattleMapAdapter.js";
import { MapGridStore } from "../server/modules/Store/MapGridStore.js";
import { UnitCatalog } from "../server/modules/Ports/UnitCatalog.js";
import { BotStore } from "../server/modules/Store/BotStore.js";
import { TargetSelection } from "../server/modules/BattleSimulation/Targeting/TargetSelection.js";
import { pickMeleeApproachCell } from "../server/modules/BattleSimulation/Navigation/MeleeApproach.js";
import {
  BattleRoomBot,
  botUnitLevels,
  parseBotPersonality,
} from "../server/rooms/BattleRoom/BattleRoomBot.js";
import {
  UnitBattleStatsConfig,
  UnitDefinition,
  UnitSpellConfig,
} from "../server/modules/DTOs/UnitConfigDTO.js";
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
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  BATTLE_TUNING_DEFAULTS,
  resolveBattleTuning,
} from "../server/modules/BattleSimulation/Session/BattleTuning.js";

// Rules the offline simulator mirrors (Offline/Navigation/OfflineBattleSimulator.Placement.cs,
// Offline/Combat/OfflineBattleSimulator.Spells.cs): card placement and spell targeting.
//
// Test arena (14 x 6, built through the real MapGridStore + BattleMapAdapter
// pipeline). Team A (P1) on the right, Team B (P2) on the left, like Arena_1:
//   x0   B king (y2-3)          x13  A king (y2-3)
//   x2   B right princess (y0)  x10  A left princess (y0)
//        B left princess (y5)        A right princess (y5)
//   x4   B unlock zones (N y<3, M y>=3)
//   x5-6 river (bridges at y1 and y4)
//   x7   A unlock zones (K y<3, L y>=3)

const TICK = 1 / 20;
const W = 14;
const H = 6;

function categoryChar(x: number, y: number): string {
  if (x === 0) return y === 2 || y === 3 ? "Z" : "2";
  if (x === 2) return y === 0 ? "Y" : y === 5 ? "X" : "2";
  if (x === 1 || x === 3) return "2";
  if (x === 4) return y < 3 ? "N" : "M";
  if (x === 5 || x === 6) return y === 1 || y === 4 ? "3" : "A";
  if (x === 7) return y < 3 ? "K" : "L";
  if (x === 10) return y === 0 ? "U" : y === 5 ? "V" : "1";
  if (x === 13) return y === 2 || y === 3 ? "W" : "1";
  return "1";
}

function buildArena() {
  let cells = "";
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) cells += categoryChar(x, y);
  const decoded = (MapGridStore as any).decodeMap({
    sceneName: "parity_test",
    columns: W,
    rows: H,
    cells,
    manualLaneCount: 2,
    lanesA: "0".repeat(W * H * 3),
    lanesB: "0".repeat(W * H * 3),
  });
  return BattleMapAdapter.fromDecodedGrid("parity_test", decoded);
}

function stats(overrides: Partial<UnitBattleStatsConfig> = {}): UnitBattleStatsConfig {
  return {
    level: 1,
    hp: 5000,
    damage: 10,
    attackCooldown: 1,
    moveSpeed: 0,
    attackRange: 0.5,
    projectileSpeed: 0,
    splashRadius: 0,
    aggroRange: 0,
    spawnCount: 1,
    deployDelay: 0,
    elixirCost: 1,
    attackAnimationDuration: 0,
    attackHitTime: 0.5,
    firstAttackHitTime: -1,
    ...overrides,
  };
}

function spellConfig(overrides: Partial<UnitSpellConfig> = {}): UnitSpellConfig {
  return {
    castShape: "AreaOnGround",
    radius: 2,
    lineLength: 6,
    lineWidth: 2,
    duration: 0,
    speed: 6,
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

function def(
  id: string,
  archetype: "Troop" | "Building" | "Spell",
  battle: Partial<UnitBattleStatsConfig> = {},
  extra: Partial<UnitDefinition> = {},
): UnitDefinition {
  return {
    id,
    name: id,
    rarity: "Common",
    archetype,
    movement: archetype === "Building" ? "Static" : "Ground",
    targeting: "GroundOnly",
    preferredTarget: "Any",
    attackStyle: "MeleeInstant",
    damagePattern: "SingleTarget",
    economy: { maxLevel: 3, elixirCost: 1 },
    upgradeCostPerLevel: [],
    upgradeCurrencyId: "GO",
    building:
      archetype === "Building"
        ? {
            lifetimeSeconds: 30,
            forceStaticMovement: true,
            isSpawner: false,
            spawnedUnitId: null,
            spawnInterval: 3,
          }
        : null,
    spell: null,
    battleStats: [stats(battle), stats({ ...battle, level: 2 }), stats({ ...battle, level: 3 })],
    ...extra,
  };
}

const DEFS: UnitDefinition[] = [
  def("troop", "Troop"),
  def("light_troop", "Troop", { hp: 40 }),
  def("flyer", "Troop", {}, { movement: "Flying" }),
  def("hut", "Building"),
  def("army", "Troop", { spawnCount: 3 }),
  def("fighter", "Troop", { attackRange: 1.5 }),
  def("digger", "Troop", {}, { deployAnywhere: true }),
  def("digger_pack", "Troop", { spawnCount: 3 }, { deployAnywhere: true }),
  def("digger_hut", "Building", {}, { deployAnywhere: true }),
  def("area_all", "Spell", { damage: 5 }, { spell: spellConfig({ spellTargets: "All" }) }),
  def("area_troops", "Spell", { damage: 5 }, { spell: spellConfig({ spellTargets: "TroopsOnly" }) }),
  def("area_buildings", "Spell", { damage: 5 }, { spell: spellConfig({ spellTargets: "BuildingsOnly" }) }),
  def(
    "area_push_light",
    "Spell",
    { damage: 1 },
    { spell: spellConfig({ knockbackCells: 1, knockbackHpThreshold: 50 }) },
  ),
  def(
    "log",
    "Spell",
    { damage: 7 },
    {
      spell: spellConfig({
        castShape: "DirectionalLine",
        lineLength: 8,
        lineWidth: 2,
        speed: 6,
        knockbackCells: 1,
        stunSeconds: 0.75,
      }),
    },
  ),
  def(
    "air_log",
    "Spell",
    { damage: 7 },
    { spell: spellConfig({ castShape: "DirectionalLine", lineLength: 8, spellTargets: "AirOnly" }) },
  ),
];

const catalog: UnitCatalog = {
  findById: (id) => DEFS.find((d) => d.id === id),
  getBattleStats: (id, level) => {
    const d = DEFS.find((x) => x.id === id);
    return d?.battleStats[Math.max(0, Math.min(d.battleStats.length - 1, level - 1))];
  },
};

function createSession(
  opts: { p2Levels?: { unitId: string; level: number }[]; gameplay?: Record<string, unknown> } = {},
) {
  const { map, towers, nav } = buildArena();
  const tuning = resolveBattleTuning(opts.gameplay as any);
  const sim = new BattleSimulation(map, towers, nav, 600, 20, {
    tuning,
    postAttackRetargetLockSeconds: tuning.postAttackRetargetLockSeconds,
    firstAttackCooldownFraction: tuning.firstAttackCooldownFraction,
  });
  const deck = DEFS.map((d) => d.id);
  const session = new BattleSession({
    match: {
      matchId: "parity",
      arenaId: "parity_test",
      modeId: "classic_1v1",
      isBotMatch: false,
      player1: { id: 1 },
      player2: { id: 2 },
      player1DeckCardIds: deck,
      player2DeckCardIds: deck,
    } as any,
    sim,
    gameplay: (opts.gameplay ?? {}) as any,
    player1Units: [],
    player2Units: (opts.p2Levels ?? []) as any,
    unitCatalog: catalog,
  });
  session.enableStart();
  return { session, sim };
}

/** Plays a card with a full elixir bar; returns "OK" or the thrown error code. */
function play(session: BattleSession, userId: number, unitId: string, x: number, y: number): string {
  for (const state of (session as any).playerByTeam.values()) state.currentElixir = 10;
  try {
    session.playCard(userId, unitId, 0, x, y);
    return "OK";
  } catch (err) {
    return (err as Error).message;
  }
}

function unitsOf(sim: BattleSimulation, unitId: string): UnitRuntime[] {
  return Array.from(sim.units.values()).filter((u) => u.unitId === unitId);
}

describe("Card placement (offline mirror: Offline/Navigation/OfflineBattleSimulator.Placement.cs)", () => {
  it("troops only deploy on their own side, never on the river, a bridge or a tower", () => {
    const { session } = createSession();
    assert.strictEqual(play(session, 1, "troop", 9, 2), "OK");
    assert.strictEqual(play(session, 1, "troop", 1, 1), "PLACEMENT_NOT_ALLOWED"); // enemy base
    assert.strictEqual(play(session, 1, "troop", 5, 2), "PLACEMENT_NOT_ALLOWED"); // river
    assert.strictEqual(play(session, 1, "troop", 5, 1), "PLACEMENT_NOT_ALLOWED"); // bridge
    assert.strictEqual(play(session, 1, "troop", 13, 2), "PLACEMENT_NOT_ALLOWED"); // own king pad
    assert.strictEqual(play(session, 1, "troop", 7, 1), "OK"); // own unlock zone
    assert.strictEqual(play(session, 1, "troop", 40, 1), "INVALID_CELL_COORDS");
    // Player 2 gets the mirrored rule.
    assert.strictEqual(play(session, 2, "troop", 9, 2), "PLACEMENT_NOT_ALLOWED");
    assert.strictEqual(play(session, 2, "troop", 1, 1), "OK");
  });

  it("an enemy unlock zone opens only after the princess of that lane falls", () => {
    const { session, sim } = createSession();
    assert.strictEqual(play(session, 1, "troop", 4, 1), "PLACEMENT_NOT_ALLOWED");
    const bRight = sim.towers.get("p2_tower_1")!;
    bRight.hp = 0;
    bRight.alive = false;
    assert.strictEqual(play(session, 1, "troop", 4, 1), "OK");
    assert.strictEqual(play(session, 1, "troop", 4, 4), "PLACEMENT_NOT_ALLOWED"); // other lane still locked
  });

  it("deploy anywhere: any walkable cell for that troop, never a tower, the river or out of bounds", () => {
    const { session, sim } = createSession();
    assert.strictEqual(play(session, 1, "digger", 1, 1), "OK"); // enemy base
    assert.strictEqual(play(session, 1, "digger", 4, 1), "OK"); // locked enemy unlock zone
    assert.strictEqual(play(session, 1, "digger", 5, 1), "OK"); // bridge (walkable)
    assert.strictEqual(play(session, 1, "digger", 5, 2), "PLACEMENT_NOT_ALLOWED"); // river
    assert.strictEqual(play(session, 1, "digger", 2, 0), "PLACEMENT_NOT_ALLOWED"); // enemy princess pad
    assert.strictEqual(play(session, 1, "digger", 0, 2), "PLACEMENT_NOT_ALLOWED"); // enemy king pad
    assert.strictEqual(play(session, 1, "digger", 40, 1), "INVALID_CELL_COORDS");
    assert.strictEqual(play(session, 2, "digger", 9, 2), "OK"); // P2 on P1's side
    // The extra bodies of a multi-unit drop also land on the enemy side.
    assert.strictEqual(play(session, 1, "digger_pack", 2, 3), "OK");
    const pack = unitsOf(sim, "digger_pack");
    assert.strictEqual(pack.length, 3);
    for (const u of pack) assert.ok(u.cell.x <= 4, `pack body at (${u.cell.x},${u.cell.y}) stays near the drop`);
    // Buildings never use the rule (troops only), and the bot query agrees.
    assert.strictEqual(play(session, 1, "digger_hut", 1, 1), "PLACEMENT_NOT_ALLOWED");
    assert.strictEqual(session.isCardPlacementLegal(BattleTeam.Player1, "digger", 1, 1), true);
    assert.strictEqual(session.isCardPlacementLegal(BattleTeam.Player1, "troop", 1, 1), false);
  });

  it("one-cell buildings follow the troop rule; spells go anywhere in bounds", () => {
    const { session } = createSession();
    assert.strictEqual(play(session, 1, "hut", 1, 1), "PLACEMENT_NOT_ALLOWED");
    assert.strictEqual(play(session, 1, "hut", 5, 2), "PLACEMENT_NOT_ALLOWED");
    assert.strictEqual(play(session, 1, "hut", 9, 2), "OK");
    assert.strictEqual(play(session, 1, "area_all", 1, 1), "OK");
    assert.strictEqual(play(session, 1, "area_all", 5, 2), "OK");
    assert.strictEqual(play(session, 1, "area_all", 40, 1), "INVALID_CELL_COORDS");
  });
});

describe("Spell targeting (offline mirror: Offline/Combat/OfflineBattleSimulator.Spells.cs)", () => {
  it("TroopsOnly skips building units and crown towers; BuildingsOnly hits only them", () => {
    const { session, sim } = createSession();
    // P2 troop + building next to P2's right princess (2,0); P1 casts there.
    assert.strictEqual(play(session, 2, "troop", 1, 1), "OK");
    assert.strictEqual(play(session, 2, "hut", 1, 2), "OK");
    const troop = unitsOf(sim, "troop")[0];
    const hut = unitsOf(sim, "hut")[0];
    troop.position = { x: 3, y: 1 };
    hut.position = { x: 3, y: 0 };
    const princess = sim.towers.get("p2_tower_1")!;
    const princessHp = princess.hp;

    assert.strictEqual(play(session, 1, "area_troops", 3, 1), "OK");
    assert.strictEqual(troop.hp, 4995, "TroopsOnly hits the troop");
    assert.strictEqual(hut.hp, 5000, "TroopsOnly never hits a building");
    assert.strictEqual(princess.hp, princessHp, "TroopsOnly never hits a crown tower");

    assert.strictEqual(play(session, 1, "area_buildings", 3, 1), "OK");
    assert.strictEqual(troop.hp, 4995, "BuildingsOnly never hits a troop");
    assert.strictEqual(hut.hp, 4995, "BuildingsOnly hits building units");
    assert.strictEqual(princess.hp, princessHp - 5, "BuildingsOnly hits crown towers");
  });

  it("knockbackHpThreshold only pushes units whose max HP is at most the threshold", () => {
    const { session, sim } = createSession();
    assert.strictEqual(play(session, 2, "troop", 1, 1), "OK");
    assert.strictEqual(play(session, 2, "light_troop", 1, 4), "OK");
    const heavy = unitsOf(sim, "troop")[0];
    const light = unitsOf(sim, "light_troop")[0];
    heavy.position = { x: 9, y: 2 };
    light.position = { x: 9, y: 3 };
    assert.strictEqual(play(session, 1, "area_push_light", 9, 1), "OK"); // center above both
    assert.deepStrictEqual(heavy.position, { x: 9, y: 2 }, "heavy troop stays");
    assert.ok(light.position.y > 3, "light troop is pushed away from the center");
  });

  it("the Log rolls along the king-to-king axis, pushes along the roll and stuns", () => {
    const { session, sim } = createSession();
    assert.strictEqual(play(session, 2, "troop", 1, 1), "OK");
    const victim = unitsOf(sim, "troop")[0];
    victim.position = { x: 9, y: 2 };
    victim.cell = { x: 9, y: 2 };
    assert.strictEqual(play(session, 1, "log", 11, 2), "OK");
    const spell = Array.from(sim.activeSpells.values())[0];
    assert.ok(spell, "the Log is a persistent spell (state.spells)");
    assert.deepStrictEqual([spell.dirX, spell.dirY], [-1, 0], "P1 rolls toward the P2 king (-x)");

    let hitStun = 0;
    for (let i = 0; i < 20 && hitStun === 0; i++) {
      sim.step(TICK);
      hitStun = victim.stunRemaining ?? 0;
    }
    assert.ok(victim.hp <= 5000 - 7, "the Log damaged the troop");
    assert.ok(hitStun > 0, "the Log stunned the troop");
    assert.ok(victim.position.x < 9 - 0.4, "pushed along the roll (-x)");
    assert.strictEqual(Math.abs(victim.position.y - 2) < 1e-6, true, "no sideways push");
  });

  it("a line spell honours its target filter (AirOnly Log misses ground troops)", () => {
    const { session, sim } = createSession();
    assert.strictEqual(play(session, 2, "troop", 1, 1), "OK");
    assert.strictEqual(play(session, 2, "flyer", 1, 3), "OK");
    const ground = unitsOf(sim, "troop")[0];
    const flyer = unitsOf(sim, "flyer")[0];
    ground.position = { x: 9, y: 2 };
    flyer.position = { x: 9, y: 2.5 };
    assert.strictEqual(play(session, 1, "air_log", 11, 2), "OK");
    // 12 ticks: the roll passed x=9 (0.3 cells per tick) but is still alive (8 cells).
    for (let i = 0; i < 12; i++) sim.step(TICK);
    const spell = Array.from(sim.activeSpells.values())[0];
    assert.ok(spell, "still rolling");
    assert.ok(spell.hitUnitIds.has(flyer.id), "the flyer was hit");
    assert.ok(!spell.hitUnitIds.has(ground.id), "the ground troop was skipped");
  });
});

describe("King towers (offline mirror: OfflineBattleSimulator.CheckWinCondition)", () => {
  it("both kings destroyed in the same tick is a draw", () => {
    const { session, sim } = createSession();
    for (const id of ["p1_king", "p2_king"]) {
      const king = sim.towers.get(id)!;
      king.hp = 0;
      king.alive = false;
    }
    session.step(TICK);
    const result = session.getResult();
    assert.strictEqual(result.winnerTeam, null);
    assert.strictEqual(result.reason, "king_destroyed");
    const outcome = session.getTrophyOutcome();
    assert.strictEqual(outcome.player1Delta, outcome.player2Delta, "draw trophies for both");
  });

  it("a single king destroyed gives the other team the win", () => {
    const { session, sim } = createSession();
    const king = sim.towers.get("p2_king")!;
    king.hp = 0;
    king.alive = false;
    session.step(TICK);
    assert.strictEqual(session.getResult().winnerTeam, BattleTeam.Player1);
  });
});

describe("Battle tuning from GameplaySettings (Session/BattleTuning)", () => {
  it("missing or invalid keys fall back to the ScriptableObject defaults (never NaN)", () => {
    assert.deepStrictEqual(resolveBattleTuning(null), { ...BATTLE_TUNING_DEFAULTS });
    const t = resolveBattleTuning({
      firstAttackCooldownFraction: "abc",
      multiSpawnRadius: Number.NaN,
      multiSpawnFallbackRings: 0,
      postAttackRetargetLockSeconds: -3,
    } as any);
    assert.strictEqual(t.firstAttackCooldownFraction, BATTLE_TUNING_DEFAULTS.firstAttackCooldownFraction);
    assert.strictEqual(t.multiSpawnRadius, BATTLE_TUNING_DEFAULTS.multiSpawnRadius);
    assert.strictEqual(t.multiSpawnFallbackRings, 1, "clamped to the Inspector minimum");
    assert.strictEqual(t.postAttackRetargetLockSeconds, 0, "clamped to 0");
  });
});

describe("Multi-unit cards + first attack (offline mirror: Offline/Navigation/OfflineBattleSimulator.MultiSpawn.cs)", () => {
  it("a multi-unit card spreads its units on legal cells with staggered deploy delays", () => {
    const { session, sim } = createSession({
      gameplay: { multiSpawnDelayBase: 0.2, multiSpawnDelayVariance: 0, multiSpawnRadius: 1.2 },
    });
    assert.strictEqual(play(session, 1, "army", 9, 2), "OK");
    const army = unitsOf(sim, "army").sort((a, b) => a.id - b.id);
    assert.strictEqual(army.length, 3);
    const keys = new Set(army.map((u) => `${u.cell.x},${u.cell.y}`));
    assert.strictEqual(keys.size, 3, "no stacking");
    for (const u of army) assert.ok(u.cell.x >= 7, "every unit on P1's side");
    assert.deepStrictEqual(
      army.map((u) => Number(u.deployDelayRemaining.toFixed(2))),
      [0, 0.2, 0.4],
      "unit i waits i x multiSpawnDelayBase",
    );
  });

  it("a fresh unit waits firstAttackCooldownFraction of its cooldown before its first swing", () => {
    const { session, sim } = createSession({ gameplay: { firstAttackCooldownFraction: 0.5 } });
    assert.strictEqual(play(session, 1, "fighter", 9, 2), "OK");
    assert.strictEqual(play(session, 2, "troop", 1, 1), "OK");
    const mine = unitsOf(sim, "fighter")[0];
    const enemy = unitsOf(sim, "troop")[0];
    enemy.position = { x: 9, y: 3 };
    enemy.cell = { x: 9, y: 3 };
    sim.updateTargeting();
    assert.strictEqual(mine.targetUnitId, enemy.id, "acquired in range");
    assert.strictEqual(mine.attackCooldownRemaining, 0.5, "1 s cooldown x 0.5");
  });
});

// ---------------------------------------------------------------------------
// Bots (rooms/BattleRoom/BattleRoomBot.ts; offline mirror Offline/Bots/OfflineBattleSimulator.Bot.cs)
// ---------------------------------------------------------------------------

function createBotSession(botDeck: { unitId: string; level: number }[], personality = "Balanced") {
  const { map, towers, nav } = buildArena();
  const sim = new BattleSimulation(map, towers, nav, 600, 20, {});
  const match = {
    matchId: "bot",
    arenaId: "parity_test",
    modeId: "classic_1v1",
    isBotMatch: true,
    botPersonality: personality,
    botDeck,
    player1: { id: 1 },
    player2: null,
    player1DeckCardIds: ["troop"],
    player2DeckCardIds: botDeck.map((c) => c.unitId),
  } as any;
  const session = new BattleSession({
    match,
    sim,
    gameplay: {} as any,
    player1Units: [],
    player2Units: botUnitLevels(match),
    unitCatalog: catalog,
  });
  session.enableStart();
  return { session, sim, match };
}

/** Deterministic Math.random replacement (LCG). */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function setBotElixir(session: BattleSession, value: number): void {
  (session as any).playerByTeam.get(BattleTeam.Player2).currentElixir = value;
}

describe("Server bots", () => {
  it("a bot seat plays its BotProfile deck levels (not level 1)", () => {
    const { session, sim, match } = createBotSession([{ unitId: "troop", level: 3 }]);
    assert.deepStrictEqual(botUnitLevels(match), [{ unitId: "troop", level: 3 }]);
    assert.deepStrictEqual(botUnitLevels({ ...match, isBotMatch: false }), []);
    session.playCard(-1, "troop", 0, 1, 1);
    assert.strictEqual(unitsOf(sim, "troop")[0].stats.level, 3);
  });

  it("personality: Aggressive deploys toward the enemy king, Defensive near its own", () => {
    const xs: Record<string, number> = {};
    for (const personality of ["Aggressive", "Defensive"]) {
      const { session, sim } = createBotSession([{ unitId: "troop", level: 1 }], personality);
      const tuning = resolveBattleTuning({ botDefensiveMinElixir: 0 } as any);
      const bot = new BattleRoomBot(session, BattleTeam.Player2, -1, ["troop"], parseBotPersonality(personality), tuning, seeded(7));
      sim.elapsedSeconds = 10;
      setBotElixir(session, 10);
      bot.tick(10);
      const unit = unitsOf(sim, "troop")[0];
      assert.ok(unit, `${personality} bot played`);
      xs[personality] = unit.cell.x;
    }
    // P2 is on the left (king x=0), P1's king is at x=13.
    assert.ok(xs.Aggressive > xs.Defensive, JSON.stringify(xs));
  });

  it("personality: Defensive holds elixir until botDefensiveMinElixir unless its half is threatened", () => {
    const { session, sim } = createBotSession([{ unitId: "troop", level: 1 }], "Defensive");
    const tuning = resolveBattleTuning({ botDefensiveMinElixir: 7 } as any);
    const bot = new BattleRoomBot(session, BattleTeam.Player2, -1, ["troop"], "Defensive", tuning, seeded(3));
    sim.elapsedSeconds = 10;
    setBotElixir(session, 5);
    bot.tick(10);
    assert.strictEqual(unitsOf(sim, "troop").length, 0, "holds at 5 elixir");

    // A P1 troop crosses onto P2's half: the bot answers at once.
    session.playCard(1, "troop", 0, 9, 2);
    const intruder = unitsOf(sim, "troop")[0];
    intruder.position = { x: 3, y: 2 };
    bot.tick(10);
    assert.strictEqual(unitsOf(sim, "troop").filter((u) => u.team === BattleTeam.Player2).length, 1);
  });

  it("parses the exported personality names", () => {
    assert.strictEqual(parseBotPersonality("Aggressive"), "Aggressive");
    assert.strictEqual(parseBotPersonality("defensive"), "Defensive");
    assert.strictEqual(parseBotPersonality(null), "Balanced");
    assert.strictEqual(parseBotPersonality("Whatever"), "Balanced");
  });

  it("bot selection: arena + range, then arena, then range, then anyone (same tiers as offline)", () => {
    const bot = (nickname: string) => ({ nickname, personality: "Balanced", deck: [] });
    const saved = (BotStore as any).config;
    try {
      (BotStore as any).config = {
        arenas: [
          { arenaId: "arena_1", minTrophies: 0, maxTrophies: 299, bots: [bot("a1")] },
          { arenaId: "arena_2", minTrophies: 300, maxTrophies: 600, bots: [bot("a2")] },
        ],
      };
      assert.strictEqual(BotStore.pickBotForArenaAndTrophies("arena_2", 300)?.nickname, "a2");
      assert.strictEqual(BotStore.pickBotForArenaAndTrophies("arena_2", 900)?.nickname, "a2");
      assert.strictEqual(BotStore.pickBotForArenaAndTrophies("arena_9", 100)?.nickname, "a1");
      assert.ok(BotStore.pickBotForArenaAndTrophies("arena_9", 5000));
    } finally {
      (BotStore as any).config = saved;
    }
  });
});

describe("Lane of a spawned unit without painted lanes (Navigation/LaneFallback)", () => {
  it("splits across the king-to-king axis, lane 0 on the team's own left princess side", () => {
    const { session, sim } = createSession();
    // P1 (right side): left princess at (10,0) -> rows 0-2 are lane 0.
    assert.strictEqual(play(session, 1, "troop", 9, 1), "OK");
    assert.strictEqual(play(session, 1, "light_troop", 9, 4), "OK");
    // P2 (left side): left princess at (2,5) -> rows 3-5 are lane 0.
    assert.strictEqual(play(session, 2, "flyer", 1, 4), "OK");
    assert.strictEqual(play(session, 2, "hut", 1, 1), "OK");
    assert.strictEqual(unitsOf(sim, "troop")[0].laneId, 0);
    assert.strictEqual(unitsOf(sim, "light_troop")[0].laneId, 1);
    assert.strictEqual(unitsOf(sim, "flyer")[0].laneId, 0);
    assert.strictEqual(unitsOf(sim, "hut")[0].laneId, 1);
  });
});

describe("Targeting + movement tuning comes from GameplaySettings (Session/BattleTuning)", () => {
  it("reactive aggro floor, retention bands and melee detour read the exported values", () => {
    const tuning = resolveBattleTuning({
      reactiveTroopAggroRangeCells: 8,
      attackRangeHysteresisCells: 0.25,
      meleeApproachDetourToleranceCells: 0,
    } as any);
    assert.strictEqual(new TargetSelection({ tuning } as any).reactiveTroopAggroRange, 8);
    assert.strictEqual(new TargetSelection({} as any).reactiveTroopAggroRange, 5.5, "default without tuning");
    assert.strictEqual(tuning.attackRangeHysteresisCells, 0.25);

    // Nearest slot (0,1) is taken; the free slot (1,1) is ~0.41 cells farther:
    // tolerance 0 queues behind the ally, the default 1.0 takes the free slot.
    const deps = {
      isWalkable: (c: { x: number; y: number }) => c.y === 1 && (c.x === 0 || c.x === 1),
      isOccupied: (c: { x: number; y: number }) => c.x === 0,
    };
    const strict = pickMeleeApproachCell({ x: 0, y: 0 }, { x: 0, y: 3 }, { ...deps, detourToleranceCells: 0 });
    const loose = pickMeleeApproachCell({ x: 0, y: 0 }, { x: 0, y: 3 }, deps);
    assert.deepStrictEqual(strict, { x: 0, y: 1 });
    assert.deepStrictEqual(loose, { x: 1, y: 1 });
  });

  it("movement caps and lane bias default to the former .env values", () => {
    const t = resolveBattleTuning({});
    assert.deepStrictEqual(
      [t.laneBiasWeight, t.lanePenaltyCapCells, t.moveCarryCapCells, t.maxMoveCellsPerTick, t.maxCellTransitionsPerTick, t.walkableSearchRadiusCells],
      [0.2, 6, 1.5, 1.0, 1, 10],
    );
  });
});

// ---------------------------------------------------------------------------
// Tower footprint distances (offline mirror: Offline/Towers/OfflineBattleSimulator.TowerFootprint.cs)
// ---------------------------------------------------------------------------

describe("Distances to a crown tower use its nearest footprint cell", () => {
  const FW = 20;
  const FH = 12;

  function footprintSim() {
    const categories = new Uint8Array(FW * FH).fill(GridCellCategory.Neutral);
    const map: BattleMapConfig = {
      arenaId: "footprint_test",
      width: FW,
      height: FH,
      cells: new Array(FW * FH).fill(CellKind.Path),
      categories: new Array(FW * FH).fill(GridCellCategory.Neutral),
      lanes: [],
      walkable: new Array(FW * FH).fill(true),
    };
    const tower = (
      id: string,
      team: BattleTeam,
      cells: { x: number; y: number }[],
      isKing: boolean,
      rangeCells: number,
    ): TowerConfig => ({
      id,
      team,
      maxHp: 3000,
      rangeCells,
      damagePerShot: 10,
      attackCooldownSeconds: 0.5,
      cell: cells[0],
      footprintCells: cells,
      approachCell: { x: cells[0].x - 1, y: cells[0].y },
      approachCells: [{ x: cells[0].x - 1, y: cells[0].y }],
      isKing,
      laneId: isKing ? null : 0,
    });
    // P2 princess: 2x2 pad at (10..11, 5..6); its replicated "center" is (10,5).
    const pad = [
      { x: 10, y: 5 },
      { x: 11, y: 5 },
      { x: 10, y: 6 },
      { x: 11, y: 6 },
    ];
    const towers = [
      tower("p1_king", BattleTeam.Player1, [{ x: 0, y: 0 }], true, 1),
      tower("p1_princess", BattleTeam.Player1, [{ x: 0, y: 11 }], false, 1),
      tower("p2_king", BattleTeam.Player2, [{ x: 19, y: 0 }], true, 1),
      tower("p2_princess", BattleTeam.Player2, pad, false, 3),
    ];
    return new BattleSimulation(map, towers, new GridNavMesh(FW, FH, categories), 600, 20, {});
  }

  function body(sim: BattleSimulation, id: number, x: number, y: number, over: Partial<UnitRuntimeStats>): UnitRuntime {
    const cell = { x, y };
    const unit = {
      id,
      team: BattleTeam.Player1,
      unitId: "probe",
      stats: {
        level: 1, maxHp: 5000, damagePerHit: 0, attackCooldownSeconds: 1, spawnCount: 1,
        moveSpeedCellsPerSecond: 0, attackRangeCells: 1, projectileSpeedCellsPerSecond: 0,
        splashRadiusCells: 0, aggroRangeCells: 0, isRanged: false, isBuilding: false,
        buildingLifetimeSeconds: null, deployDelaySeconds: 0, attackAnimationDurationSeconds: 0,
        attackHitFraction: 0.5, firstAttackHitFraction: -1, archetype: "Troop", movement: "Static",
        targeting: "GroundOnly", preferredTarget: "Any", attackStyle: "MeleeInstant",
        damagePattern: "SingleTarget", ...over,
      },
      path: [cell, cell], hp: 5000, laneId: 0, cell, position: { x, y },
      pathSegmentIndex: 0, pathSegmentProgress: 0, pathSegmentLengths: [0],
      state: UnitState.Idle, deployDelayRemaining: 0, deployEndTick: 0,
      attackCooldownRemaining: 0, attackPhase: AttackPhase.Idle,
      attackPhaseStartTick: 0, attackPhaseHitTick: 0, attackPhaseEndTick: 0,
      attackPhaseEndAtSeconds: 0, attackPhaseHitAtSeconds: 0,
      attackLockedTargetUnitId: null, attackLockedTargetTowerId: null, attackLockedTargetCell: null,
      attackLockedIsFirstHit: false, lastAttackTick: null, attackCooldownEndTick: null,
      lifetimeRemaining: null, targetUnitId: null, targetTowerId: null,
    } as unknown as UnitRuntime;
    sim.units.set(id, unit);
    return unit;
  }

  it("melee reach is Chebyshev to the pad (diagonal corner counts), ranged is Euclidean to the nearest cell", () => {
    const sim = footprintSim();
    const pad = sim.towers.get("p2_princess")!;
    // Diagonal to the far corner (11,6): Chebyshev 1, but 1.41 from that cell and 2.2 from the center.
    const melee = body(sim, 1, 12, 7, { attackRangeCells: 1 });
    assert.ok(sim.isWithinAttackRangeToTower(melee, pad));
    // Ranged range 2: 2 cells from the pad edge (x=13 vs x=11), 3 from the center (10,5).
    const ranged = body(sim, 2, 13, 5, { attackRangeCells: 2, isRanged: true, attackStyle: "Projectile" });
    assert.ok(sim.isWithinAttackRangeToTower(ranged, pad));
    const tooFar = body(sim, 3, 14, 5, { attackRangeCells: 2, isRanged: true, attackStyle: "Projectile" });
    assert.ok(!sim.isWithinAttackRangeToTower(tooFar, pad));
  });

  it("the aim cell is the pad cell nearest to the attacker (ties: lower y, then lower x)", () => {
    const sim = footprintSim();
    const pad = sim.towers.get("p2_princess")!;
    assert.deepStrictEqual(sim.getTowerTargetCellForAttacker({ x: 13, y: 7 }, pad), { x: 11, y: 6 });
    assert.deepStrictEqual(sim.getTowerTargetCellForAttacker({ x: 8, y: 5.5 }, pad), { x: 10, y: 5 });
  });

  it("the tower fires at units in range of its nearest footprint cell", () => {
    const sim = footprintSim();
    // 3 cells from the pad edge (x=14 vs x=11) but 4 from the replicated center (10,5).
    const target = body(sim, 1, 14, 6, {});
    for (let i = 0; i < 20; i++) sim.step(TICK);
    assert.ok(target.hp < 5000, "range 3 measured from the pad, not from the center");
  });
});
