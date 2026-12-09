// src/modules/BattleSimulation/Session/BattleSession.ts
import { BattleSimulation } from "../BattleSimulation.js";
import {
  BattleTeam,
  BattleResult,
  UnitRuntimeStats,
} from "./BattleTypes.js";
import { BattleMapAdapter } from "../Navigation/BattleMapAdapter.js";
import { BattleEvent, BattleSessionEventType } from "../Events/BattleSimulationEvents.js";
import { BattleMatch } from "../../../entities/BattleMatch.js";
import {
  GameplayModeConfig,
  GameplaySettingsConfig,
  TrophyRuleConfig,
} from "../../DTOs/GameplaySettingsDTO.js";
import { UnitDefinition } from "../../DTOs/UnitConfigDTO.js";
import { featureFlags } from "../../../config.js";
import { UnitCatalog } from "../../Ports/UnitCatalog.js";
import { ReplayCapture } from "../../Replay/ReplayCapture.js";
import { parseAbilityStats } from "../Abilities/AbilityConfigParser.js";
import { parseBuildingRules } from "../Buildings/BuildingConfigParser.js";
import { BuildingPlacementRules } from "../Buildings/BuildingPlacementRules.js";
import { DeployAnywherePlacement } from "../Navigation/DeployAnywherePlacement.js";
import { CrownRules } from "../Towers/CrownRules.js";
import { ResultCrown } from "../Towers/ResultCrown.js";
import { resolveBattleTuning } from "./BattleTuning.js";

/** Runtime unit level snapshot for a user in this match. */
export interface PlayerUnitLevelSnapshot {
  unitId: string;
  level: number;
}

/** Internal per-player battle state. */
interface PlayerBattleState {
  userId: number;
  team: BattleTeam;
  deckCardIds: string[];
  unitLevels: Map<string, number>;

  currentElixir: number;
  maxElixir: number;
}

interface ResolvedBattleModeRules {
  modeId: string;
  regularDurationSeconds: number;
  enableOvertime: boolean;
  overtimeDurationSeconds: number;
  suddenDeathInOvertime: boolean;
  tripleElixirDurationInOvertimeSeconds: number;

  instantWinOnKingTowerDestroyed: boolean;
  decideWinnerByCrownsAtTimeout: boolean;
  useTowerHpTieBreak: boolean;

  maxElixir: number;
  baseElixirPerSecond: number;
  startingElixir: number;
  normalElixirMultiplier: number;
  enableDoubleElixir: boolean;
  doubleElixirStartAt: number;
  doubleElixirMultiplier: number;
  enableTripleElixir: boolean;
  tripleElixirMultiplier: number;
  tripleElixirStartAt: number;

  defaultWinnerTrophyDelta: number;
  defaultLoserTrophyDelta: number;
  drawTrophyDelta: number;
  trophyRules: TrophyRuleConfig[];
}

interface CrownSnapshot {
  player1Crowns: number;
  player2Crowns: number;
  player1EnemyPrincessDestroyed: number;
  player2EnemyPrincessDestroyed: number;
  player1EnemyKingDestroyed: boolean;
  player2EnemyKingDestroyed: boolean;
}

/**
 * @summary Minimum HP-fraction gap for a tower tie-break to count as decisive.
 * Guards float noise so two untouched teams read as a genuine tie instead of
 * being split by rounding.
 */
const TOWER_TIE_BREAK_EPSILON = 1e-6;

export interface TrophyOutcome {
  winnerTeam: BattleTeam | null;
  player1Delta: number;
  player2Delta: number;
  player1Crowns: number;
  player2Crowns: number;
  player1ThreeCrownWin: boolean;
  player2ThreeCrownWin: boolean;
  princessDestroyedByWinner: number;
  kingDestroyedByWinner: boolean;
  ruleMatched: boolean;
}

/**
 * BattleSession
 * --------------------------------------------------------
 * High-level manager responsible for:
 * - Elixir economy
 * - Card play validation (deck, stats, elixir, grid placement)
 * - Forwarding actions to BattleSimulation (units + spells)
 * - Exposing runtime stats
 * - Logging events
 *
 * IMPORTANT:
 * This class does NOT run automatically. The room must call:
 *  - enableStart() once all clients sent client_ready
 *  - step(dt) every tick
 */
export class BattleSession {
  readonly match: BattleMatch;
  readonly sim: BattleSimulation;
  readonly gameplay: GameplaySettingsConfig;
  readonly modeRules: ResolvedBattleModeRules;
  private readonly unitCatalog: UnitCatalog;

  private readonly playerByTeam = new Map<BattleTeam, PlayerBattleState>();
  private readonly pendingEvents: BattleEvent[] = [];
  /** Capped event history to prevent unbounded memory growth during long matches. */
  private readonly eventHistory: BattleEvent[] = [];
  private static readonly MAX_EVENT_HISTORY = 1000;
  private resultOverride: BattleResult | null = null;
  private currentMatchDurationForClient = 180;
  private overtimeStarted = false;
  /** Crowns each team held when overtime started (sudden-death baseline). */
  private overtimeStartCrowns: CrownSnapshot | null = null;
  private matchEndLogged = false;

  /** Prevents simulation from running before all clients are ready. */
  private canStart = false;

