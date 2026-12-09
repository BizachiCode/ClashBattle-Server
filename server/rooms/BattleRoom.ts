// src/rooms/BattleRoom.ts

import { Room, Client } from "colyseus";
import { In } from "typeorm";
import {
  PlayerBattleState,
  BattleRoomState,
} from "./Schema/BattleRoomSchema.js";
import { BattleRoomClientMessageHandler } from "./BattleRoom/BattleRoomClientMessageHandler.js";
import { BattleRoomPlayCardHandler } from "./BattleRoom/BattleRoomPlayCardHandler.js";
import { BattleRoomStateSynchronizer } from "./BattleRoom/BattleRoomStateSynchronizer.js";
import { BattleRoomCombatFeedback } from "./BattleRoom/BattleRoomCombatFeedback.js";
import { UnitStoreCatalog } from "../modules/Adapters/UnitStoreCatalog.js";

import {
  battleRoomConfig,
  battleRealtimeConfig,
  featureFlags,
  isProduction,
  scalingConfig,
} from "../config.js";
import { AppDataSource } from "../database.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { AuthService } from "../modules/Services/AuthService.js";
import { DataStore } from "../modules/Store/DataStore.js";
import { getProgressService } from "../modules/Factories/ProgressFactory.js";
import { getBattlePassProgressService } from "../modules/Factories/BattlePassFactory.js";
import { getChestSlotProgressService } from "../modules/Factories/ChestSlotFactory.js";
import { getVictoryGoldProgressService } from "../modules/Factories/VictoryGoldFactory.js";
import { getFriendStatusService } from "../modules/Factories/FriendFactory.js";
import {
  BattleMatchSettlementService,
  BattleMatchSettlementSummary,
} from "../modules/Services/BattleMatchSettlementService.js";
import {
  TelemetryEventCategory,
  TelemetryEventName,
} from "../modules/Telemetry/TelemetryEventCatalog.js";
import { trackServerTelemetryEvent } from "../modules/Telemetry/ServerTelemetry.js";

import { BattleMatch, BattleMatchStatus } from "../entities/BattleMatch.js";
import {
  MatchmakingTicket,
  MatchmakingTicketStatus,
} from "../entities/MatchmakingTicket.js";
import { PlayerUnit } from "../entities/PlayerUnit.js";
import { User } from "../entities/User.js";

import { BattleSimulation } from "../modules/BattleSimulation/BattleSimulation.js";
import { BattleEvent } from "../modules/BattleSimulation/Events/BattleSimulationEvents.js";
import {
  ABILITY_EVENT_MESSAGE,
  forwardAbilityEvents,
  isSnapshotCriticalAbilityEvent,
} from "../modules/BattleSimulation/Abilities/AbilityEvents.js";
import { BattleSession } from "../modules/BattleSimulation/Session/BattleSession.js";
import { CombatTelemetry } from "../modules/BattleSimulation/Combat/CombatTelemetry.js";
import { ReplayCapture } from "../modules/Replay/ReplayCapture.js";
import { makeLogger } from "../modules/Logger/index.js";
import {
  battleRoomsGauge,
  matchDurationHistogram,
  matchesEndedCounter,
  tickDurationHistogram,
} from "../modules/Metrics/index.js";
import { BattleMapAdapter } from "../modules/BattleSimulation/Navigation/BattleMapAdapter.js";
import { BattleResult, BattleTeam, UnitState } from "../modules/BattleSimulation/Session/BattleTypes.js";
import { GameplaySettingsConfig } from "../modules/DTOs/GameplaySettingsDTO.js";
import {
  BattleTuning,
  resolveBattleTuning,
} from "../modules/BattleSimulation/Session/BattleTuning.js";
import { BattleRoomBot, botUnitLevels, parseBotPersonality } from "./BattleRoom/BattleRoomBot.js";

import {
  BattlePassAwardPayload,
  BattleEmotePayload,
  ClientReadyPayload,
  PlayCardPayload,
  VictoryGoldAwardPayload,
} from "../modules/DTOs/BattleProtocolDTO.js";

/**
 * How long a battle room waits for its first player before it cancels the
 * match and disposes itself (nobody consumed the match: crashed client,
 * reverted pairing, a client that ignores the match).
 */
const NEVER_JOINED_ROOM_TIMEOUT_MS = 120_000;

interface BattleRoomRuntimeDiagnosticsPayload {
  roomId: string;
  matchId: string | null;
  region: string;
  modeId: string | null;
  arenaId: string | null;
  clients: number;
  stressBotVsBot: boolean;
  simElapsedSeconds: number;
  serverTick: number;
  entities: {
    units: number;
    towers: number;
    spells: number;
  };
  traffic: {
    estimatedStateBytes: number;
    estimatedOutgoingTotalBytes: number;
    estimatedIncomingTotalBytes: number;
    estimatedOutgoingBps: number;
    estimatedIncomingBps: number;
  };
  timing: {
    sampleCount: number;
    avgStepMs: number;
    p50StepMs: number;
    p95StepMs: number;
    p99StepMs: number;
    maxStepMs: number;
    catchUpBursts: number;
    catchUpTicksTotal: number;
    catchUpHardLimitHits: number;
    catchUpSuppressedLogs: number;
    lastCatchUpProcessedTicks: number;
    lastCatchUpAccumulatorMs: number;
  };
}

export class BattleRoom extends Room<BattleRoomState> {
  private authService!: AuthService;
  private readonly matchRepo = AppDataSource.getRepository(BattleMatch);
  private readonly ticketRepo = AppDataSource.getRepository(MatchmakingTicket);
  private readonly playerUnitRepo = AppDataSource.getRepository(PlayerUnit);
  private readonly stateSynchronizer = new BattleRoomStateSynchronizer();
  /** Per-match combat counters fed from the simulation event stream. */
  private readonly combatTelemetry = new CombatTelemetry();
  /** Realtime combat feedback on the wire: "combat_hits" batch + "unit_died". */
  private readonly combatFeedback = new BattleRoomCombatFeedback(
    (type, payload) => this.broadcast(type, payload),
  );
  private readonly settlementService = new BattleMatchSettlementService(
    this.matchRepo,
    this.ticketRepo,
    getProgressService(),
    getBattlePassProgressService(),
    getChestSlotProgressService(),
    getVictoryGoldProgressService(),
  );

  private match!: BattleMatch;
  private roomRegion = scalingConfig.region;
  private gameplay!: GameplaySettingsConfig;
  private modeId = "classic_1v1";

  private session!: BattleSession;

  private hasEnded = false;

  /** Set on the first successful join; the orphan reaper only collects rooms nobody entered. */
  private everJoined = false;

  /** Wall-clock ms when a player was first seen ready while the match had not started (0 = none). */
  private firstReadyAtMs = 0;

  /** Accumulator for periodic unit movement diagnostics. */
  private movementLogAccumulator = 0;
  private readonly movementLogIntervalSeconds = 1;

  /**
   * Tracks which Colyseus clients have already sent "client_ready".
   * The battle simulation only starts when all mapped players are ready.
   */
  private readonly clientMessageHandler = new BattleRoomClientMessageHandler({
    getMatch: () => this.match,
    getSession: () => this.session,
    getPlayerState: (sessionId) => this.state.players.get(sessionId),
    getPlayerStates: () => this.state.players.values(),
    recordIncomingPayload: (payload) => this.recordIncomingPayload(payload),
    recordOutgoingPayload: (payload, recipients) =>
      this.recordOutgoingPayload(payload, recipients),
    broadcastBattleEmote: (payload) => {
      this.broadcast("battle_emote", payload);
      // Replays show the same bubbles (emote input, played back by the client).
      this.session?.getReplay()?.recordEmote(this.serverTick, payload.userId, payload.emojiId);
    },
    getClientCount: () => this.clients.length,
  });

