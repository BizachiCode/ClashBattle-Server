import os from "os";
import { matchMaker } from "colyseus";
import { In, Repository } from "typeorm";
import { BattleMatch, BattleMatchStatus } from "../../entities/BattleMatch.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { User } from "../../entities/User.js";
import { scalingConfig } from "../../config.js";
import { BotProfileConfig } from "../DTOs/BotSettingsDTO.js";
import { BotStore } from "../Store/BotStore.js";
import { DataStore } from "../Store/DataStore.js";

const DEFAULT_MATCHES = 10;
const MAX_MATCHES = 500;
const DEFAULT_POLL_SAMPLE = 20;
const MAX_ROOM_DIAGNOSTICS = 96;
const ROOM_DIAGNOSTICS_CONCURRENCY = 12;

interface BattleRoomListing {
  roomId: string;
  metadata?: { matchId?: string; region?: string };
  clients?: number;
  createdAt?: string | Date;
}

interface BattleRoomRuntimeDiagnostics {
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

interface RoomRuntimeDetail {
  roomId: string;
  matchId: string | null;
  region: string | null;
  clients: number;
  stressRoom: boolean;
  elapsedSeconds: number;
  units: number;
  towers: number;
  spells: number;
  estimatedStateBytes: number;
  estimatedOutgoingBps: number;
  estimatedIncomingBps: number;
  estimatedOutgoingTotalBytes: number;
  estimatedIncomingTotalBytes: number;
  timingSampleCount: number;
  avgStepMs: number;
  p95StepMs: number;
  p99StepMs: number;
  catchUpBursts: number;
  catchUpHardLimitHits: number;
  createdAt: string | null;
}

interface RoomStatsSummary {
  battleRoomsActive: number;
  stressRoomsActive: number;
  avgClientsPerBattleRoom: number;
  maxClientsInBattleRoom: number;
  diagnosticsRequestedRooms: number;
  diagnosticsSkippedRooms: number;
  totalEstimatedOutgoingBps: number;
  totalEstimatedIncomingBps: number;
  avgStepMsWeighted: number;
  p95StepMsMax: number;
  p99StepMsMax: number;
  totalCatchUpBursts: number;
  totalCatchUpHardLimitHits: number;
  details: RoomRuntimeDetail[];
}

interface LoadTestRunState {
  runId: string;
  startedAt: Date;
  requestedMatches: number;
  modeId: string;
  arenaId: string;
  preferredRegion: string;
  matchIds: string[];
  failedMatchIds: string[];
  running: boolean;
  lastError: string | null;
}

export interface StartBotBattleLoadTestOptions {
  matches?: unknown;
  modeId?: unknown;
  arenaId?: unknown;
  preferredRegion?: unknown;
}

export interface BotBattleLoadTestStatus {
  generatedAt: string;
  runId: string | null;
  running: boolean;
  config: {
    requestedMatches: number;
    modeId: string | null;
    arenaId: string | null;
    preferredRegion: string | null;
    startedAt: string | null;
  };
  totals: {
    trackedMatches: number;
    createdMatches: number;
    activeMatches: number;
    finishedMatches: number;
    cancelledMatches: number;
    failedMatches: number;
    completionRate: number;
    avgDurationSec: number;
  };
  runtime: {
    processId: number;
    nodeVersion: string;
    platform: string;
    cpuCount: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    heapUsageRate: number;
    cpuPercent: number;
    cpuCorePercent: number;
    eventLoopLagMs: number;
    uptimeSeconds: number;
    loadAverage1m: number;
    loadAverage5m: number;
    loadAverage15m: number;
    totalSystemMemoryMb: number;
    freeSystemMemoryMb: number;
    usedSystemMemoryMb: number;
    systemMemoryUsageRate: number;
  };
  rooms: RoomStatsSummary;
  recentMatches: Array<{
    matchId: string;
    status: string;
    startedAt: string | null;
    endedAt: string | null;
    durationSec: number | null;
  }>;
  lastError: string | null;
}

export class BotBattleLoadTestService {
  private currentRun: LoadTestRunState | null = null;
  private eventLoopMonitorTimer: NodeJS.Timeout | null = null;
  private lastEventLoopLagMs = 0;
  private lastCpuSample = process.cpuUsage();
  private lastCpuSampleAt = process.hrtime.bigint();