  static resolveModeRules(
    gameplay: GameplaySettingsConfig,
    requestedModeId?: string | null,
  ): ResolvedBattleModeRules {
    const safe = <T>(value: T | null | undefined, fallback: T): T =>
      value === undefined || value === null ? fallback : value;

    const asFinite = (value: unknown, fallback: number): number => {
      const n = Number(value);
      return Number.isFinite(n) ? n : fallback;
    };

    const resolveModeFromList = (): GameplayModeConfig | null => {
      const modes = gameplay?.modes ?? [];
      if (modes.length === 0) return null;

      const requested = (requestedModeId ?? "").trim();
      if (requested.length > 0) {
        const byRequested = modes.find((m) => m.modeId === requested);
        if (byRequested) return byRequested;
      }

      const selected = (gameplay?.selectedModeId ?? "").trim();
      if (selected.length > 0) {
        const bySelected = modes.find((m) => m.modeId === selected);
        if (bySelected) return bySelected;
      }

      const fallback = (gameplay?.defaultModeId ?? "").trim();
      if (fallback.length > 0) {
        const byDefault = modes.find((m) => m.modeId === fallback);
        if (byDefault) return byDefault;
      }

      return modes[0] ?? null;
    };

    const mode = resolveModeFromList();

    const regularDurationSeconds = Math.max(
      10,
      asFinite(mode?.regularDurationSeconds, asFinite(gameplay?.matchDurationSeconds, 180)),
    );

    const enableOvertime = safe(mode?.enableOvertime, safe(gameplay?.enableOvertime, true));
    const overtimeDurationSeconds = enableOvertime
      ? Math.max(
          0,
          asFinite(mode?.overtimeDurationSeconds, asFinite(gameplay?.overtimeDurationSeconds, 120)),
        )
      : 0;

    const tripleDuration = Math.max(
      0,
      Math.min(
        overtimeDurationSeconds,
        asFinite(mode?.tripleElixirDurationInOvertimeSeconds, 60),
      ),
    );

    const explicitTripleStart = asFinite(gameplay?.tripleElixirStartAt, Number.POSITIVE_INFINITY);
    const fallbackTripleStart = Number.isFinite(explicitTripleStart)
      ? Math.max(0, explicitTripleStart)
      : regularDurationSeconds + Math.max(0, overtimeDurationSeconds - 60);

    const tripleElixirStartAt =
      mode != null
        ? regularDurationSeconds + overtimeDurationSeconds - tripleDuration
        : fallbackTripleStart;

    return {
      modeId:
        mode?.modeId?.trim() ||
        gameplay?.defaultModeId?.trim() ||
        gameplay?.selectedModeId?.trim() ||
        "classic_1v1",

      regularDurationSeconds,
      enableOvertime,
      overtimeDurationSeconds,
      suddenDeathInOvertime: safe(mode?.suddenDeathInOvertime, enableOvertime),
      tripleElixirDurationInOvertimeSeconds: tripleDuration,

      instantWinOnKingTowerDestroyed: safe(
        mode?.instantWinOnKingTowerDestroyed,
        safe(gameplay?.instantWinOnKingTowerDestroyed, true),
      ),
      decideWinnerByCrownsAtTimeout: safe(mode?.decideWinnerByCrownsAtTimeout, true),
      useTowerHpTieBreak: safe(mode?.useTowerHpTieBreak, safe(gameplay?.useTowerHpTieBreak, true)),

      maxElixir: Math.min(20, Math.max(1, asFinite(mode?.maxElixir, asFinite(gameplay?.maxElixir, 10)))),
      baseElixirPerSecond: Math.max(
        0.01,
        asFinite(mode?.baseElixirPerSecond, asFinite(gameplay?.baseElixirPerSecond, 1)),
      ),
      startingElixir: Math.max(0, asFinite(mode?.startingElixir, asFinite(gameplay?.startingElixir, 5))),
      normalElixirMultiplier: Math.max(
        0,
        asFinite(mode?.normalElixirMultiplier, asFinite(gameplay?.normalElixirMultiplier, 1)),
      ),
      enableDoubleElixir: safe(mode?.enableDoubleElixir, safe(gameplay?.enableDoubleElixir, true)),
      doubleElixirStartAt: Math.max(
        0,
        asFinite(mode?.doubleElixirStartAt, asFinite(gameplay?.doubleElixirStartAt, 120)),
      ),
      doubleElixirMultiplier: Math.max(
        0,
        asFinite(mode?.doubleElixirMultiplier, asFinite(gameplay?.doubleElixirMultiplier, 2)),
      ),
      enableTripleElixir: safe(mode?.enableTripleElixir, safe(gameplay?.enableTripleElixir, false)),
      tripleElixirMultiplier: Math.max(
        0,
        asFinite(mode?.tripleElixirMultiplier, asFinite(gameplay?.tripleElixirMultiplier, 3)),
      ),
      tripleElixirStartAt,

      defaultWinnerTrophyDelta: asFinite(mode?.defaultWinnerTrophyDelta, 30),
      defaultLoserTrophyDelta: asFinite(mode?.defaultLoserTrophyDelta, -30),
      drawTrophyDelta: asFinite(mode?.drawTrophyDelta, 0),
      trophyRules: mode?.trophyRules ?? [],
    };
  }

  static getHardLimitSeconds(
    gameplay: GameplaySettingsConfig,
    requestedModeId?: string | null,
  ): number {
    const mode = BattleSession.resolveModeRules(gameplay, requestedModeId);
    return mode.enableOvertime
      ? mode.regularDurationSeconds + mode.overtimeDurationSeconds
      : mode.regularDurationSeconds;
  }

  static getInitialDurationForClient(
    gameplay: GameplaySettingsConfig,
    requestedModeId?: string | null,
  ): number {
    const mode = BattleSession.resolveModeRules(gameplay, requestedModeId);
    return mode.regularDurationSeconds;
  }

  /**
   * Optional replay recorder. When set, every accepted playCard is also
   * captured into the in-memory buffer for end-of-match persistence.
   * Setting it after the match starts is supported - only inputs from
   * that point on are recorded.
   */
  private replay: ReplayCapture | null = null;

  /** Attaches a replay recorder. No-op if already set. */
  attachReplay(replay: ReplayCapture): void {
    if (this.replay) return;
    this.replay = replay;
  }

  /** Returns the active replay recorder (or null when capture is off). */
  getReplay(): ReplayCapture | null {
    return this.replay;
  }