  /** Tick interval in ms for the simulation loop - always at most half the tick period for timely processing. */
  private readonly simulationIntervalMs = Math.max(1, Math.min(20, Math.floor((1000 / battleRealtimeConfig.tickRate) / 2)));

  /** Stable network tick rate (TPS) for authoritative snapshots. */
  private readonly tickRate = battleRealtimeConfig.tickRate;

  /** Optional decoupled network snapshot rate (<= tickRate). */
  private readonly netTickRate = battleRealtimeConfig.netTickRate;

  private readonly tickIntervalMs = 1000 / this.tickRate;
  private readonly netIntervalMs = 1000 / this.netTickRate;

  private tickAccumulatorMs = 0;
  private netAccumulatorMs = 0;
  private serverTick = 0;
  /** Reduced from 3 to 2 to minimize burst processing and ensure timely death sync. */
  private readonly maxCatchUpTicks = battleRoomConfig.maxCatchUpTicks;
  private emptyRoomGraceMs = battleRoomConfig.emptyRoomGraceBaseMs;
  private emptyRoomTimeout: { clear: () => void } | null = null;

  // Server-side bots (rooms/BattleRoom/BattleRoomBot.ts): the bot seat of a bot
  // match, or both seats in the stress bot-vs-bot mode. Tuning comes from the
  // exported GameplaySettings (Session/BattleTuning).
  private stressBotVsBot = false;
  private bots: BattleRoomBot[] = [];
  private tuning: BattleTuning = resolveBattleTuning(null);
  private readonly playCardHandler = new BattleRoomPlayCardHandler({
    isRoomActive: () => !this.hasEnded,
    getSession: () => this.session,
    getMatch: () => this.match,
    getPlayerState: (sessionId) => this.state.players.get(sessionId),
    isClientReady: (sessionId) => this.clientMessageHandler.isClientReady(sessionId),
    getInitialCardPlayDelaySeconds: () => this.getInitialCardPlayDelaySeconds(),
    // Unused by BattleSession.playCard: the deploy delay is each card's own
    // UnitData deployDelay (units.json). Kept for the handler's signature.
    getDefaultDeployDelaySeconds: () => 0,
    getServerTick: () => this.serverTick,
    recordIncomingPayload: (payload) => this.recordIncomingPayload(payload),
    recordOutgoingPayload: (payload, recipients) =>
      this.recordOutgoingPayload(payload, recipients),
    trackBattleTelemetry: (eventName, severity, payload, userId) =>
      this.trackBattleTelemetry(eventName, severity, payload, userId),
    verboseInputLogs: featureFlags.verboseInputLogs,
    playCardRateWindowMs: battleRealtimeConfig.playCardWindowMs,
    playCardBurstLimitPerWindow: battleRealtimeConfig.playCardBurstLimitPerWindow,
    playCardMinIntervalMs: battleRealtimeConfig.playCardMinIntervalMs,
    playCardRecentRequestCacheSize: battleRealtimeConfig.playCardRequestCacheSize,
    playCardViolationWindowMs: battleRealtimeConfig.playCardViolationWindowMs,
    playCardMaxViolationsInWindow: battleRealtimeConfig.playCardMaxViolationsInWindow,
    playCardBlockMs: battleRealtimeConfig.playCardBlockMs,
  });
  private readonly runtimeTrafficSampleIntervalMs = 1000;
  private lastRuntimeTrafficSampleAtMs = Date.now();
  private estimatedStateBytes = 0;
  private estimatedOutgoingTotalBytes = 0;
  private estimatedIncomingTotalBytes = 0;
  private estimatedOutgoingWindowBytes = 0;
  private estimatedIncomingWindowBytes = 0;
  private estimatedOutgoingBps = 0;
  private estimatedIncomingBps = 0;
  private readonly stressHeadlessModeEnabled = battleRoomConfig.stressHeadlessMode;
  private readonly stressHeadlessSnapshotIntervalMs =
    battleRoomConfig.stressHeadlessSnapshotIntervalMs;
  private readonly catchUpLogIntervalMs = battleRoomConfig.catchUpLogIntervalMs;
  private readonly catchUpLogMinTicks = battleRoomConfig.catchUpLogMinTicks;
  private lastCatchUpLogAtMs = 0;
  private suppressedCatchUpLogs = 0;
  private totalCatchUpBursts = 0;
  private totalCatchUpTicks = 0;
  private catchUpHardLimitHits = 0;
  private lastCatchUpProcessedTicks = 0;
  private lastCatchUpAccumulatorMs = 0;
  private readonly tickStepDurationSamples = new Float64Array(180);
  private tickStepDurationWriteIndex = 0;
  private tickStepDurationCount = 0;
  private tickStepDurationTotalMs = 0;
  private maxStepDurationMs = 0;

  // -------------------------------------------------------------------------
  // Room creation
  // -------------------------------------------------------------------------
  /** Structured logger bound to this room's matchId / roomId. */
  private log = makeLogger("BattleRoom");

  /** Server time (ms since epoch) when onCreate finished - used to compute match duration. */
  private createdAtMs = 0;