  constructor(
    private readonly userRepo: Repository<User>,
    private readonly profileRepo: Repository<PlayerProfile>,
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly deckRepo: Repository<PlayerDeck>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly matchRepo: Repository<BattleMatch>,
  ) {
    this.ensureEventLoopMonitor();
  }

  async start(options?: StartBotBattleLoadTestOptions): Promise<BotBattleLoadTestStatus> {
    const matches = this.clampInt(options?.matches, 1, MAX_MATCHES, DEFAULT_MATCHES);
    const modeId = this.resolveModeId(options?.modeId);
    const arenaId = this.resolveArenaId(options?.arenaId);
    const preferredRegion = this.resolvePreferredRegion(options?.preferredRegion);

    if (this.currentRun?.running) {
      throw new Error("BOT_LOAD_TEST_ALREADY_RUNNING");
    }

    const run: LoadTestRunState = {
      runId: this.buildRunId(),
      startedAt: new Date(),
      requestedMatches: matches,
      modeId,
      arenaId,
      preferredRegion,
      matchIds: [],
      failedMatchIds: [],
      running: true,
      lastError: null,
    };

    this.currentRun = run;

    for (let i = 0; i < matches; i += 1) {
      let persistedMatch: BattleMatch | null = null;
      try {
        const leftBot = this.pickBotProfile(arenaId, i);
        const rightBot = this.pickBotProfile(arenaId, i + 1);

        const leftUser = await this.ensureStressUser(i * 2, leftBot);
        const rightUser = await this.ensureStressUser(i * 2 + 1, rightBot);

        const leftDeck = this.normalizeDeckFromBot(leftBot);
        const rightDeck = this.normalizeDeckFromBot(rightBot);

        const match = this.matchRepo.create({
          matchId: this.buildMatchId(run.runId, i),
          arenaId,
          modeId,
          status: BattleMatchStatus.PENDING,
          isBotMatch: true,
          player1: leftUser,
          player2: rightUser,
          player1TrophiesStart: 0,
          player2TrophiesStart: 0,
          player1DeckIndex: 0,
          player2DeckIndex: 0,
          player1DeckCardIds: leftDeck,
          player2DeckCardIds: rightDeck,
          botNickname: rightBot.nickname,
          botPersonality: rightBot.personality,
          botDeck: rightBot.deck,
        });

        persistedMatch = await this.matchRepo.save(match);
        run.matchIds.push(persistedMatch.matchId);

        await matchMaker.createRoom("battle", {
          matchId: persistedMatch.matchId,
          arenaId,
          modeId,
          region: preferredRegion,
          preferredRegion,
          isBotMatch: true,
          player1Id: leftUser.id,
          player2Id: rightUser.id,
          stressBotVsBot: true,
        });
      } catch (error: any) {
        const errMessage = String(error?.message ?? "UNKNOWN_ERROR");
        run.lastError = errMessage;
        run.failedMatchIds.push(`failed_slot_${i}`);

        if (persistedMatch) {
          persistedMatch.status = BattleMatchStatus.CANCELLED;
          persistedMatch.endedAt = new Date();
          persistedMatch.winnerUserId = null;
          await this.matchRepo.save(persistedMatch);
        }
      }
    }

    return this.getStatus();
  }