  constructor(opts: {
    match: BattleMatch;
    sim: BattleSimulation;
    gameplay: GameplaySettingsConfig;
    /** Card levels of each seat (a player's PlayerUnit rows, or a bot's deck levels). */
    player1Units: PlayerUnitLevelSnapshot[];
    player2Units: PlayerUnitLevelSnapshot[];
    unitCatalog: UnitCatalog;
  }) {
    this.match = opts.match;
    this.sim = opts.sim;
    this.gameplay = opts.gameplay;
    this.unitCatalog = opts.unitCatalog;
    this.modeRules = BattleSession.resolveModeRules(opts.gameplay, opts.match.modeId);
    this.currentMatchDurationForClient = this.modeRules.regularDurationSeconds;

    const startingElixir = Math.min(this.modeRules.maxElixir, this.modeRules.startingElixir);

    const p1: PlayerBattleState = {
      userId: opts.match.player1.id,
      team: BattleTeam.Player1,
      deckCardIds: opts.match.player1DeckCardIds ?? [],
      unitLevels: this.buildUnitLevelMap(opts.player1Units),
      currentElixir: startingElixir,
      maxElixir: this.modeRules.maxElixir,
    };

    const p2: PlayerBattleState = {
      userId: opts.match.player2 ? opts.match.player2.id : -1,
      team: BattleTeam.Player2,
      deckCardIds: opts.match.player2DeckCardIds ?? [],
      unitLevels: this.buildUnitLevelMap(opts.player2Units),
      currentElixir: startingElixir,
      maxElixir: this.modeRules.maxElixir,
    };

    this.playerByTeam.set(BattleTeam.Player1, p1);
    if (opts.match.player2 || opts.match.isBotMatch) {
      this.playerByTeam.set(BattleTeam.Player2, p2);
    }

    // Abilities that create units (death spawn, summons, spawner buildings)
    // resolve child stats through the unit catalog owned by this session.
    // (Optional chaining: test doubles of the sim have no ability layer.)
    this.sim.abilities?.setUnitStatsResolver((unitId, level) => {
      const childDef = this.unitCatalog.findById(unitId);
      if (!childDef) return null;
      try {
        return this.buildRuntimeStats(childDef, level);
      } catch {
        return null;
      }
    });

    // Elixir Collector payouts land in this session's elixir bars
    // (Buildings/ElixirCollectorSystem). Returns the elixir actually granted.
    this.sim.buildings?.setElixirHost((team, amount) => {
      const state = this.playerByTeam.get(team);
      if (!state || !(amount > 0)) return 0;
      const before = state.currentElixir;
      state.currentElixir = Math.min(state.maxElixir, before + amount);
      return Math.max(0, state.currentElixir - before);
    });
  }

  // ---------------------------------------------------------------------------
  // Start control
  // ---------------------------------------------------------------------------

  /** Allows simulation + elixir updates to begin. */
  enableStart(): void {
    this.canStart = true;
  }

  /** True once the battle was allowed to start (read by the room's force-start watchdog). */
  get startEnabled(): boolean {
    return this.canStart;
  }

  /** Returns true if the session is allowed to progress the battle. */
  private canRun(): boolean {
    return this.canStart === true;
  }

  // ---------------------------------------------------------------------------
  // Results
  // ---------------------------------------------------------------------------

  /** Returns the current battle result from the simulation. */
  getResult(): BattleResult {
    return this.resultOverride ?? this.sim.getResult();
  }

  getCurrentMatchDurationSecondsForClient(): number {
    return this.currentMatchDurationForClient;
  }

  getTrophyOutcome(result?: BattleResult): TrophyOutcome {
    const resolved = result ?? this.getResult();
    // Result crown included (Towers/ResultCrown): a tiebreak win is 1 crown.
    const crowns = this.getResultCrownSnapshot(resolved);

    const base: TrophyOutcome = {
      winnerTeam: resolved.winnerTeam,
      player1Delta: 0,
      player2Delta: 0,
      player1Crowns: crowns.player1Crowns,
      player2Crowns: crowns.player2Crowns,
      player1ThreeCrownWin: crowns.player1Crowns >= 3,
      player2ThreeCrownWin: crowns.player2Crowns >= 3,
      princessDestroyedByWinner: 0,
      kingDestroyedByWinner: false,
      ruleMatched: false,
    };

    if (resolved.winnerTeam === null) {
      base.player1Delta = this.modeRules.drawTrophyDelta;
      base.player2Delta = this.modeRules.drawTrophyDelta;
      return base;
    }

    const winnerIsP1 = resolved.winnerTeam === BattleTeam.Player1;
    const princessDestroyed = winnerIsP1
      ? crowns.player1EnemyPrincessDestroyed
      : crowns.player2EnemyPrincessDestroyed;

    const kingDestroyed = winnerIsP1
      ? crowns.player1EnemyKingDestroyed
      : crowns.player2EnemyKingDestroyed;

    let winnerDelta = this.modeRules.defaultWinnerTrophyDelta;
    let loserDelta = this.modeRules.defaultLoserTrophyDelta;
    let matched = false;

    for (const rule of this.modeRules.trophyRules) {
      if (!rule) continue;
      if (rule.princessTowersDestroyed !== princessDestroyed) continue;
      if (!!rule.kingTowerDestroyed !== !!kingDestroyed) continue;

      winnerDelta = Number.isFinite(rule.winnerDelta)
        ? rule.winnerDelta
        : winnerDelta;
      loserDelta = Number.isFinite(rule.loserDelta)
        ? rule.loserDelta
        : loserDelta;
      matched = true;
      break;
    }

    base.player1Delta = winnerIsP1 ? winnerDelta : loserDelta;
    base.player2Delta = winnerIsP1 ? loserDelta : winnerDelta;
    base.princessDestroyedByWinner = princessDestroyed;
    base.kingDestroyedByWinner = kingDestroyed;
    base.ruleMatched = matched;

    return base;
  }