  async onCreate(options: any) {
    this.authService = getAuthService();

    const matchId = options?.matchId as string | undefined;
    if (!matchId) {
      throw new Error("MATCH_ID_REQUIRED");
    }

    // Bind the logger to this room's identity so every subsequent line
    // carries matchId/roomId automatically. Zero per-tick cost.
    this.log = this.log.child({ matchId, roomId: this.roomId });
    this.createdAtMs = Date.now();
    battleRoomsGauge.inc();

    const match = await this.matchRepo.findOne({
      where: { matchId },
      relations: ["player1", "player2"],
    });

    if (!match) {
      throw new Error("MATCH_NOT_FOUND");
    }

    if (match.status !== BattleMatchStatus.PENDING) {
      throw new Error("MATCH_ALREADY_STARTED_OR_FINISHED");
    }

    this.autoDispose = false;
    this.setSeatReservationTime(battleRoomConfig.seatReservationSeconds);
    this.roomRegion =
      (typeof options?.preferredRegion === "string"
        ? options.preferredRegion.trim().toLowerCase()
        : "") || scalingConfig.region;
    this.setMetadata({ matchId, region: this.roomRegion });

    // Gameplay settings from DataStore (exported from Unity).
    const gameplayFromStore = DataStore.getGameplaySettings?.() ?? null;
    this.gameplay = gameplayFromStore ?? ({} as GameplaySettingsConfig);

    this.modeId =
      (match.modeId ?? options?.modeId ?? this.gameplay.selectedModeId ?? this.gameplay.defaultModeId ?? "classic_1v1").trim() ||
      "classic_1v1";

    if (!match.modeId || match.modeId !== this.modeId) {
      match.modeId = this.modeId;
      await this.matchRepo.save(match);
    }

    const modeRules = BattleSession.resolveModeRules(this.gameplay, this.modeId);
    const hardLimitSeconds = BattleSession.getHardLimitSeconds(this.gameplay, this.modeId);
    const initialDurationSeconds = BattleSession.getInitialDurationForClient(this.gameplay, this.modeId);

    const matchDurationSeconds = hardLimitSeconds;
    const startingElixir = modeRules.startingElixir;
    const maxElixir = modeRules.maxElixir;
    const baseElixirPerSecond = modeRules.baseElixirPerSecond;
    // Battle tuning from the exported GameplaySettings (defaults for missing keys).
    const tuning = resolveBattleTuning(this.gameplay);

    this.emptyRoomGraceMs = Math.max(
      90_000,
      Math.floor((matchDurationSeconds + 15) * 1000),
    );

    this.match = match;
    this.tuning = tuning;

    // Grid map exported from Unity (maps_grid.json).
    const grid = DataStore.findGridMapBySceneName(match.arenaId);
    if (!grid) {
      throw new Error("GRID_MAP_NOT_FOUND_FOR_ARENA");
    }

    const { map, towers, nav } = BattleMapAdapter.fromDecodedGrid(
      match.arenaId,
      grid,
    );

    // Player units and levels for this match.
    const player1Units = await this.playerUnitRepo.find({
      where: { user: { id: match.player1.id } },
    });

    // A bot seat plays its BotProfile deck levels (bots.json), a human their cards.
    const player2Units = match.player2
      ? await this.playerUnitRepo.find({
          where: { user: { id: match.player2.id } },
        })
      : botUnitLevels(match);

    // Core battle simulation (pure in-memory).
    const sim = new BattleSimulation(
      map,
      towers,
      nav,
      matchDurationSeconds,
      this.tickRate,
      {
        tuning,
        postAttackRetargetLockSeconds: tuning.postAttackRetargetLockSeconds,
        firstAttackCooldownFraction: tuning.firstAttackCooldownFraction,
        instantWinOnKingTowerDestroyed: modeRules.instantWinOnKingTowerDestroyed,
        // King activation (exported GameplaySettings; both default false = CR).
        kingTowerActiveFromStart: this.gameplay?.kingTowerActiveFromStart === true,
        activateKingTowerOnPrincessDamage:
          this.gameplay?.activateKingTowerOnPrincessDamage === true,
      },
    );

    // High-level session (elixir, card play, stats, events).
    this.session = new BattleSession({
      match,
      sim,
      gameplay: this.gameplay,
      player1Units,
      player2Units,
      unitCatalog: new UnitStoreCatalog(),
    });

    // Replay capture toggle lives ENTIRELY on Unity's gameplay settings
    // (the design-level <c>enableReplays</c> field). Defaults to true when
    // the field is missing/undefined so existing builds keep recording.
    // Server-side .env stays focused on infrastructure (DB, Redis, rate
    // limits) - gameplay flags belong to the data export.
    const replaysEnabled = (this.gameplay as any)?.enableReplays !== false;
    if (replaysEnabled) {
      // Seed is derived from the matchId hash so the same match is always
      // replayable with the same RNG sequence - even if matchId is the only
      // info we have after the match.
      const seed = hashStringToBigInt(matchId).toString();

      const participants: number[] = [];
      if (match.player1?.id) participants.push(match.player1.id);
      if (match.player2?.id) participants.push(match.player2.id);

      const replay = new ReplayCapture(
        matchId,
        seed,
        this.tickRate,
        {
          arenaId: match.arenaId,
          modeId: this.modeId,
          player1UserId: match.player1?.id ?? null,
          player2UserId: match.player2?.id ?? null,
          isBotMatch: !!match.isBotMatch,
          botNickname: match.botNickname ?? null,
        },
        participants,
        // Snapshot rate: 4 Hz (every 250ms at 20 TPS). Configurable per
        // match if you want to expose it as a gameplay setting later.
        4,
      );

      // Seed initial state so the playback engine knows decks, levels,
      // mode rules, and tower starting HP without re-querying the DB.
      replay.setInitialState({
        modeId: this.modeId,
        arenaId: match.arenaId,
        tickRate: this.tickRate,
        startingElixir,
        maxElixir,
        baseElixirPerSecond,
        matchDurationSeconds,
        // Clock the client shows until overtime starts (state.matchDurationSeconds
        // goes from this to matchDurationSeconds, the hard limit, only then).
        regularDurationSeconds: initialDurationSeconds,
        // userId per seat: replayed emotes are matched to their side by it.
        decks: {
          player1: {
            userId: match.player1?.id ?? 0,
            cards: match.player1DeckCardIds ?? [],
            levels: Object.fromEntries(
              (player1Units ?? []).map((u: any) => [u.unitId, u.level ?? 1]),
            ),
          },
          player2: {
            userId: match.player2?.id ?? 0,
            cards: match.player2DeckCardIds ?? match.botDeck?.map((c) => c.unitId) ?? [],
            levels: Object.fromEntries(
              (player2Units ?? []).map((u: any) => [u.unitId, u.level ?? 1]),
            ),
          },
        },
        towers: Array.from(sim.towers.values()).map((t) => ({
          id: t.id,
          team: t.team,
          isKing: t.config.isKing,
          maxHp: t.config.maxHp,
          cell: { x: t.config.cell.x, y: t.config.cell.y },
        })),
      });

      this.session.attachReplay(replay);
    }

    // Colyseus room state for clients (lightweight schema).
    this.setState(new BattleRoomState());
    this.state.matchId = matchId;
    this.state.matchDurationSeconds = initialDurationSeconds;
    this.state.elapsedSeconds = 0;
    this.state.tickRate = this.tickRate;
    this.state.serverTick = this.serverTick;
    this.state.serverTimeMs = 0;

    match.status = BattleMatchStatus.ACTIVE;
    match.startedAt = new Date();
    match.colyseusRoomId = this.roomId;
    await this.matchRepo.save(match);
    this.match = match;
    this.stressBotVsBot =
      options?.stressBotVsBot === true ||
      String(options?.stressBotVsBot ?? "").toLowerCase() === "true";

    // Stress mode: both teams are controlled by server bots and match starts automatically.
    const personality = parseBotPersonality(match.botPersonality);
    if (this.stressBotVsBot) {
      this.bots = [
        new BattleRoomBot(this.session, BattleTeam.Player1, match.player1.id, match.player1DeckCardIds, personality, this.tuning),
        new BattleRoomBot(this.session, BattleTeam.Player2, match.player2?.id ?? -1, match.player2DeckCardIds, personality, this.tuning),
      ];
      this.session.enableStart();
    } else if (match.isBotMatch && match.player2DeckCardIds?.length) {
      // Default bot mode (human vs server bot on team 2, user id -1).
      this.bots = [
        new BattleRoomBot(this.session, BattleTeam.Player2, -1, match.player2DeckCardIds, personality, this.tuning),
      ];
    }

    this.registerMessageHandlers();

    // Simulation loop (dt from Colyseus is in ms).
    this.setSimulationInterval(
      (deltaTime) => this.update(deltaTime),
      this.simulationIntervalMs,
    );

    // Periodic cleanup of stale anti-cheat guards for disconnected sessions.
    this.clock.setInterval(
      () => this.playCardHandler.cleanupStaleGuards(this.clients),
      battleRoomConfig.guardCleanupIntervalMs,
    );

    // A ready player must not wait forever because the opponent's client never
    // finished loading (see tryForceStart).
    this.clock.setInterval(
      () => this.tryForceStart(),
      Math.max(1000, Math.floor((battleRoomConfig.forceStartSeconds * 1000) / 6)),
    );

    // Never-joined orphan reaper. The empty-room timer is armed from onLeave,
    // so a room nobody ever joined arms nothing and, with autoDispose off,
    // would keep its intervals, driver entry and memory forever. Headless
    // bot-vs-bot stress rooms never get clients and are left alone.
    this.clock.setTimeout(() => {
      if (this.hasEnded || this.everJoined || this.stressBotVsBot) return;
      console.warn(
        `[BattleRoom] room=${this.roomId} match=${matchId} never joined, cancelling orphan room.`,
      );
      void this.endMatchAsCancelled("ROOM_NEVER_JOINED");
    }, NEVER_JOINED_ROOM_TIMEOUT_MS);

    console.log(
      `[BattleRoom] Created room=${this.roomId} for match=${matchId}`,
    );
  }