  async stop(): Promise<BotBattleLoadTestStatus> {
    const run = this.currentRun;
    if (!run) {
      return this.getStatus();
    }

    run.running = false;

    const trackedMatchIds = new Set(run.matchIds);
    const stopErrors: string[] = [];

    if (trackedMatchIds.size > 0) {
      const roomListings = await this.fetchBattleRoomListings();
      for (const room of roomListings) {
        const matchId = this.normalizeText(room?.metadata?.matchId, 128);
        if (!matchId || !trackedMatchIds.has(matchId)) {
          continue;
        }

        try {
          await matchMaker.remoteRoomCall(room.roomId, "stopStressMatch", [
            "ADMIN_STOP_REQUESTED",
          ]);
        } catch (error: any) {
          const message = String(error?.message ?? "UNKNOWN_STOP_ERROR");
          stopErrors.push(`${room.roomId}:${message}`);

          try {
            await matchMaker.remoteRoomCall(room.roomId, "disconnect", [4101]);
          } catch {
            // Ignore fallback failure. DB status update below remains authoritative.
          }
        }
      }
    }

    if (run.matchIds.length > 0) {
      const activeMatches = await this.matchRepo.find({
        where: {
          matchId: In(run.matchIds),
          status: In([BattleMatchStatus.PENDING, BattleMatchStatus.ACTIVE]),
        },
      });

      const now = new Date();
      for (const match of activeMatches) {
        match.status = BattleMatchStatus.CANCELLED;
        match.endedAt = now;
        match.winnerUserId = null;
      }

      if (activeMatches.length > 0) {
        await this.matchRepo.save(activeMatches);
      }
    }

    if (stopErrors.length > 0) {
      run.lastError = `STOP_ROOM_ERRORS: ${stopErrors.slice(0, 8).join(" | ")}`;
    }

    return this.getStatus();
  }

  async getStatus(): Promise<BotBattleLoadTestStatus> {
    const run = this.currentRun;
    const generatedAt = new Date().toISOString();
    const runtime = this.sampleRuntimeMetrics();
    const roomStats = await this.fetchRoomStats(run?.matchIds ?? []);

    if (!run) {
      return {
        generatedAt,
        runId: null,
        running: false,
        config: {
          requestedMatches: 0,
          modeId: null,
          arenaId: null,
          preferredRegion: null,
          startedAt: null,
        },
        totals: {
          trackedMatches: 0,
          createdMatches: 0,
          activeMatches: 0,
          finishedMatches: 0,
          cancelledMatches: 0,
          failedMatches: 0,
          completionRate: 0,
          avgDurationSec: 0,
        },
        runtime,
        rooms: roomStats,
        recentMatches: [],
        lastError: null,
      };
    }

    const trackedMatches =
      run.matchIds.length > 0
        ? await this.matchRepo.find({
            where: { matchId: In(run.matchIds) },
            order: { createdAt: "DESC" },
          })
        : [];

    let activeMatches = 0;
    let finishedMatches = 0;
    let cancelledMatches = 0;
    let totalDurationSec = 0;
    let durationSamples = 0;

    for (const match of trackedMatches) {
      if (
        match.status === BattleMatchStatus.PENDING ||
        match.status === BattleMatchStatus.ACTIVE
      ) {
        activeMatches += 1;
      } else if (match.status === BattleMatchStatus.FINISHED) {
        finishedMatches += 1;
      } else if (match.status === BattleMatchStatus.CANCELLED) {
        cancelledMatches += 1;
      }

      if (match.startedAt && match.endedAt) {
        const durationSec =
          (match.endedAt.getTime() - match.startedAt.getTime()) / 1000;
        if (Number.isFinite(durationSec) && durationSec >= 0) {
          totalDurationSec += durationSec;
          durationSamples += 1;
        }
      }
    }

    if (run.running && activeMatches <= 0) {
      run.running = false;
    }

    const createdMatches = trackedMatches.length;
    const completionBase = Math.max(run.requestedMatches, 1);
    const completionRate = Math.max(
      0,
      Math.min(1, (finishedMatches + cancelledMatches) / completionBase),
    );
    const avgDurationSec = durationSamples > 0 ? totalDurationSec / durationSamples : 0;

    const recentMatches = trackedMatches.slice(0, DEFAULT_POLL_SAMPLE).map((match) => {
      let durationSec: number | null = null;
      if (match.startedAt && match.endedAt) {
        const raw = (match.endedAt.getTime() - match.startedAt.getTime()) / 1000;
        durationSec = Number.isFinite(raw) && raw >= 0 ? raw : null;
      }

      return {
        matchId: match.matchId,
        status: match.status,
        startedAt: match.startedAt ? match.startedAt.toISOString() : null,
        endedAt: match.endedAt ? match.endedAt.toISOString() : null,
        durationSec,
      };
    });

    return {
      generatedAt,
      runId: run.runId,
      running: run.running,
      config: {
        requestedMatches: run.requestedMatches,
        modeId: run.modeId,
        arenaId: run.arenaId,
        preferredRegion: run.preferredRegion,
        startedAt: run.startedAt.toISOString(),
      },
      totals: {
        trackedMatches: trackedMatches.length,
        createdMatches,
        activeMatches,
        finishedMatches,
        cancelledMatches,
        failedMatches: run.failedMatchIds.length,
        completionRate,
        avgDurationSec,
      },
      runtime,
      rooms: roomStats,
      recentMatches,
      lastError: run.lastError,
    };
  }