  private updateResultFlow(): void {
    if (this.resultOverride) return;

    const simResult = this.sim.getResult();
    if (simResult.winnerTeam !== null || simResult.reason !== "none") {
      if (simResult.reason === "time_out") {
        this.forceResult(this.resolveTimeoutResult("time_out"));
      } else {
        this.forceResult(simResult);
      }
      return;
    }

    const elapsed = this.sim.elapsedSeconds;

    if (!this.overtimeStarted && elapsed >= this.modeRules.regularDurationSeconds) {
      const crowns = this.getCrownSnapshot();
      const winnerByCrowns = this.modeRules.decideWinnerByCrownsAtTimeout
        ? this.decideWinnerByCrowns(crowns)
        : null;

      if (winnerByCrowns !== null) {
        this.forceResult({ winnerTeam: winnerByCrowns, reason: "time_out" });
        return;
      }

      if (this.modeRules.enableOvertime && this.modeRules.overtimeDurationSeconds > 0) {
        this.overtimeStarted = true;
        this.overtimeStartCrowns = crowns;
        this.currentMatchDurationForClient =
          this.modeRules.regularDurationSeconds + this.modeRules.overtimeDurationSeconds;
      } else {
        this.forceResult(this.resolveTimeoutResult("time_out"));
        return;
      }
    }

    if (this.overtimeStarted) {
      const overtimeEnd =
        this.modeRules.regularDurationSeconds + this.modeRules.overtimeDurationSeconds;

      // Sudden death: the first crown taken during overtime ends the match
      // immediately in favour of the team that took it.
      if (this.modeRules.suddenDeathInOvertime) {
        const winnerBySuddenDeath = this.decideWinnerBySuddenDeath();
        if (winnerBySuddenDeath !== null) {
          this.forceResult({ winnerTeam: winnerBySuddenDeath, reason: "sudden_death" });
          return;
        }
      }

      if (elapsed >= overtimeEnd) {
        this.forceResult(this.resolveTimeoutResult("time_out"));
      }
    }
  }

  private forceResult(result: BattleResult): void {
    this.resultOverride = result;
  }

  private resolveTimeoutResult(reason: BattleResult["reason"]): BattleResult {
    const crowns = this.getCrownSnapshot();

    if (this.modeRules.decideWinnerByCrownsAtTimeout) {
      const winnerByCrowns = this.decideWinnerByCrowns(crowns);
      if (winnerByCrowns !== null) {
        return { winnerTeam: winnerByCrowns, reason };
      }
    }

    if (this.modeRules.useTowerHpTieBreak) {
      const winnerByHp = this.decideWinnerByTowerHp();
      if (winnerByHp !== null) {
        return { winnerTeam: winnerByHp, reason };
      }

      // Second pass: whoever pushed a single enemy tower closest to death.
      const winnerByClosestTower = this.decideWinnerByClosestTower();
      if (winnerByClosestTower !== null) {
        return { winnerTeam: winnerByClosestTower, reason };
      }
    }

    // Both teams performed identically down to per-tower HP fractions (most
    // commonly: nobody chipped a single tower all match). There is no fair
    // winner here, so this is a real draw (never a fixed side: that biased every
    // perfectly even match, including bot matches, where the human is Player1).
    return { winnerTeam: null, reason };
  }

  private decideWinnerByCrowns(crowns: CrownSnapshot): BattleTeam | null {
    if (crowns.player1Crowns > crowns.player2Crowns) {
      return BattleTeam.Player1;
    }

    if (crowns.player2Crowns > crowns.player1Crowns) {
      return BattleTeam.Player2;
    }

    return null;
  }

  /**
   * @summary Sudden death: the team that took more crowns SINCE overtime
   * started wins on the spot. Overtime normally starts with crowns tied (a
   * crown lead at regular time already ended the match), so the first crown
   * taken decides it. Measuring from the overtime-start baseline keeps the
   * rule right when a mode turns off decideWinnerByCrownsAtTimeout and
   * overtime begins with a crown lead.
   */
  private decideWinnerBySuddenDeath(): BattleTeam | null {
    const crowns = this.getCrownSnapshot();
    const start = this.overtimeStartCrowns;
    const p1Taken = crowns.player1Crowns - (start?.player1Crowns ?? 0);
    const p2Taken = crowns.player2Crowns - (start?.player2Crowns ?? 0);

    if (p1Taken > p2Taken) return BattleTeam.Player1;
    if (p2Taken > p1Taken) return BattleTeam.Player2;
    return null;
  }

  /**
   * @summary Tie-break on REMAINING TOWER HP FRACTION, not on absolute HP.
   * The two teams can field different max HP pools (e.g. tower levels), and
   * summing raw HP would hand the win to whoever simply owned the bigger
   * towers, even when they had taken proportionally more damage.
   */
  private decideWinnerByTowerHp(): BattleTeam | null {
    let p1Hp = 0;
    let p1MaxHp = 0;
    let p2Hp = 0;
    let p2MaxHp = 0;

    for (const tower of this.sim.towers.values()) {
      const hp = Math.max(0, tower.hp);
      const maxHp = Math.max(1, tower.config.maxHp);
      if (tower.team === BattleTeam.Player1) {
        p1Hp += hp;
        p1MaxHp += maxHp;
      } else if (tower.team === BattleTeam.Player2) {
        p2Hp += hp;
        p2MaxHp += maxHp;
      }
    }

    const p1Fraction = p1MaxHp > 0 ? p1Hp / p1MaxHp : 0;
    const p2Fraction = p2MaxHp > 0 ? p2Hp / p2MaxHp : 0;

    if (p1Fraction - p2Fraction > TOWER_TIE_BREAK_EPSILON) return BattleTeam.Player1;
    if (p2Fraction - p1Fraction > TOWER_TIE_BREAK_EPSILON) return BattleTeam.Player2;
    return null;
  }

  /**
   * @summary Last tie-break: which team pushed a SINGLE enemy tower closest to
   * death. Resolves matches where both sides chipped the same total fraction
   * but one was genuinely one hit away from a crown.
   */
  private decideWinnerByClosestTower(): BattleTeam | null {
    // Lowest HP fraction among the towers each team was ATTACKING.
    let p1BestPush = Number.POSITIVE_INFINITY;
    let p2BestPush = Number.POSITIVE_INFINITY;

    for (const tower of this.sim.towers.values()) {
      const fraction = Math.max(0, tower.hp) / Math.max(1, tower.config.maxHp);
      if (tower.team === BattleTeam.Player2) {
        p1BestPush = Math.min(p1BestPush, fraction);
      } else if (tower.team === BattleTeam.Player1) {
        p2BestPush = Math.min(p2BestPush, fraction);
      }
    }

    if (p2BestPush - p1BestPush > TOWER_TIE_BREAK_EPSILON) return BattleTeam.Player1;
    if (p1BestPush - p2BestPush > TOWER_TIE_BREAK_EPSILON) return BattleTeam.Player2;
    return null;
  }