  // -------------------------------------------------------------------------
  // Force start (opponent never loaded)
  // -------------------------------------------------------------------------

  /**
   * Starts the battle once a connected player has been ready for
   * `battleRoomConfig.forceStartSeconds` while the all-ready gate never fired.
   * The missing player can still join late; their seat stays valid.
   */
  private tryForceStart(): void {
    if (this.hasEnded || !this.session || this.session.startEnabled) return;

    let anyReady = false;
    this.state.players.forEach((p) => {
      if (p && p.ready && p.connected) anyReady = true;
    });

    if (!anyReady) {
      this.firstReadyAtMs = 0;
      return;
    }

    if (this.firstReadyAtMs === 0) {
      this.firstReadyAtMs = Date.now();
      return;
    }

    const waitedMs = Date.now() - this.firstReadyAtMs;
    if (waitedMs < battleRoomConfig.forceStartSeconds * 1000) return;

    this.log.warn(
      { waitedSeconds: Math.round(waitedMs / 1000) },
      "force-starting match: opponent never sent client_ready",
    );
    this.session.enableStart();
  }

  // -------------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------------
  async onAuth(client: Client, options: any) {
    const token = options?.token as string | undefined;
    const payload = this.authService.verifyToken(token);

    if (!payload) {
      throw new Error("Unauthorized");
    }

    const userId = payload.id as number;

    const isPlayer1 = this.match.player1 && this.match.player1.id === userId;
    const isPlayer2 = this.match.player2 && this.match.player2.id === userId;

    if (!isPlayer1 && !isPlayer2) {
      throw new Error("MATCH_ACCESS_DENIED");
    }

    // Reject banned accounts here too - otherwise a player banned mid
    // match could still rejoin via their existing JWT.
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ["id", "isBanned", "bannedUntil"],
    });
    if (user?.isBanned && (!user.bannedUntil || user.bannedUntil.getTime() > Date.now())) {
      throw new Error("ACCOUNT_BANNED");
    }

    client.authData = {
      id: userId,
      email: payload.email,
    };

    return true;
  }

  // -------------------------------------------------------------------------
  // Join
  // -------------------------------------------------------------------------
  onJoin(client: Client) {
    const auth = client.authData;
    if (!auth) {
      client.leave(1000, "UNAUTHORIZED");
      return;
    }

    const userId = auth.id;
    const isPlayer1 = this.match.player1 && this.match.player1.id === userId;
    const isPlayer2 = this.match.player2 && this.match.player2.id === userId;

    if (!isPlayer1 && !isPlayer2) {
      client.leave(1000, "MATCH_ACCESS_DENIED");
      return;
    }

    this.everJoined = true;
    this.clearEmptyRoomTimeout();

    for (const sessionId of Array.from(this.state.players.keys())) {
      if (sessionId === client.sessionId) continue;
      const existing = this.state.players.get(sessionId);
      if (!existing) continue;
      if (existing.userId !== userId) continue;

      this.state.players.delete(sessionId);
      this.clientMessageHandler.clearSession(sessionId);
    }

    let playerState = this.state.players.get(client.sessionId);
    if (!playerState) {
      playerState = new PlayerBattleState();
      playerState.userId = userId;
      playerState.sessionId = client.sessionId;
      playerState.isPlayer1 = !!isPlayer1;
      playerState.connected = true;
      playerState.ready = false;
      playerState.elixir =
        this.session?.modeRules.startingElixir ?? this.gameplay.startingElixir ?? 5;

      this.state.players.set(client.sessionId, playerState);

      // Friends see "in battle" (best effort, never blocks or breaks the join).
      try {
        getFriendStatusService().onBattleJoined(userId).catch(() => undefined);
      } catch {
        /* social status is optional */
      }
    } else {
      playerState.connected = true;
    }

    this.clientMessageHandler.markJoined(client.sessionId);

    console.log(
      `[BattleRoom] Player joined userId=${userId} session=${client.sessionId}`,
    );

    this.trackBattleTelemetry(
      TelemetryEventName.BattleRoomJoinSuccess,
      "info",
      {
        sessionId: client.sessionId,
        isPlayer1: !!isPlayer1,
      },
      userId,
    );
  }

  // -------------------------------------------------------------------------
  // Leave
  // -------------------------------------------------------------------------
  async onLeave(client: Client, consented: boolean) {
    const playerState = this.state.players.get(client.sessionId);
    if (playerState) {
      playerState.connected = false;
      this.clientMessageHandler.clearBattleEmoteCooldown(playerState.userId);
    }

    // playCard guards belong to the player's session - keep them around
    // while a reconnect is possible. They're only safe to clear once we
    // know the player is NOT coming back: either the match already ended
    // (handled below) or the reconnection window times out (catch block).
    if (this.hasEnded) {
      this.playCardHandler.clearGuard(client.sessionId);
    }

    console.log(
      `[BattleRoom] onLeave user=${playerState?.userId} session=${client.sessionId} consented=${consented}`,
    );

    // Telemetry fires for ANY mid-match disconnect, consented or not.
    // The `consented` parameter is captured as a tag for diagnostics but
    // no longer gates the reconnect behaviour.
    if (!this.hasEnded && playerState?.userId) {
      this.trackBattleTelemetry(
        TelemetryEventName.BattleDisconnected,
        "warn",
        {
          sessionId: client.sessionId,
          consented,
        },
        playerState.userId,
      );
    }

    // Reconnection policy: MANDATORY for every mid-match disconnect. The
    // Colyseus `consented` flag is NOT the gate - players can close the
    // app, switch to another app, or lose network and still come back
    // within the window. The only "real" intentional leave is the
    // Surrender button (TODO: not implemented yet), which will set
    // `this.hasEnded = true` BEFORE the client leaves, routing the flow
    // through the intentional-leave throw below.
    //
    // The throw pattern also silences Colyseus's "Did you miss
    // .allowReconnection()?" framework warning on consented matches that
    // ended naturally (winner declared, surrender, time out).
    try {
      if (this.hasEnded) {
        throw new Error("intentional_leave");
      }

      await this.allowReconnection(client, 120); // 2 minute reconnect window

      // Reconnected within the window.
      if (playerState) {
        playerState.connected = true;
      }
      this.clearEmptyRoomTimeout();
      console.log(
        `[BattleRoom] Player reconnected user=${playerState?.userId} session=${client.sessionId}`,
      );
      if (playerState?.userId) {
        this.trackBattleTelemetry(
          TelemetryEventName.BattleReconnected,
          "info",
          { sessionId: client.sessionId },
          playerState.userId,
        );
      }
      return;
    } catch (err) {
      // Two cases land here:
      // - Our own `intentional_leave` throw above (match already ended)
      // - allowReconnection rejecting because the 120s window elapsed
      const isReconnectTimeout =
        !this.hasEnded && (err as Error)?.message !== "intentional_leave";

      if (isReconnectTimeout) {
        // Player gave up reconnecting (or really couldn't). Now it's safe
        // to clean up their session-level guards.
        this.playCardHandler.clearGuard(client.sessionId);

        console.log(
          `[BattleRoom] Reconnection timed out user=${playerState?.userId} session=${client.sessionId}`,
        );
        if (playerState?.userId) {
          this.trackBattleTelemetry(
            "battle_reconnect_timeout",
            "warn",
            { sessionId: client.sessionId },
            playerState.userId,
          );
        }
      }
    }

    await this.checkAutoEndOnDisconnect();
  }

  // -------------------------------------------------------------------------
  // Dispose
  // -------------------------------------------------------------------------
  async onDispose() {
    this.clearEmptyRoomTimeout();
    this.clientMessageHandler.clearAll();
    this.playCardHandler.clearAllGuards();

    if (!this.hasEnded && this.match) {
      await this.endMatchAsDraw("ROOM_DISPOSE");
    }

    battleRoomsGauge.dec();

    if (this.createdAtMs > 0) {
      const durationSeconds = Math.max(
        0,
        (Date.now() - this.createdAtMs) / 1000,
      );
      matchDurationHistogram.observe(durationSeconds);
    }

    this.log.info("room disposed");
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------
  private registerMessageHandlers(): void {
    this.onMessage<ClientReadyPayload>("client_ready", (client, msg) =>
      this.clientMessageHandler.handleClientReady(client, msg),
    );

    this.onMessage<PlayCardPayload>("play_card", (client, msg) =>
      this.playCardHandler.handle(client, msg),
    );

    this.onMessage<BattleEmotePayload>("battle_emote", (client, msg) =>
      this.clientMessageHandler.handleBattleEmote(client, msg),
    );
  }

  // -------------------------------------------------------------------------
  // Play card (no lane in payload; lane is derived from cell)
  // -------------------------------------------------------------------------

  private trackBattleTelemetry(
    eventName: string,
    severity: "debug" | "info" | "warn" | "error",
    payload?: Record<string, unknown>,
    userId?: number | null,
  ): void {
    trackServerTelemetryEvent({
      eventName,
      category: TelemetryEventCategory.Battle,
      severity,
      userId: typeof userId === "number" && userId > 0 ? userId : null,
      matchId: this.match?.matchId ?? null,
      payload: {
        roomId: this.roomId,
        ...(payload ?? {}),
      },
    });
  }

  private getInitialCardPlayDelaySeconds(): number {
    // GameplaySettings.initialCardPlayDelaySeconds (Session/BattleTuning default 2.5).
    return this.tuning.initialCardPlayDelaySeconds;
  }

  // -------------------------------------------------------------------------
  // Simulation Loop
  // -------------------------------------------------------------------------
  private async update(deltaTimeMs: number) {
    if (this.hasEnded || !this.session) return;
    const headlessStressMode = this.shouldUseHeadlessStressMode();

    const maxFrameTimeMs = this.tickIntervalMs * this.maxCatchUpTicks;
    const frameDeltaMs = Math.max(
      0,
      Math.min(deltaTimeMs, maxFrameTimeMs),
    );
    if (frameDeltaMs <= 0) return;

    this.tickAccumulatorMs += frameDeltaMs;

    let processedTicks = 0;
    let advancedTicks = 0;
    const fixedDeltaSeconds = this.tickIntervalMs / 1000;

    while (
      this.tickAccumulatorMs >= this.tickIntervalMs &&
      processedTicks < this.maxCatchUpTicks
    ) {
      let advanced: boolean;
      const stepStartNs = process.hrtime.bigint();
      try {
        advanced = this.session.step(fixedDeltaSeconds);
      } catch (err) {
        this.log.error(
          { err: (err as Error)?.stack ?? (err as Error)?.message },
          "simulation step failed",
        );
        await this.endMatchAsDraw("SIMULATION_ERROR");
        return;
      }
      const stepDurationMs =
        Number(process.hrtime.bigint() - stepStartNs) / 1_000_000;
      this.recordStepDuration(stepDurationMs);

      this.tickAccumulatorMs -= this.tickIntervalMs;
      processedTicks++;

      if (advanced) {
        this.serverTick = this.session.sim.currentTick;
        advancedTicks++;

        this.tryRunBotTurn(fixedDeltaSeconds);

        const emittedEvents = this.session.drainEvents();
        if (emittedEvents.length > 0) {
          // Per-match combat counters; cheap O(n) update, helpful for
          // diagnosing balance issues (cancel ratio, hits per swing, etc).
          this.combatTelemetry.consume(emittedEvents);

          // Per-hit HP ("combat_hits") + kill context ("unit_died"), sent
          // before the forced patch below (BattleRoom/BattleRoomCombatFeedback.ts).
          this.combatFeedback.forward(emittedEvents);

          // Mirror the same events into the replay stream (only when
          // capture is on - no-op otherwise). One push per event.
          const replay = this.session.getReplay();
          if (replay) {
            replay.recordEvents(emittedEvents, this.serverTick);
          }

          // Forward fire-and-forget spell cast events to every client so
          // the cosmetic VFX runs in sync with the server damage tick.
          // Instantaneous spells (Arrow Rain, Fireball, Zap) do not show
          // up in state.spells, so this is the only sync channel for them.
          for (const event of emittedEvents) {
            if (event.type === "spell_cast") {
              this.broadcast("spell_cast", event.payload);
            }
          }

          // Ability events (dash, spirits, death bombs, summons, ...) share
          // the single "ability_event" channel (Abilities/AbilityEvents.ts).
          forwardAbilityEvents(emittedEvents, (payload) =>
            this.broadcast(ABILITY_EVENT_MESSAGE, payload),
          );
        }

        // Position/HP snapshot @ ~4 Hz (configured per ReplayCapture).
        // No-op when capture is off; cheap when on (decides based on
        // tick delta).
        const replayForSnapshot = this.session.getReplay();
        if (replayForSnapshot) {
          // Phase changes (dash/spirit/charge/inferno/hidden) at their exact
          // tick, as events (Replay/ReplayUnitPhases.ts).
          replayForSnapshot.recordUnitPhases(
            this.serverTick,
            this.session.sim.units.values(),
          );
          replayForSnapshot.recordSnapshotIfDue(
            this.serverTick,
            this.session.sim.units.values(),
            this.session.sim.towers.values(),
            this.session.sim.activeSpells,
          );
        }
        if (
          emittedEvents.length > 0 &&
          this.shouldForceImmediateSnapshotForEvents(emittedEvents) &&
          !headlessStressMode
        ) {
          this.pushNetworkSnapshot();
          this.netAccumulatorMs = 0;
          // pushNetworkSnapshot only WRITES the in-memory schema; the wire send
          // otherwise waits for Colyseus's own patch clock (50ms, decoupled from
          // the sim tick). Flush now so the hit/death frame leaves the server in
          // the tick it happened, right after its combat_hits message.
          this.broadcastPatch();
        }
      }

      this.netAccumulatorMs += this.tickIntervalMs;
      if (headlessStressMode) {
        while (this.netAccumulatorMs >= this.stressHeadlessSnapshotIntervalMs) {
          this.netAccumulatorMs -= this.stressHeadlessSnapshotIntervalMs;
          this.pushNetworkSnapshot({ skipVisualSync: true });
        }
      } else {
        while (this.netAccumulatorMs >= this.netIntervalMs) {
          this.netAccumulatorMs -= this.netIntervalMs;
          this.pushNetworkSnapshot();
        }
      }

      if (advanced) {
        const result = this.session.getResult();
        if (result.winnerTeam !== null || result.reason !== "none") {
          this.state.winnerTeam =
            result.winnerTeam !== null ? result.winnerTeam : 0;
          this.state.resultReason = result.reason;
          this.pushNetworkSnapshot({ skipVisualSync: headlessStressMode });

          await this.endMatchFromSimulation(result);
          return;
        }
      }
    }

    if (
      processedTicks >= this.maxCatchUpTicks &&
      this.tickAccumulatorMs >= this.tickIntervalMs
    ) {
      this.catchUpHardLimitHits += 1;
      this.tickAccumulatorMs = headlessStressMode ? 0 : this.tickIntervalMs;
    }

    if (processedTicks >= this.catchUpLogMinTicks) {
      this.registerCatchUpBurst(processedTicks, this.tickAccumulatorMs);
      if (!headlessStressMode) {
        // Ensure clients receive the latest state after a catch-up burst.
        this.pushNetworkSnapshot();
      }
    }

    if (advancedTicks > 0) {
      this.logUnitMovementSnapshot(advancedTicks * fixedDeltaSeconds);
    }
  }

  /** Advances every server bot seat (bot matches and the stress bot-vs-bot mode). */
  private tryRunBotTurn(deltaSeconds: number): void {
    if (!this.match?.isBotMatch || !this.session) return;
    for (const bot of this.bots) bot.tick(deltaSeconds);
  }

  private shouldUseHeadlessStressMode(): boolean {
    return (
      this.stressBotVsBot &&
      this.stressHeadlessModeEnabled &&
      this.clients.length <= 0
    );
  }

  private recordStepDuration(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) {
      return;
    }

    // Prometheus histogram observation. Done OUTSIDE the per-unit loop - 
    // one observe() per tick. Cost: a handful of ns.
    tickDurationHistogram.observe(durationMs);

    if (durationMs > this.maxStepDurationMs) {
      this.maxStepDurationMs = durationMs;
    }

    const cap = this.tickStepDurationSamples.length;
    const idx = this.tickStepDurationWriteIndex;

    if (this.tickStepDurationCount < cap) {
      this.tickStepDurationSamples[idx] = durationMs;
      this.tickStepDurationTotalMs += durationMs;
      this.tickStepDurationCount += 1;
    } else {
      const previous = this.tickStepDurationSamples[idx];
      this.tickStepDurationSamples[idx] = durationMs;
      this.tickStepDurationTotalMs += durationMs - previous;
    }

    this.tickStepDurationWriteIndex = (idx + 1) % cap;
  }

  private registerCatchUpBurst(processedTicks: number, accumulatorMs: number): void {
    this.totalCatchUpBursts += 1;
    this.totalCatchUpTicks += processedTicks;
    this.lastCatchUpProcessedTicks = processedTicks;
    this.lastCatchUpAccumulatorMs = accumulatorMs;

    if (!featureFlags.verboseSessionLogs) {
      return;
    }

    const now = Date.now();
    if (now - this.lastCatchUpLogAtMs < this.catchUpLogIntervalMs) {
      this.suppressedCatchUpLogs += 1;
      return;
    }

    const suppressed = this.suppressedCatchUpLogs;
    this.suppressedCatchUpLogs = 0;
    this.lastCatchUpLogAtMs = now;

    const suppressedLabel =
      suppressed > 0 ? ` suppressed=${suppressed}` : "";
    console.warn(
      `[BattleRoom] Catch-up burst room=${this.roomId} simulatedTicks=${processedTicks} accumulatorMs=${accumulatorMs.toFixed(
        2,
      )}${suppressedLabel}`,
    );
  }

  private computeStepTimingStats(): {
    sampleCount: number;
    avgStepMs: number;
    p50StepMs: number;
    p95StepMs: number;
    p99StepMs: number;
    maxStepMs: number;
  } {
    const count = this.tickStepDurationCount;
    if (count <= 0) {
      return {
        sampleCount: 0,
        avgStepMs: 0,
        p50StepMs: 0,
        p95StepMs: 0,
        p99StepMs: 0,
        maxStepMs: this.maxStepDurationMs,
      };
    }

    const samples = new Array<number>(count);
    for (let i = 0; i < count; i += 1) {
      samples[i] = this.tickStepDurationSamples[i];
    }
    samples.sort((a, b) => a - b);

    const pick = (ratio: number): number => {
      const idx = Math.max(0, Math.min(count - 1, Math.floor(count * ratio)));
      return samples[idx] ?? 0;
    };

    return {
      sampleCount: count,
      avgStepMs: this.tickStepDurationTotalMs / count,
      p50StepMs: pick(0.5),
      p95StepMs: pick(0.95),
      p99StepMs: pick(0.99),
      maxStepMs: this.maxStepDurationMs,
    };
  }

  /**
   * Publishes the authoritative snapshot to the Colyseus schema at a throttled rate.
   */
  private pushNetworkSnapshot(options?: { skipVisualSync?: boolean }): void {
    if (this.hasEnded || !this.session) return;
    const skipVisualSync = options?.skipVisualSync === true;

    this.serverTick = this.session.sim.currentTick;
    this.state.serverTick = this.serverTick;
    this.state.elapsedSeconds = this.session.sim.elapsedSeconds;
    this.state.matchDurationSeconds = this.session.getCurrentMatchDurationSecondsForClient();
    this.state.serverTimeMs = Math.round(this.session.sim.elapsedSeconds * 1000);

    for (const p of this.state.players.values()) {
      try {
        p.elixir = this.session.getElixirForUser(p.userId);
      } catch {
        // Ignore errors if user is no longer part of the session.
      }
    }

    if (!skipVisualSync) {
      this.syncVisualState();
    }
    this.updatePlayerCrownsAndTowers();
    this.sampleRuntimeTraffic();
  }

  private shouldForceImmediateSnapshotForEvents(events: BattleEvent[]): boolean {
    return events.some((event) => {
      switch (event.type) {
        case "unit_spawned":
        case "unit_died":
        case "tower_destroyed":
        case "unit_attack_start":
        case "unit_attack_hit":
        case "unit_attack_cancel":
          // Attack lifecycle events also drive client animations, so a
          // snapshot must be flushed in the same tick to keep windup/hit
          // timing aligned with the server.
          return true;
        case "combat_hit":
        case "projectile_impact":
          // Damage-applying events: the hp drop leaves the server in the same
          // tick it happened, so ranged hits, tower shots and spells feel as
          // realtime as melee. Several in one tick coalesce into one flush.
          return true;
        default:
          // Ability events that move HP / start a replicated phase.
          return isSnapshotCriticalAbilityEvent(event.type);
      }
    });
  }

  private recordIncomingPayload(payload: unknown): void {
    const bytes = this.safeByteLength(payload);
    if (bytes <= 0) return;

    this.estimatedIncomingTotalBytes += bytes;
    this.estimatedIncomingWindowBytes += bytes;
  }

  private recordOutgoingPayload(payload: unknown, recipients: number): void {
    const recipientCount = Math.max(0, Math.floor(recipients));
    if (recipientCount <= 0) return;

    const payloadBytes = this.safeByteLength(payload);
    if (payloadBytes <= 0) return;

    const totalBytes = payloadBytes * recipientCount;
    this.estimatedOutgoingTotalBytes += totalBytes;
    this.estimatedOutgoingWindowBytes += totalBytes;
  }

  private safeByteLength(payload: unknown): number {
    if (payload === null || payload === undefined) return 0;

    if (typeof payload === "string") {
      return Buffer.byteLength(payload, "utf8");
    }

    if (payload instanceof Uint8Array) {
      return payload.byteLength;
    }

    if (Buffer.isBuffer(payload)) {
      return payload.byteLength;
    }

    try {
      return Buffer.byteLength(JSON.stringify(payload), "utf8");
    } catch {
      return 0;
    }
  }

  private sampleRuntimeTraffic(force = false): void {
    const now = Date.now();
    const elapsedMs = now - this.lastRuntimeTrafficSampleAtMs;
    if (!force && elapsedMs < this.runtimeTrafficSampleIntervalMs) {
      return;
    }

    const shouldEncodeState = force || this.clients.length > 0;
    if (shouldEncodeState) {
      try {
        const encoder = (this.state as any)?.encodeAll;
        if (typeof encoder === "function") {
          const encoded = encoder.call(this.state);
          if (encoded && typeof encoded.length === "number") {
            this.estimatedStateBytes = Math.max(0, Number(encoded.length));
          }
        }
      } catch {
        // Keep previous estimate if encoding fails.
      }
    }

    const snapshotBytes = this.estimatedStateBytes * Math.max(0, this.clients.length);
    if (snapshotBytes > 0) {
      this.estimatedOutgoingTotalBytes += snapshotBytes;
      this.estimatedOutgoingWindowBytes += snapshotBytes;
    }

    const elapsedSeconds = Math.max(0.001, elapsedMs / 1000);
    this.estimatedOutgoingBps =
      this.estimatedOutgoingWindowBytes / elapsedSeconds;
    this.estimatedIncomingBps =
      this.estimatedIncomingWindowBytes / elapsedSeconds;

    this.estimatedOutgoingWindowBytes = 0;
    this.estimatedIncomingWindowBytes = 0;
    this.lastRuntimeTrafficSampleAtMs = now;
  }

  public getRuntimeDiagnostics(): BattleRoomRuntimeDiagnosticsPayload {
    this.sampleRuntimeTraffic(true);
    const timing = this.computeStepTimingStats();

    return {
      roomId: this.roomId,
      matchId: this.match?.matchId ?? null,
      region: this.roomRegion,
      modeId: this.modeId ?? null,
      arenaId: this.match?.arenaId ?? null,
      clients: this.clients.length,
      stressBotVsBot: this.stressBotVsBot,
      simElapsedSeconds: this.session?.sim.elapsedSeconds ?? 0,
      serverTick: this.serverTick,
      entities: {
        units: this.state?.units?.size ?? 0,
        towers: this.state?.towers?.size ?? 0,
        spells: this.state?.spells?.size ?? 0,
      },
      traffic: {
        estimatedStateBytes: this.estimatedStateBytes,
        estimatedOutgoingTotalBytes: this.estimatedOutgoingTotalBytes,
        estimatedIncomingTotalBytes: this.estimatedIncomingTotalBytes,
        estimatedOutgoingBps: this.estimatedOutgoingBps,
        estimatedIncomingBps: this.estimatedIncomingBps,
      },
      timing: {
        sampleCount: timing.sampleCount,
        avgStepMs: timing.avgStepMs,
        p50StepMs: timing.p50StepMs,
        p95StepMs: timing.p95StepMs,
        p99StepMs: timing.p99StepMs,
        maxStepMs: timing.maxStepMs,
        catchUpBursts: this.totalCatchUpBursts,
        catchUpTicksTotal: this.totalCatchUpTicks,
        catchUpHardLimitHits: this.catchUpHardLimitHits,
        catchUpSuppressedLogs: this.suppressedCatchUpLogs,
        lastCatchUpProcessedTicks: this.lastCatchUpProcessedTicks,
        lastCatchUpAccumulatorMs: this.lastCatchUpAccumulatorMs,
      },
    };
  }

  public async stopStressMatch(reason = "STRESS_STOP_REQUESTED"): Promise<{
    ok: boolean;
    roomId: string;
    matchId: string;
    stressBotVsBot: boolean;
  }> {
    if (!this.stressBotVsBot) {
      return {
        ok: false,
        roomId: this.roomId,
        matchId: this.match?.matchId ?? "unknown_match",
        stressBotVsBot: this.stressBotVsBot,
      };
    }

    await this.endMatchAsCancelled(reason);
    return {
      ok: true,
      roomId: this.roomId,
      matchId: this.match?.matchId ?? "unknown_match",
      stressBotVsBot: this.stressBotVsBot,
    };
  }

  /**
   * Syncs simulation state to Colyseus schema for network broadcast.
   * Delegated to a dedicated synchronizer to keep the room focused on orchestration.
   */
  private syncVisualState(): void {
    this.stateSynchronizer.sync(this.state, this.session);
  }

  /**
   * Logs a compact snapshot of unit positions/state at a fixed interval.
   * OPTIMIZED: Disabled in production, minimal allocations in development.
   */
  private logUnitMovementSnapshot(dt: number): void {
    // Skip entirely in production for zero overhead
    if (isProduction || !featureFlags.verboseSimulationLogs) return;

    this.movementLogAccumulator += dt;
    if (this.movementLogAccumulator < this.movementLogIntervalSeconds) {
      return;
    }

    this.movementLogAccumulator = 0;

    const sim = this.session.sim;
    const unitCount = sim.units.size;

    if (unitCount === 0) return;

    // Minimal logging - just count, no per-unit details (reduces GC pressure)
    console.log(
      `[BattleRoom] Tick=${sim.currentTick} t=${sim.elapsedSeconds.toFixed(1)}s units=${unitCount}`
    );
  }

  private updatePlayerCrownsAndTowers(): void {
    // Same count as the session (king = 3 crowns, Towers/CrownRules) plus, once
    // the match is decided, the result crown of a tiebreak win (Towers/ResultCrown).
    const crowns = this.session.getResultCrownSnapshot();

    for (const p of this.state.players.values()) {
      if (p.isPlayer1) {
        p.crowns = crowns.player1Crowns;
        // "My king is down" = the OTHER side destroyed the enemy king.
        p.kingTowerDestroyed = crowns.player2EnemyKingDestroyed;
      } else {
        p.crowns = crowns.player2Crowns;
        p.kingTowerDestroyed = crowns.player1EnemyKingDestroyed;
      }
    }
  }
  // -------------------------------------------------------------------------
  // Match end (simulation)
  // -------------------------------------------------------------------------
  private async endMatchFromSimulation(result: BattleResult): Promise<void> {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.clearEmptyRoomTimeout();

    try {
      const settlementSummary = await this.settlementService.finalizeFromSimulation(
        this.match,
        this.session,
        result,
      );
      this.sendSettlementAwards(settlementSummary);
    } catch (error) {
      console.warn(
        `[BattleRoom] Failed to apply trophy progression for match=${this.match.matchId}`,
        error,
      );
    }

    this.log.info(
      { reason: result.reason, winnerTeam: result.winnerTeam },
      "simulation ended",
    );
    matchesEndedCounter.inc({ reason: result.reason ?? "unknown" });

    // Persist replay (if capture is enabled). We do NOT await - replay
    // persistence is non-critical and shouldn't block client notification.
    // The capture module itself already catches and logs failures.
    const replay = this.session?.getReplay();
    if (replay) {
      // Closing event (same shape the offline recorder writes): playback reads
      // the winner from it and applies the result crown of a tiebreak win.
      replay.recordEvents(
        [{ type: "match_ended", payload: { winnerTeam: result.winnerTeam ?? 0, reason: result.reason } }],
        this.serverTick,
      );
      const durationMs = this.createdAtMs > 0 ? Date.now() - this.createdAtMs : 0;
      void replay.persist(this.serverTick, durationMs).catch(() => {
        /* errors already logged inside ReplayCapture.persist */
      });
    }

    this.trackBattleTelemetry(
      TelemetryEventName.BattleFinished,
      "info",
      {
        reason: result.reason,
        winnerTeam: result.winnerTeam ?? 0,
        durationSeconds: this.session?.sim.elapsedSeconds ?? 0,
        isBotMatch: !!this.match.isBotMatch,
      },
      this.match.player1?.id ?? null,
    );

    if (this.match.player2?.id) {
      this.trackBattleTelemetry(
        TelemetryEventName.BattleFinished,
        "info",
        {
          reason: result.reason,
          winnerTeam: result.winnerTeam ?? 0,
          durationSeconds: this.session?.sim.elapsedSeconds ?? 0,
          isBotMatch: !!this.match.isBotMatch,
        },
        this.match.player2.id,
      );
    }

    // Delay before closing room (gives Unity time to receive final state).
    this.clock.setTimeout(() => {
      try {
        this.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }, battleRoomConfig.disconnectTimeoutMs);
  }

  private sendSettlementAwards(
    summary: BattleMatchSettlementSummary,
  ): void {
    if (!this.match?.matchId || !summary?.players?.length) {
      return;
    }

    const awardsByUserId = new Map<number, BattlePassAwardPayload>();
    const victoryGoldByUserId = new Map<number, VictoryGoldAwardPayload>();

    for (const playerSummary of summary.players) {
      if (!playerSummary || !Number.isFinite(playerSummary.userId)) {
        continue;
      }

      if (playerSummary.battlePass) {
        awardsByUserId.set(playerSummary.userId, {
          matchId: this.match.matchId,
          seasonId: playerSummary.battlePass.seasonId,
          passPointsAwarded: playerSummary.battlePass.appliedPassPoints,
          isWin: playerSummary.battlePass.isWin,
          isThreeCrownWin: playerSummary.battlePass.isThreeCrownWin,
        });
      }

      if (playerSummary.victoryGold && playerSummary.victoryGold.appliedAmount > 0) {
        victoryGoldByUserId.set(playerSummary.userId, {
          matchId: this.match.matchId,
          currencyId: playerSummary.victoryGold.currencyId,
          awardedAmount: playerSummary.victoryGold.awardedAmount,
          appliedAmount: playerSummary.victoryGold.appliedAmount,
          dailyWinsClaimed: playerSummary.victoryGold.dailyWinsClaimed,
          dailyLimit: playerSummary.victoryGold.dailyLimit,
          nextResetAtUnix: playerSummary.victoryGold.nextResetAtUnix,
          newCurrencyBalance: playerSummary.victoryGold.newCurrencyBalance,
        });
      }
    }

    for (const client of this.clients) {
      const userId = Number((client as any)?.authData?.id ?? 0);
      if (!Number.isFinite(userId) || userId <= 0) {
        continue;
      }

      const payload = awardsByUserId.get(userId);
      if (!payload) {
        const victoryGoldPayload = victoryGoldByUserId.get(userId);
        if (!victoryGoldPayload) {
          continue;
        }

        client.send("victory_gold_awarded", victoryGoldPayload);
        continue;
      }

      client.send("battle_pass_awarded", payload);

      const victoryGoldPayload = victoryGoldByUserId.get(userId);
      if (victoryGoldPayload) {
        client.send("victory_gold_awarded", victoryGoldPayload);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Match end (draw)
  // -------------------------------------------------------------------------
  private async endMatchAsDraw(reason: string): Promise<void> {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.clearEmptyRoomTimeout();

    this.state.winnerTeam = 0;
    this.state.resultReason = reason;

    if (this.match.status === BattleMatchStatus.ACTIVE) {
      await this.settlementService.finalizeAsDraw(this.match);
    }

    this.log.info({ reason }, "match ended as draw");
    matchesEndedCounter.inc({ reason: `draw:${reason}` });

    this.trackBattleTelemetry(
      TelemetryEventName.BattleFinished,
      "info",
      {
        reason,
        winnerTeam: 0,
        durationSeconds: this.session?.sim.elapsedSeconds ?? 0,
        isBotMatch: !!this.match.isBotMatch,
      },
      this.match.player1?.id ?? null,
    );

    if (this.match.player2?.id) {
      this.trackBattleTelemetry(
        TelemetryEventName.BattleFinished,
        "info",
        {
          reason,
          winnerTeam: 0,
          durationSeconds: this.session?.sim.elapsedSeconds ?? 0,
          isBotMatch: !!this.match.isBotMatch,
        },
        this.match.player2.id,
      );
    }

    this.clock.setTimeout(() => {
      try {
        this.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }, battleRoomConfig.disconnectTimeoutMs);
  }

  private async endMatchAsCancelled(reason: string): Promise<void> {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.clearEmptyRoomTimeout();

    this.state.winnerTeam = 0;
    this.state.resultReason = reason;

    if (
      this.match.status === BattleMatchStatus.ACTIVE ||
      this.match.status === BattleMatchStatus.PENDING
    ) {
      await this.settlementService.finalizeAsCancelled(this.match);
    }

    this.trackBattleTelemetry(
      TelemetryEventName.BattleFinished,
      "warn",
      {
        reason,
        winnerTeam: 0,
        durationSeconds: this.session?.sim.elapsedSeconds ?? 0,
        isBotMatch: !!this.match.isBotMatch,
        cancelled: true,
      },
      this.match.player1?.id ?? null,
    );

    if (this.match.player2?.id) {
      this.trackBattleTelemetry(
        TelemetryEventName.BattleFinished,
        "warn",
        {
          reason,
          winnerTeam: 0,
          durationSeconds: this.session?.sim.elapsedSeconds ?? 0,
          isBotMatch: !!this.match.isBotMatch,
          cancelled: true,
        },
        this.match.player2.id,
      );
    }

    this.clock.setTimeout(() => {
      try {
        this.disconnect(4101);
      } catch {
        // Ignore disconnect errors.
      }
    }, 50);
  }

  // -------------------------------------------------------------------------
  // Disconnect logic
  // -------------------------------------------------------------------------
  private async checkAutoEndOnDisconnect() {
    const anyConnected = [...this.state.players.values()].some(
      (p) => p.connected,
    );

    if (anyConnected) {
      this.clearEmptyRoomTimeout();
      return;
    }

    if (this.emptyRoomTimeout) return;

    console.log(
      `[BattleRoom] All clients disconnected. Waiting ${this.emptyRoomGraceMs}ms before ending match=${this.match.matchId}`,
    );

    this.emptyRoomTimeout = this.clock.setTimeout(async () => {
      this.emptyRoomTimeout = null;
      if (this.hasEnded) return;

      const stillDisconnected = ![...this.state.players.values()].some(
        (p) => p.connected,
      );
      if (!stillDisconnected) return;

      await this.endMatchAsDraw("ALL_DISCONNECTED_TIMEOUT");
    }, this.emptyRoomGraceMs);
  }

  private clearEmptyRoomTimeout(): void {
    if (!this.emptyRoomTimeout) return;
    this.emptyRoomTimeout.clear();
    this.emptyRoomTimeout = null;
  }
}

/**
 * @internal Fast deterministic hash of a string into a positive bigint.
 * Used to derive replay seeds from matchId - same matchId always produces
 * the same seed so a replay can be reconstructed without storing it on
 * the BattleMatch row.
 */
function hashStringToBigInt(input: string): bigint {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h;
}