  private async fetchRoomStats(matchIds: string[]): Promise<RoomStatsSummary> {
    try {
      const rooms = await this.fetchBattleRoomListings();
      const tracked = new Set(matchIds);
      const diagnosticsTargetRooms = [
        ...rooms.filter((room) => {
          const roomMatchId = this.normalizeText(room?.metadata?.matchId, 128);
          return !!roomMatchId && tracked.has(roomMatchId);
        }),
        ...rooms.filter((room) => {
          const roomMatchId = this.normalizeText(room?.metadata?.matchId, 128);
          return !roomMatchId || !tracked.has(roomMatchId);
        }),
      ].slice(0, MAX_ROOM_DIAGNOSTICS);

      const diagnosticsByRoomId = await this.fetchRuntimeDiagnosticsForRooms(
        diagnosticsTargetRooms,
      );
      let battleRoomsActive = 0;
      let stressRoomsActive = 0;
      let clientTotal = 0;
      let maxClients = 0;
      let totalEstimatedOutgoingBps = 0;
      let totalEstimatedIncomingBps = 0;
      let totalWeightedStepMs = 0;
      let totalTimingSamples = 0;
      let p95StepMsMax = 0;
      let p99StepMsMax = 0;
      let totalCatchUpBursts = 0;
      let totalCatchUpHardLimitHits = 0;
      const details: RoomRuntimeDetail[] = [];

      for (const room of rooms) {
        battleRoomsActive += 1;
        const clients = Math.max(0, Number(room?.clients ?? 0));
        clientTotal += clients;
        if (clients > maxClients) {
          maxClients = clients;
        }

        const roomMatchId = this.normalizeText(room?.metadata?.matchId, 128);
        const isStressRoom = !!roomMatchId && tracked.has(roomMatchId);
        if (isStressRoom) {
          stressRoomsActive += 1;
        }

        const runtime = diagnosticsByRoomId.get(room.roomId) ?? null;
        const detail: RoomRuntimeDetail = {
          roomId: room.roomId,
          matchId: roomMatchId,
          region: this.normalizeText(runtime?.region, 32),
          clients,
          stressRoom: isStressRoom,
          elapsedSeconds: Number(runtime?.simElapsedSeconds ?? 0),
          units: Math.max(0, Number(runtime?.entities?.units ?? 0)),
          towers: Math.max(0, Number(runtime?.entities?.towers ?? 0)),
          spells: Math.max(0, Number(runtime?.entities?.spells ?? 0)),
          estimatedStateBytes: Math.max(
            0,
            Number(runtime?.traffic?.estimatedStateBytes ?? 0),
          ),
          estimatedOutgoingBps: Math.max(
            0,
            Number(runtime?.traffic?.estimatedOutgoingBps ?? 0),
          ),
          estimatedIncomingBps: Math.max(
            0,
            Number(runtime?.traffic?.estimatedIncomingBps ?? 0),
          ),
          estimatedOutgoingTotalBytes: Math.max(
            0,
            Number(runtime?.traffic?.estimatedOutgoingTotalBytes ?? 0),
          ),
          estimatedIncomingTotalBytes: Math.max(
            0,
            Number(runtime?.traffic?.estimatedIncomingTotalBytes ?? 0),
          ),
          timingSampleCount: Math.max(
            0,
            Number(runtime?.timing?.sampleCount ?? 0),
          ),
          avgStepMs: Math.max(0, Number(runtime?.timing?.avgStepMs ?? 0)),
          p95StepMs: Math.max(0, Number(runtime?.timing?.p95StepMs ?? 0)),
          p99StepMs: Math.max(0, Number(runtime?.timing?.p99StepMs ?? 0)),
          catchUpBursts: Math.max(
            0,
            Number(runtime?.timing?.catchUpBursts ?? 0),
          ),
          catchUpHardLimitHits: Math.max(
            0,
            Number(runtime?.timing?.catchUpHardLimitHits ?? 0),
          ),
          createdAt: this.normalizeDate(room.createdAt),
        };

        totalEstimatedOutgoingBps += detail.estimatedOutgoingBps;
        totalEstimatedIncomingBps += detail.estimatedIncomingBps;
        totalWeightedStepMs += detail.avgStepMs * detail.timingSampleCount;
        totalTimingSamples += detail.timingSampleCount;
        p95StepMsMax = Math.max(p95StepMsMax, detail.p95StepMs);
        p99StepMsMax = Math.max(p99StepMsMax, detail.p99StepMs);
        totalCatchUpBursts += detail.catchUpBursts;
        totalCatchUpHardLimitHits += detail.catchUpHardLimitHits;
        details.push(detail);
      }

      details.sort((a, b) => b.estimatedOutgoingBps - a.estimatedOutgoingBps);

      return {
        battleRoomsActive,
        stressRoomsActive,
        avgClientsPerBattleRoom:
          battleRoomsActive > 0 ? clientTotal / battleRoomsActive : 0,
        maxClientsInBattleRoom: maxClients,
        diagnosticsRequestedRooms: diagnosticsTargetRooms.length,
        diagnosticsSkippedRooms: Math.max(
          0,
          rooms.length - diagnosticsTargetRooms.length,
        ),
        totalEstimatedOutgoingBps,
        totalEstimatedIncomingBps,
        avgStepMsWeighted:
          totalTimingSamples > 0 ? totalWeightedStepMs / totalTimingSamples : 0,
        p95StepMsMax,
        p99StepMsMax,
        totalCatchUpBursts,
        totalCatchUpHardLimitHits,
        details,
      };
    } catch {
      return {
        battleRoomsActive: 0,
        stressRoomsActive: 0,
        avgClientsPerBattleRoom: 0,
        maxClientsInBattleRoom: 0,
        diagnosticsRequestedRooms: 0,
        diagnosticsSkippedRooms: 0,
        totalEstimatedOutgoingBps: 0,
        totalEstimatedIncomingBps: 0,
        avgStepMsWeighted: 0,
        p95StepMsMax: 0,
        p99StepMsMax: 0,
        totalCatchUpBursts: 0,
        totalCatchUpHardLimitHits: 0,
        details: [],
      };
    }
  }