  /**
   * Crowns from the tower registry, Clash Battle rule (king = 3 crowns,
   * Towers/CrownRules). The raw princess/king breakdown stays intact for the
   * trophy rules; result flow, sudden death and tiebreak read the crowns.
   */
  private getCrownSnapshot(): CrownSnapshot {
    return CrownRules.snapshot(this.sim.towers.values());
  }

  /**
   * Crown snapshot with the match RESULT applied (Towers/ResultCrown): the
   * winner of a crown-less decision (HP tiebreak, opponent leaving) gets 1
   * crown. Identical to the plain snapshot while the match runs. Feeds the
   * replicated `player.crowns` (HUD / end screen) and the settlement.
   */
  getResultCrownSnapshot(result?: BattleResult): CrownSnapshot {
    return ResultCrown.apply(this.getCrownSnapshot(), result ?? this.getResult());
  }

  // ---------------------------------------------------------------------------
  // Tick update
  // ---------------------------------------------------------------------------

  /**
   * Called once per tick by the BattleRoom.
   * Applies elixir economy and advances simulation.
   */
  step(deltaSeconds: number): boolean {
    if (!this.canRun()) return false;
    if (deltaSeconds <= 0) return false;
    const before = this.getResult();
    if (before.winnerTeam !== null || before.reason !== "none") return false;

    this.updateElixir(deltaSeconds);
    // Spawner buildings + troop summons run inside the sim step
    // (Abilities/SummonSystem, phase 5c).
    this.sim.step(deltaSeconds);
    this.updateResultFlow();

    const res = this.getResult();
    if (!this.matchEndLogged && (res.winnerTeam !== null || res.reason !== "none")) {
      this.matchEndLogged = true;
      this.logEvent("match_end", {
        winnerTeam: res.winnerTeam,
        reason: res.reason,
      });
    }

    return true;
  }

  // ---------------------------------------------------------------------------
  // Card play (no lane in API - lane is resolved from cell)
  // ---------------------------------------------------------------------------

    /**
   * Attempts to play a card for the given user.
   * Throws on validation errors (deck, stats, elixir, grid placement).
   *
   * cellX/cellY are logical grid coordinates (column, row) coming from Unity.
   * deployDelaySeconds param is kept for compatibility but the server
   * uses UnitsConfig.battleStats.deployDelay as the authoritative value.
   */
  playCard(
    userId: number,
    unitId: string,
    _deployDelaySeconds: number,
    cellX: number,
    cellY: number,
  ): void {
    if (!this.canRun()) {
      throw new Error("MATCH_NOT_STARTED");
    }

    const team = this.resolveTeamOfUser(userId);
    const player = this.getPlayerState(team);

    // Deck validation.
    if (!this.isUnitInDeck(player, unitId)) {
      throw new Error("CARD_NOT_IN_DECK");
    }

    const def = this.getUnitDefinition(unitId);
    const isSpell = def.archetype === "Spell";

    const elixirCost = def.economy?.elixirCost ?? 0;
    if (elixirCost < 0) {
      throw new Error("INVALID_ELIXIR_COST");
    }
    if (player.currentElixir < elixirCost) {
      throw new Error("NOT_ENOUGH_ELIXIR");
    }

    // Placement validation. Spells follow looser rules than troops:
    // - Troops/buildings: full PlacementGrid check (own field, unlock zones, not blocked).
    // - Spells: any in-bounds cell is fair game, even enemy side, neutral bridges,
    //   and blocked cells (player just wastes the cast if they target a dead spot).
    if (isSpell) {
      this.validateInsideGridBounds(cellX, cellY);
    } else {
      this.validatePlacement(team, cellX, cellY, DeployAnywherePlacement.appliesTo(def));
      this.validateBuildingFootprint(def, team, cellX, cellY);
    }

    const level = player.unitLevels.get(unitId) ?? 1;
    const stats = this.buildRuntimeStats(def, level);

    if (featureFlags.verboseSessionLogs) {
      console.log(
        `[BattleSession] Resolved stats for unit=${unitId} level=${level} hp=${stats.maxHp} dmg=${stats.damagePerHit} atkCd=${stats.attackCooldownSeconds} move=${stats.moveSpeedCellsPerSecond} spawnCount=${(def as any).battleStats?.[0]?.spawnCount ?? "n/a"}`,
      );
    }

    // Spend elixir after all validation but before applying effects.
    player.currentElixir = Math.max(0, player.currentElixir - elixirCost);

    // Spells: no lane or unit runtime is required.
    if (isSpell) {
      this.sim.castSpell({
        team,
        unitId,
        stats,
        centerCell: { x: cellX, y: cellY },
        spellConfig: def.spell ?? null,
      });

      // Record the accepted input for replay. Capture happens AFTER all
      // validation passes so corrupt/cheating attempts never land in the
      // replay log.
      this.replay?.recordPlayCard(this.sim.currentTick, userId, unitId, cellX, cellY);

      this.logEvent("card_played", {
        userId,
        team,
        unitId,
        laneId: null,
        elixirCost,
        cellX,
        cellY,
        archetype: def.archetype,
        isSpell: true,
      });

      return;
    }

    // Troops / buildings: resolve lane and spawn one or multiple units.
    const spawnCount = Math.max(1, stats.spawnCount ?? 1);
    const spawnedUnits: NonNullable<ReturnType<BattleSimulation["spawnUnit"]>>[] = [];

    // Calculate spawn cells with circular formation and staggered delays
    const spawnCells = this.calculateMultiSpawnCells(
      cellX,
      cellY,
      spawnCount,
      team,
      DeployAnywherePlacement.appliesTo(def),
    );

    for (let i = 0; i < spawnCount; i++) {
      const spawnData = spawnCells[i] ?? { x: cellX, y: cellY, extraDelay: 0 };

      // Apply staggered deploy delay for natural movement timing
      const totalDeployDelay = stats.deployDelaySeconds + spawnData.extraDelay;

      const unit = this.sim.spawnUnit({
        team,
        unitId,
        stats,
        deployDelaySeconds: totalDeployDelay,
        spawnCell: { x: spawnData.x, y: spawnData.y },
      });

      if (!unit) {
        // If any spawn fails, stop and refund elixir.
        player.currentElixir = Math.min(
          player.maxElixir,
          player.currentElixir + elixirCost,
        );
        throw new Error("SPAWN_FAILED_NO_LANE");
      }

      spawnedUnits.push(unit);
    }

    const laneId = spawnedUnits[0]?.laneId ?? -1;

    // Replay: only record after spawn succeeded (refunded throws don't reach here).
    this.replay?.recordPlayCard(this.sim.currentTick, userId, unitId, cellX, cellY);

    this.logEvent("card_played", {
      userId,
      team,
      unitId,
      laneId,
      elixirCost,
      cellX,
      cellY,
      archetype: def.archetype,
      isSpell: false,
      spawnCount,
    });

  }