  private async fetchBattleRoomListings(): Promise<BattleRoomListing[]> {
    try {
      const rooms = (await matchMaker.query({ name: "battle" })) as Array<any>;
      const out: BattleRoomListing[] = [];
      for (const room of rooms) {
        const roomId = this.normalizeText(room?.roomId, 128);
        if (!roomId) continue;

        out.push({
          roomId,
          metadata:
            room?.metadata && typeof room.metadata === "object"
              ? room.metadata
              : undefined,
          clients: room?.clients,
          createdAt: room?.createdAt,
        });
      }

      return out;
    } catch {
      return [];
    }
  }

  private async safeRemoteRuntimeDiagnostics(
    roomId: string,
  ): Promise<BattleRoomRuntimeDiagnostics | null> {
    try {
      const diagnostics = await matchMaker.remoteRoomCall<any>(
        roomId,
        "getRuntimeDiagnostics",
      );
      if (!diagnostics || typeof diagnostics !== "object") {
        return null;
      }
      return diagnostics as BattleRoomRuntimeDiagnostics;
    } catch {
      return null;
    }
  }

  private async fetchRuntimeDiagnosticsForRooms(
    rooms: BattleRoomListing[],
  ): Promise<Map<string, BattleRoomRuntimeDiagnostics | null>> {
    const out = new Map<string, BattleRoomRuntimeDiagnostics | null>();
    if (rooms.length <= 0) {
      return out;
    }

    for (let i = 0; i < rooms.length; i += ROOM_DIAGNOSTICS_CONCURRENCY) {
      const batch = rooms.slice(i, i + ROOM_DIAGNOSTICS_CONCURRENCY);
      const resolved = await Promise.all(
        batch.map(async (room) => [
          room.roomId,
          await this.safeRemoteRuntimeDiagnostics(room.roomId),
        ] as const),
      );

      for (const [roomId, diagnostics] of resolved) {
        out.set(roomId, diagnostics);
      }

      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    return out;
  }

  private normalizeDate(raw: unknown): string | null {
    if (raw instanceof Date) {
      return raw.toISOString();
    }

    if (typeof raw === "string") {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString();
      }
    }

    return null;
  }

  private sampleRuntimeMetrics(): {
    processId: number;
    nodeVersion: string;
    platform: string;
    cpuCount: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    heapUsageRate: number;
    cpuPercent: number;
    cpuCorePercent: number;
    eventLoopLagMs: number;
    uptimeSeconds: number;
    loadAverage1m: number;
    loadAverage5m: number;
    loadAverage15m: number;
    totalSystemMemoryMb: number;
    freeSystemMemoryMb: number;
    usedSystemMemoryMb: number;
    systemMemoryUsageRate: number;
  } {
    const memory = process.memoryUsage();
    const nowCpu = process.cpuUsage();
    const nowTs = process.hrtime.bigint();
    const elapsedMicros = Number(nowTs - this.lastCpuSampleAt) / 1000;

    const cpuUserDelta = nowCpu.user - this.lastCpuSample.user;
    const cpuSystemDelta = nowCpu.system - this.lastCpuSample.system;
    const cpuTotalDelta = cpuUserDelta + cpuSystemDelta;

    const cpuCount = Math.max(1, os.cpus().length);
    const cpuCorePercent =
      elapsedMicros > 0 ? (cpuTotalDelta / elapsedMicros) * 100 : 0;
    const cpuPercent = cpuCorePercent / cpuCount;
    const [loadAverage1m, loadAverage5m, loadAverage15m] = os.loadavg();
    const totalSystemMemoryBytes = os.totalmem();
    const freeSystemMemoryBytes = os.freemem();
    const usedSystemMemoryBytes = Math.max(
      0,
      totalSystemMemoryBytes - freeSystemMemoryBytes,
    );
    const heapUsageRate =
      memory.heapTotal > 0 ? memory.heapUsed / memory.heapTotal : 0;
    const systemMemoryUsageRate =
      totalSystemMemoryBytes > 0
        ? usedSystemMemoryBytes / totalSystemMemoryBytes
        : 0;

    this.lastCpuSample = nowCpu;
    this.lastCpuSampleAt = nowTs;

    return {
      processId: process.pid,
      nodeVersion: process.version,
      platform: process.platform,
      cpuCount,
      rssMb: memory.rss / (1024 * 1024),
      heapUsedMb: memory.heapUsed / (1024 * 1024),
      heapTotalMb: memory.heapTotal / (1024 * 1024),
      heapUsageRate,
      cpuPercent,
      cpuCorePercent,
      eventLoopLagMs: this.lastEventLoopLagMs,
      uptimeSeconds: process.uptime(),
      loadAverage1m,
      loadAverage5m,
      loadAverage15m,
      totalSystemMemoryMb: totalSystemMemoryBytes / (1024 * 1024),
      freeSystemMemoryMb: freeSystemMemoryBytes / (1024 * 1024),
      usedSystemMemoryMb: usedSystemMemoryBytes / (1024 * 1024),
      systemMemoryUsageRate,
    };
  }