  // ---------------------------------------------------------------------------
  // Getters
  // ---------------------------------------------------------------------------

  /** Returns a copy of the events already recorded in this match. */
  getEvents(): BattleEvent[] {
    return [...this.eventHistory, ...this.pendingEvents];
  }

  /**
   * Drains pending session + simulation events in chronological order.
   */
  drainEvents(): BattleEvent[] {
    const pendingSessionEvents = this.pendingEvents.splice(0, this.pendingEvents.length);
    const simulationEvents = this.sim.drainEvents();

    if (pendingSessionEvents.length === 0 && simulationEvents.length === 0) {
      return [];
    }

    const drainedEvents = [...pendingSessionEvents, ...simulationEvents].sort(
      (left, right) => left.time - right.time,
    );

    this.eventHistory.push(...drainedEvents);
    if (this.eventHistory.length > BattleSession.MAX_EVENT_HISTORY) {
      this.eventHistory.splice(0, this.eventHistory.length - BattleSession.MAX_EVENT_HISTORY);
    }
    return drainedEvents;
  }

  /** Returns current elixir for given user. */
  getElixirForUser(userId: number): number {
    const team = this.resolveTeamOfUser(userId);
    return this.getPlayerState(team).currentElixir;
  }

  /** True when the card is a spell (server bot: spells skip the placement preference). */
  isSpellCard(unitId: string): boolean {
    return this.unitCatalog.findById(unitId)?.archetype === "Spell";
  }