  private ensureEventLoopMonitor(): void {
    if (this.eventLoopMonitorTimer) {
      return;
    }

    let expected = Date.now() + 1000;
    this.eventLoopMonitorTimer = setInterval(() => {
      const now = Date.now();
      this.lastEventLoopLagMs = Math.max(0, now - expected);
      expected = now + 1000;
    }, 1000);

    this.eventLoopMonitorTimer.unref?.();
  }

  private async ensureStressUser(slot: number, bot: BotProfileConfig): Promise<User> {
    const email = `stress_bot_${slot}@stress.local`;
    const nickname = `stress_bot_${slot}`;
    const displayName = `${bot.nickname || "StressBot"}#${slot}`;
    const deckCardIds = this.normalizeDeckFromBot(bot);

    let user = await this.userRepo.findOne({
      where: { email },
      relations: ["profile", "progress"],
    });

    if (!user) {
      user = this.userRepo.create({
        email,
        passwordHash: "",
        isGuest: true,
        isBanned: false,
        bannedUntil: null,
        banReason: null,
      });
      await this.userRepo.save(user);
    }

    let profile = await this.profileRepo.findOne({
      where: { user: { id: user.id } },
    });
    if (!profile) {
      profile = this.profileRepo.create({
        user,
        nickname,
        displayName,
        level: 14,
        exp: 0,
        clanName: null,
        clanTag: null,
      });
      await this.profileRepo.save(profile);
    } else if (profile.displayName !== displayName) {
      profile.displayName = displayName;
      await this.profileRepo.save(profile);
    }

    let progress = await this.progressRepo.findOne({
      where: { user: { id: user.id } },
    });
    if (!progress) {
      progress = this.progressRepo.create({
        user,
        trophies: 0,
        bestTrophies: 0,
        wins: 0,
        losses: 0,
        threeCrownWins: 0,
        winStreak: 0,
        bestWinStreak: 0,
      });
      await this.progressRepo.save(progress);
    }

    let deck0 = await this.deckRepo.findOne({
      where: { user: { id: user.id }, index: 0 },
    });
    if (!deck0) {
      deck0 = this.deckRepo.create({
        user,
        index: 0,
        name: "Stress Deck",
        cardIds: deckCardIds,
        isActive: true,
      });
      await this.deckRepo.save(deck0);
    } else {
      deck0.cardIds = deckCardIds;
      deck0.isActive = true;
      await this.deckRepo.save(deck0);
    }

    const units = await this.unitRepo.find({
      where: { user: { id: user.id } },
    });
    const byUnitId = new Map<string, PlayerUnit>();
    for (const unit of units) {
      byUnitId.set(unit.unitId, unit);
    }

    const changedUnits: PlayerUnit[] = [];
    for (const deckCard of bot.deck ?? []) {
      const unitId = String(deckCard?.unitId ?? "").trim();
      if (!unitId) continue;

      const level = Math.max(1, Math.floor(Number(deckCard.level ?? 1)));
      const existing = byUnitId.get(unitId);
      if (!existing) {
        changedUnits.push(
          this.unitRepo.create({
            user,
            unitId,
            level,
            copies: 10_000,
          }),
        );
        continue;
      }

      if (existing.level !== level || existing.copies < 10_000) {
        existing.level = level;
        existing.copies = Math.max(existing.copies, 10_000);
        changedUnits.push(existing);
      }
    }

    if (changedUnits.length > 0) {
      await this.unitRepo.save(changedUnits);
    }

    return user;
  }

  private normalizeDeckFromBot(bot: BotProfileConfig): string[] {
    const out: string[] = [];
    for (const entry of bot.deck ?? []) {
      const unitId = String(entry?.unitId ?? "").trim();
      if (!unitId) continue;
      if (unitId.length > 64) continue;
      out.push(unitId);
    }

    if (out.length > 0) {
      return out;
    }

    const fallbackUnit = DataStore.getUnits()[0]?.id ?? "unknown_unit";
    return [fallbackUnit];
  }

  private pickBotProfile(arenaId: string, salt: number): BotProfileConfig {
    const trophies = Math.max(0, salt * 100);
    const byArena = BotStore.pickBotForArenaAndTrophies(arenaId, trophies);
    if (byArena) {
      return byArena;
    }

    const allArenas = BotStore.getAllArenas().filter(
      (arena) => Array.isArray(arena.bots) && arena.bots.length > 0,
    );
    if (allArenas.length === 0) {
      throw new Error("NO_BOT_PROFILES_CONFIGURED");
    }

    const arena = allArenas[salt % allArenas.length];
    return arena.bots[salt % arena.bots.length];
  }

  private resolveModeId(rawModeId: unknown): string {
    const requested = this.normalizeText(rawModeId, 64);
    const gameplay = DataStore.getGameplaySettings();
    const fallback =
      (gameplay?.defaultModeId ?? gameplay?.selectedModeId ?? "classic_1v1").trim() ||
      "classic_1v1";

    const modes = gameplay?.modes ?? [];
    if (modes.length === 0) {
      return requested ?? fallback;
    }

    if (requested) {
      const exists = modes.find((mode) => mode.modeId === requested);
      if (exists) return exists.modeId;
    }

    const fallbackMode = modes.find((mode) => mode.modeId === fallback);
    if (fallbackMode) return fallbackMode.modeId;
    return modes[0].modeId;
  }

  private resolveArenaId(rawArenaId: unknown): string {
    const requested = this.normalizeText(rawArenaId, 64);
    if (requested) {
      return requested;
    }

    const botArena = BotStore.getAllArenas().find(
      (arena) => Array.isArray(arena.bots) && arena.bots.length > 0,
    );
    if (botArena?.arenaId) {
      return botArena.arenaId;
    }

    const firstArena = DataStore.getArenas()[0];
    if (firstArena?.arenaId) {
      return firstArena.arenaId;
    }

    throw new Error("NO_ARENA_AVAILABLE");
  }

  private resolvePreferredRegion(rawPreferredRegion: unknown): string {
    if (typeof rawPreferredRegion === "string") {
      const normalized = rawPreferredRegion.trim().toLowerCase();
      if (normalized.length > 0) {
        return normalized.slice(0, 32);
      }
    }

    return scalingConfig.region;
  }

  private buildRunId(): string {
    return `stress_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
  }

  private buildMatchId(runId: string, index: number): string {
    return `SB_${runId}_${index.toString(36)}`;
  }

  private normalizeText(raw: unknown, maxLen: number): string | null {
    if (typeof raw !== "string") return null;
    const normalized = raw.trim();
    if (!normalized) return null;
    return normalized.slice(0, maxLen);
  }

  private clampInt(
    raw: unknown,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  }
}