  /**
   * Placement half of playCard as a query (no elixir, no side effect): used by
   * the server bot to rank candidate cells (rooms/BattleRoom/BattleRoomBot.ts).
   */
  isCardPlacementLegal(team: BattleTeam, unitId: string, cellX: number, cellY: number): boolean {
    try {
      const def = this.getUnitDefinition(unitId);
      if (def.archetype === "Spell") {
        this.validateInsideGridBounds(cellX, cellY);
      } else {
        this.validatePlacement(team, cellX, cellY, DeployAnywherePlacement.appliesTo(def));
        this.validateBuildingFootprint(def, team, cellX, cellY);
      }
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Player helpers
  // ---------------------------------------------------------------------------

  private buildUnitLevelMap(units: PlayerUnitLevelSnapshot[]): Map<string, number> {
    const map = new Map<string, number>();
    for (const u of units) {
      map.set(u.unitId, u.level);
    }
    return map;
  }

  private resolveTeamOfUser(userId: number): BattleTeam {
    if (this.match.player1.id === userId) return BattleTeam.Player1;
    if (this.match.player2 && this.match.player2.id === userId)
      return BattleTeam.Player2;
    if (this.match.isBotMatch && userId <= 0)
      return BattleTeam.Player2;
    throw new Error("USER_NOT_IN_MATCH");
  }

  private getPlayerState(team: BattleTeam): PlayerBattleState {
    const s = this.playerByTeam.get(team);
    if (!s) throw new Error("PLAYER_STATE_NOT_FOUND");
    return s;
  }

  private isUnitInDeck(player: PlayerBattleState, unitId: string): boolean {
    if (!player.deckCardIds || player.deckCardIds.length === 0) return false;
    return player.deckCardIds.includes(unitId);
  }

  private getUnitDefinition(unitId: string): UnitDefinition {
    const def = this.unitCatalog.findById(unitId);

    if (!def) {
      throw new Error("INVALID_UNIT");
    }
    return def;
  }

  // ---------------------------------------------------------------------------
  // Runtime stats generator
  // ---------------------------------------------------------------------------

  /**
 * @summary Converts a UnitDefinition + level into runtime stats for BattleSimulation.
 * @param def UnitDefinition loaded from units.json.
 * @param level Unit level used to resolve battleStats.
 * @returns Runtime stats normalized for server-side simulation.
 */
private buildRuntimeStats(def: UnitDefinition, level: number): UnitRuntimeStats {
  const battleStats = this.unitCatalog.getBattleStats(def.id, level);
  if (!battleStats) {
    throw new Error("UNIT_STATS_NOT_FOUND");
  }

  const safeNumber = (value: any, fallback = 0): number => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return n;
  };

  const worldToCells = 1.0;

  const hp = safeNumber(battleStats.hp, 0);
  const damage = safeNumber(battleStats.damage, 0);
  const attackCooldown = safeNumber(battleStats.attackCooldown, 0);

  const moveSpeedCells = safeNumber(battleStats.moveSpeed * worldToCells, 0);
  const attackRangeCells = safeNumber(battleStats.attackRange * worldToCells, 0);
  const projectileSpeedCells = safeNumber(battleStats.projectileSpeed * worldToCells, 0);
  const splashRadiusCells = safeNumber(battleStats.splashRadius * worldToCells, 0);
  const aggroRangeCells = safeNumber(battleStats.aggroRange * worldToCells, 0);

  const spawnCount = Math.max(1, safeNumber((battleStats as any).spawnCount ?? 1, 1));
  const deployDelaySeconds = safeNumber((battleStats as any).deployDelay ?? 0, 0);

  const attackAnimationDurationSeconds = Math.max(
    0,
    safeNumber((battleStats as any).attackAnimationDuration ?? 0, 0),
  );
  const rawHitFraction = safeNumber((battleStats as any).attackHitTime ?? 0.5, 0.5);
  const attackHitFraction =
    rawHitFraction > 0 ? Math.min(1, rawHitFraction) : 0.5;
  const rawFirstHitFraction = safeNumber((battleStats as any).firstAttackHitTime ?? -1, -1);
  const firstAttackHitFraction =
    rawFirstHitFraction >= 0 ? Math.min(1, rawFirstHitFraction) : -1;

  const archetype = def.archetype as any;
  const movement = def.movement as any;
  const targeting = def.targeting as any;
  const preferredTarget = def.preferredTarget as any;
  const attackStyle = def.attackStyle as any;
  const damagePattern = def.damagePattern as any;

  const isRanged = attackStyle === "Projectile" || attackStyle === "Beam";

  const isBuilding =
    archetype === "Building" ||
    movement === "Static" ||
    (def.building?.forceStaticMovement ?? false);

  const hasFiniteLifetime =
    archetype === "Building" &&
    def.building &&
    typeof def.building.lifetimeSeconds === "number" &&
    def.building.lifetimeSeconds > 0;

  const buildingLifetimeSeconds = hasFiniteLifetime ? def.building!.lifetimeSeconds : null;

  return {
    level,
    maxHp: Math.max(1, hp),
    damagePerHit: Math.max(0, damage),
    attackCooldownSeconds: Math.max(0.01, attackCooldown),

    spawnCount,

    moveSpeedCellsPerSecond: moveSpeedCells,
    attackRangeCells,
    projectileSpeedCellsPerSecond: projectileSpeedCells,
    splashRadiusCells,
    aggroRangeCells,

    isRanged,
    isBuilding,
    buildingLifetimeSeconds,
    deployDelaySeconds,
    attackAnimationDurationSeconds,
    attackHitFraction,
    firstAttackHitFraction,

    isSpawner: isBuilding && (def.building?.isSpawner ?? false),
    spawnedUnitId: def.building?.spawnedUnitId || null,
    spawnInterval: safeNumber(def.building?.spawnInterval, 6),

    archetype,
    movement,
    targeting,
    preferredTarget,
    attackStyle,
    damagePattern,
    meleeSplashAroundSelf: def.meleeSplashAroundSelf === true,
    // Combat/CrownTowerDamage: share of every hit dealt to crown towers (absent = 100).
    crownTowerDamagePercent: Math.max(0, Math.min(100, safeNumber(def.crownTowerDamagePercent ?? 100, 100))),
    abilities: parseAbilityStats(def.abilities),
    // Buildings/*: footprint, decay, dead zone, hidden, inferno, elixir collector.
    buildingRules: isBuilding ? parseBuildingRules(def.building) : null,
  };
}

  // ---------------------------------------------------------------------------
  // Building spawner tick
  //
  // Moved to Abilities/SummonSystem (inside sim.step): the same loop now
  // serves spawner buildings (isSpawner/spawnedUnitId/spawnInterval) AND
  // troop summons (UnitData.abilities.summon). Child stats come from the
  // resolver installed in the constructor.
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Elixir system
  // ---------------------------------------------------------------------------

  private updateElixir(deltaSeconds: number): void {
    const baseRate = this.modeRules.baseElixirPerSecond;
    const elapsed = this.sim.elapsedSeconds;

    let multiplier = this.modeRules.normalElixirMultiplier;

    if (
      this.modeRules.enableDoubleElixir &&
      elapsed >= this.modeRules.doubleElixirStartAt
    ) {
      multiplier = Math.max(multiplier, this.modeRules.doubleElixirMultiplier);
    }

    if (
      this.modeRules.enableTripleElixir &&
      elapsed >= this.modeRules.tripleElixirStartAt
    ) {
      multiplier = Math.max(multiplier, this.modeRules.tripleElixirMultiplier);
    }

    const rate = baseRate * multiplier;
    if (rate <= 0) return;

    const deltaElixir = rate * deltaSeconds;

    for (const state of this.playerByTeam.values()) {
      state.currentElixir = Math.min(
        state.maxElixir,
        state.currentElixir + deltaElixir,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Multi-unit spawn cell calculation
  // ---------------------------------------------------------------------------

  /**
   * Calculates spawn cells for multi-unit cards (e.g., Skeletons x3, Minions x3).
   * Distributes units in a CIRCULAR formation around the base cell.
   * Returns cells with staggered deploy delays for natural movement.
   */
  private calculateMultiSpawnCells(
    baseCellX: number,
    baseCellY: number,
    spawnCount: number,
    team: BattleTeam,
    deployAnywhere = false,
  ): { x: number; y: number; extraDelay: number }[] {
    if (spawnCount <= 1) {
      return [{ x: baseCellX, y: baseCellY, extraDelay: 0 }];
    }

    const map = this.sim.map;
    const nav = this.sim.navMesh;
    const towerState = this.sim.getTowerUnlockState();
    const cells: { x: number; y: number; extraDelay: number }[] = [];
    const usedCells = new Set<string>();

    // Helper to check if a cell is valid for spawning
    const isValidCell = (x: number, y: number): boolean => {
      const rx = Math.round(x);
      const ry = Math.round(y);
      if (rx < 0 || rx >= map.width || ry < 0 || ry >= map.height) return false;
      const key = `${rx},${ry}`;
      if (usedCells.has(key)) return false;
      if (!nav.isWalkableCell({ x: rx, y: ry })) return false;
      if (deployAnywhere) return DeployAnywherePlacement.canDeployAt(map, { x: rx, y: ry });
      try {
        return BattleMapAdapter.canTeamPlaceAt(map, team, { x: rx, y: ry }, towerState);
      } catch {
        return false;
      }
    };

    // Calculate staggered delay for this unit index
    const tuning = resolveBattleTuning(this.gameplay);
    const getStaggeredDelay = (index: number): number => {
      const baseDelay = index * tuning.multiSpawnDelayBase;
      const variance = (Math.random() - 0.5) * 2 * tuning.multiSpawnDelayVariance;
      return Math.max(0, baseDelay + variance);
    };

    // Generate CIRCULAR formation offsets
    const circularOffsets = this.generateCircularOffsets(spawnCount, tuning.multiSpawnRadius);

    // First unit at center
    cells.push({ x: baseCellX, y: baseCellY, extraDelay: getStaggeredDelay(0) });
    usedCells.add(`${baseCellX},${baseCellY}`);

    // Place remaining units in circular pattern
    for (let i = 0; i < circularOffsets.length && cells.length < spawnCount; i++) {
      const offset = circularOffsets[i];
      const x = Math.round(baseCellX + offset.x);
      const y = Math.round(baseCellY + offset.y);

      if (isValidCell(x, y)) {
        cells.push({ x, y, extraDelay: getStaggeredDelay(cells.length) });
        usedCells.add(`${x},${y}`);
      }
    }

    // Fallback: expanding ring search if circular placement failed
    if (cells.length < spawnCount) {
      const fallbackRings = tuning.multiSpawnFallbackRings;
      for (let ring = 1; ring <= fallbackRings && cells.length < spawnCount; ring++) {
        const ringOffsets = this.generateCircularOffsets(8 * ring, ring);
        for (const offset of ringOffsets) {
          if (cells.length >= spawnCount) break;
          const x = Math.round(baseCellX + offset.x);
          const y = Math.round(baseCellY + offset.y);
          if (isValidCell(x, y)) {
            cells.push({ x, y, extraDelay: getStaggeredDelay(cells.length) });
            usedCells.add(`${x},${y}`);
          }
        }
      }
    }

    // Final fallback: stack at base cell
    while (cells.length < spawnCount) {
      cells.push({ x: baseCellX, y: baseCellY, extraDelay: getStaggeredDelay(cells.length) });
    }

    if (featureFlags.verboseSessionLogs) {
      console.log(
        `[BattleSession] Multi-spawn CIRCULAR: count=${spawnCount} base=(${baseCellX},${baseCellY}) ` +
        `cells=${cells.map(c => `(${c.x},${c.y})+${c.extraDelay.toFixed(2)}s`).join(", ")}`
      );
    }

    return cells;
  }

  /**
   * Generates circular formation offsets evenly distributed around center.
   * @param count Number of positions to generate
   * @param radius Distance from center in cells
   */
  private generateCircularOffsets(count: number, radius: number): { x: number; y: number }[] {
    const offsets: { x: number; y: number }[] = [];
    const angleStep = (2 * Math.PI) / count;

    // Start at random angle for visual variety
    const startAngle = Math.random() * Math.PI * 2;

    for (let i = 0; i < count; i++) {
      const angle = startAngle + (i * angleStep);
      offsets.push({
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      });
    }

    return offsets;
  }

  // ---------------------------------------------------------------------------
  // Grid placement validation
  // ---------------------------------------------------------------------------

  /**
   * Cheap bounds-only check used by spells. Spells can be cast on enemy
   * side, neutral bridges, blocked cells, etc. - the only hard rule is
   * that the cell must exist on the map. Players who target a useless
   * cell just burn elixir for nothing.
   */
  private validateInsideGridBounds(cellX: number, cellY: number): void {
    const map = this.sim.map;
    if (
      cellX < 0 ||
      cellX >= map.width ||
      cellY < 0 ||
      cellY >= map.height
    ) {
      throw new Error("INVALID_CELL_COORDS");
    }
  }

  /**
   * Multi-cell buildings: every footprint cell must be legal for the team
   * (Buildings/BuildingPlacementRules), not only the anchor validatePlacement
   * already checked. No-op for troops and one-cell buildings.
   */
  private validateBuildingFootprint(
    def: UnitDefinition,
    team: BattleTeam,
    cellX: number,
    cellY: number,
  ): void {
    const rules = def.archetype === "Building" ? parseBuildingRules(def.building) : null;
    if (!rules || (rules.footprintWidth <= 1 && rules.footprintHeight <= 1)) return;

    const result = BuildingPlacementRules.validate(
      this.sim.map,
      team,
      { x: cellX, y: cellY },
      rules.footprintWidth,
      rules.footprintHeight,
      this.sim.getTowerUnlockState(),
    );
    if (result !== "ok") {
      throw new Error("PLACEMENT_FOOTPRINT_BLOCKED");
    }
  }

  /**
   * Validates if a team is allowed to place a unit at the given grid cell,
   * mirroring PlacementGrid.CanTeamPlaceAt logic from Unity. A deploy-anywhere
   * troop only needs a walkable cell (Navigation/DeployAnywherePlacement).
   */
  private validatePlacement(
    team: BattleTeam,
    cellX: number,
    cellY: number,
    deployAnywhere = false,
  ): void {
    const map = this.sim.map;
    const width = map.width;
    const height = map.height;

    if (
      cellX < 0 ||
      cellX >= width ||
      cellY < 0 ||
      cellY >= height
    ) {
      throw new Error("INVALID_CELL_COORDS");
    }

    if (!map.categories || map.categories.length !== width * height) {
      // Fail-safe: reject placement if we do not have categories.
      throw new Error("GRID_CATEGORIES_NOT_AVAILABLE");
    }

    if (deployAnywhere) {
      if (!DeployAnywherePlacement.canDeployAt(map, { x: cellX, y: cellY })) {
        throw new Error("PLACEMENT_NOT_ALLOWED");
      }
      return;
    }

    const towerState = this.sim.getTowerUnlockState();
    const canPlace = BattleMapAdapter.canTeamPlaceAt(
      map,
      team,
      { x: cellX, y: cellY },
      towerState,
    );

    if (!canPlace) {
      throw new Error("PLACEMENT_NOT_ALLOWED");
    }
  }

  // ---------------------------------------------------------------------------
  // Event log
  // ---------------------------------------------------------------------------

  private logEvent(type: BattleSessionEventType, payload: any): void {
    const ev: BattleEvent = {
      time: this.sim.elapsedSeconds,
      type,
      payload,
    };
    this.pendingEvents.push(ev);
  }
}
