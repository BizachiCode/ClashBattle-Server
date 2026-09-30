import { Client } from "colyseus";
import { PlayerBattleState } from "../Schema/BattleRoomSchema.js";
import { battleRoomConfig } from "../../config.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { BattleSession } from "../../modules/BattleSimulation/Session/BattleSession.js";
import { PlayCardPayload } from "../../modules/DTOs/BattleProtocolDTO.js";
import { TelemetryEventName } from "../../modules/Telemetry/TelemetryEventCatalog.js";

interface PlayCardInputGuard {
  windowStartMs: number;
  requestsInWindow: number;
  violationWindowStartMs: number;
  violationsInWindow: number;
  blockedUntilMs: number;
  lastAcceptedAtMs: number;
  recentRequestIds: number[];
  recentRequestIdSet: Set<number>;
}

type BattleTelemetrySeverity = "debug" | "info" | "warn" | "error";

/** BattleSession.playCard rejections caused by player input (not server faults). */
const EXPECTED_PLAY_CARD_REJECTIONS: ReadonlySet<string> = new Set([
  "MATCH_NOT_STARTED",
  "CARD_NOT_IN_DECK",
  "NOT_ENOUGH_ELIXIR",
  "INVALID_CELL_COORDS",
  "PLACEMENT_NOT_ALLOWED",
  // Multi-cell building whose footprint leaves the legal area (Buildings/BuildingPlacementRules).
  "PLACEMENT_FOOTPRINT_BLOCKED",
  "USER_NOT_IN_MATCH",
]);

interface BattleRoomPlayCardHandlerDeps {
  isRoomActive: () => boolean;
  getSession: () => BattleSession | undefined;
  getMatch: () => BattleMatch | undefined;
  getPlayerState: (sessionId: string) => PlayerBattleState | undefined;
  isClientReady: (sessionId: string) => boolean;
  getInitialCardPlayDelaySeconds: () => number;
  getDefaultDeployDelaySeconds: () => number;
  getServerTick: () => number;
  recordIncomingPayload: (payload: unknown) => void;
  recordOutgoingPayload: (payload: unknown, recipients: number) => void;
  trackBattleTelemetry: (
    eventName: string,
    severity: BattleTelemetrySeverity,
    payload?: Record<string, unknown>,
    userId?: number | null,
  ) => void;
  verboseInputLogs: boolean;
  playCardRateWindowMs: number;
  playCardBurstLimitPerWindow: number;
  playCardMinIntervalMs: number;
  playCardRecentRequestCacheSize: number;
  playCardViolationWindowMs: number;
  playCardMaxViolationsInWindow: number;
  playCardBlockMs: number;
}

export class BattleRoomPlayCardHandler {
  private readonly playCardGuards = new Map<string, PlayCardInputGuard>();

  constructor(private readonly deps: BattleRoomPlayCardHandlerDeps) {}

  clearGuard(sessionId: string): void {
    this.playCardGuards.delete(sessionId);
  }

  clearAllGuards(): void {
    this.playCardGuards.clear();
  }

  cleanupStaleGuards(activeClients: Iterable<{ sessionId: string }>): void {
    const activeSessionIds = new Set<string>();
    for (const client of activeClients) {
      activeSessionIds.add(client.sessionId);
    }

    for (const sessionId of this.playCardGuards.keys()) {
      if (!activeSessionIds.has(sessionId)) {
        this.playCardGuards.delete(sessionId);
      }
    }
  }

  handle(client: Client, msg: PlayCardPayload): void {
    if (!this.deps.isRoomActive()) return;

    const session = this.deps.getSession();
    const match = this.deps.getMatch();
    if (!session || !match) return;

    this.deps.recordIncomingPayload(msg);

    const nowMs = Date.now();
    const guard = this.getOrCreatePlayCardGuard(client.sessionId);
    const authUserId =
      typeof client.authData?.id === "number" ? client.authData.id : undefined;

    if (!msg || typeof msg !== "object") {
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "INVALID_MESSAGE_PAYLOAD",
        -1,
        null,
        authUserId,
      );
      return;
    }

    const playerState = this.deps.getPlayerState(client.sessionId);
    const requestId =
      typeof msg.requestId === "number" ? Math.trunc(msg.requestId) : -1;

    if (nowMs < guard.blockedUntilMs) {
      this.rejectPlayCard(
        client,
        "TEMP_BLOCKED",
        { blockedForMs: guard.blockedUntilMs - nowMs },
        requestId,
      );
      return;
    }

    if (nowMs - guard.windowStartMs >= this.deps.playCardRateWindowMs) {
      guard.windowStartMs = nowMs;
      guard.requestsInWindow = 0;
    }

    guard.requestsInWindow += 1;
    if (guard.requestsInWindow > this.deps.playCardBurstLimitPerWindow) {
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "RATE_LIMITED",
        requestId,
        {
          windowMs: this.deps.playCardRateWindowMs,
          maxRequests: this.deps.playCardBurstLimitPerWindow,
        },
        playerState?.userId ?? authUserId,
      );
      return;
    }

    if (requestId >= 0 && guard.recentRequestIdSet.has(requestId)) {
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "DUPLICATE_REQUEST",
        requestId,
        null,
        playerState?.userId ?? authUserId,
      );
      return;
    }

    if (nowMs - guard.lastAcceptedAtMs < this.deps.playCardMinIntervalMs) {
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "INPUT_TOO_FAST",
        requestId,
        {
          minIntervalMs: this.deps.playCardMinIntervalMs,
        },
        playerState?.userId ?? authUserId,
      );
      return;
    }

    if (!playerState) {
      this.rejectPlayCard(client, "PLAYER_STATE_NOT_FOUND", null, requestId);
      return;
    }

    if (!this.deps.isClientReady(client.sessionId)) {
      console.log("[BattleRoom] play_card ignored (not ready)");
      this.rejectPlayCard(client, "NOT_READY", null, requestId);
      return;
    }

    const introDelay = this.deps.getInitialCardPlayDelaySeconds();
    if (session.sim.elapsedSeconds < introDelay) {
      this.rejectPlayCard(
        client,
        "MATCH_INTRO_LOCK",
        {
          waitSeconds: introDelay,
          elapsedSeconds: session.sim.elapsedSeconds,
        },
        requestId,
      );
      return;
    }

    const { cardIndex, cellX, cellY } = msg;

    if (!this.isFiniteIntInRange(cardIndex, 0, 1024)) {
      console.warn(
        `[BattleRoom] play_card rejected: invalid cardIndex from session=${client.sessionId}`,
      );
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "INVALID_CARD_INDEX",
        requestId,
        null,
        playerState.userId,
      );
      return;
    }

    const coordRange = battleRoomConfig.cellCoordRange;
    if (
      !this.isFiniteIntInRange(cellX, -coordRange, coordRange) ||
      !this.isFiniteIntInRange(cellY, -coordRange, coordRange)
    ) {
      console.warn(
        `[BattleRoom] play_card rejected: missing or invalid cell coordinates user=${playerState.userId}`,
      );
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "INVALID_CELL_COORDINATES",
        requestId,
        null,
        playerState.userId,
      );
      return;
    }

    const deck = playerState.isPlayer1
      ? match.player1DeckCardIds
      : match.player2DeckCardIds;

    if (!deck || deck.length === 0) {
      this.rejectPlayCard(client, "DECK_NOT_FOUND", null, requestId);
      return;
    }

    if (cardIndex < 0 || cardIndex >= deck.length) {
      this.rejectPlayCardWithViolation(
        client,
        guard,
        nowMs,
        "CARD_INDEX_OUT_OF_RANGE",
        requestId,
        null,
        playerState.userId,
      );
      return;
    }

    const unitId = deck[cardIndex];

    try {
      const deployDelay = this.deps.getDefaultDeployDelaySeconds();

      if (this.deps.verboseInputLogs) {
        console.log(
          `[BattleRoom] play_card request user=${playerState.userId} session=${client.sessionId} cardIndex=${cardIndex} unitId=${unitId} cell=(${cellX},${cellY})`,
        );
      }

      session.playCard(
        playerState.userId,
        unitId,
        deployDelay,
        cellX,
        cellY,
      );

      if (this.deps.verboseInputLogs) {
        console.log(
          `[BattleRoom] play_card accepted user=${playerState.userId} unitId=${unitId} cell=(${cellX},${cellY})`,
        );
      }

      playerState.elixir = session.getElixirForUser(playerState.userId);
      playerState.lastProcessedInputTick = this.deps.getServerTick();
      guard.lastAcceptedAtMs = nowMs;
      this.rememberRequestId(guard, requestId);

      const acceptedPayload = {
        requestId,
        cardIndex,
        unitId,
        cellX,
        cellY,
      };
      this.deps.recordOutgoingPayload(acceptedPayload, 1);
      client.send("play_card_accepted", acceptedPayload);
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "PLAY_CARD_FAILED";
      // Player-input rejections (bad cell, no elixir...) are normal gameplay: the
      // client gets play_card_rejected and shows it. Only unexpected failures log.
      if (EXPECTED_PLAY_CARD_REJECTIONS.has(reason)) {
        if (this.deps.verboseInputLogs) {
          console.log(
            `[BattleRoom] play_card rejected user=${playerState.userId} reason=${reason} cell=(${cellX},${cellY})`,
          );
        }
      } else {
        console.warn(
          `[BattleRoom] play_card error user=${playerState.userId}:`,
          err,
        );
      }
      this.rejectPlayCard(client, reason, null, requestId);
    }
  }

  private rejectPlayCard(
    client: Client,
    reason: string,
    details?: any,
    requestId?: number | null,
  ): void {
    const payload = {
      requestId: typeof requestId === "number" ? Math.trunc(requestId) : -1,
      reason,
      details: details ?? null,
    };

    this.deps.recordOutgoingPayload(payload, 1);
    client.send("play_card_rejected", payload);
  }

  private getOrCreatePlayCardGuard(sessionId: string): PlayCardInputGuard {
    let guard = this.playCardGuards.get(sessionId);
    if (guard) return guard;

    const now = Date.now();
    guard = {
      windowStartMs: now,
      requestsInWindow: 0,
      violationWindowStartMs: now,
      violationsInWindow: 0,
      blockedUntilMs: 0,
      lastAcceptedAtMs: Number.MIN_SAFE_INTEGER,
      recentRequestIds: [],
      recentRequestIdSet: new Set<number>(),
    };
    this.playCardGuards.set(sessionId, guard);
    return guard;
  }

  private rememberRequestId(guard: PlayCardInputGuard, requestId: number): void {
    if (requestId < 0) return;

    guard.recentRequestIdSet.add(requestId);
    guard.recentRequestIds.push(requestId);

    while (guard.recentRequestIds.length > this.deps.playCardRecentRequestCacheSize) {
      const oldest = guard.recentRequestIds.shift();
      if (oldest === undefined) break;
      guard.recentRequestIdSet.delete(oldest);
    }
  }

  private registerPlayCardViolation(
    guard: PlayCardInputGuard,
    nowMs: number,
  ): { blocked: boolean; blockedForMs: number; violationCount: number } {
    if (nowMs - guard.violationWindowStartMs >= this.deps.playCardViolationWindowMs) {
      guard.violationWindowStartMs = nowMs;
      guard.violationsInWindow = 0;
    }

    guard.violationsInWindow += 1;

    if (guard.violationsInWindow >= this.deps.playCardMaxViolationsInWindow) {
      guard.blockedUntilMs = Math.max(guard.blockedUntilMs, nowMs + this.deps.playCardBlockMs);
      guard.violationWindowStartMs = nowMs;
      guard.violationsInWindow = 0;

      return {
        blocked: true,
        blockedForMs: Math.max(0, guard.blockedUntilMs - nowMs),
        violationCount: this.deps.playCardMaxViolationsInWindow,
      };
    }

    return {
      blocked: false,
      blockedForMs: 0,
      violationCount: guard.violationsInWindow,
    };
  }

  private rejectPlayCardWithViolation(
    client: Client,
    guard: PlayCardInputGuard,
    nowMs: number,
    reason: string,
    requestId: number,
    details?: Record<string, unknown> | null,
    userId?: number,
  ): void {
    const violation = this.registerPlayCardViolation(guard, nowMs);

    this.deps.trackBattleTelemetry(
      TelemetryEventName.BattlePlayCardRejected,
      violation.blocked ? "warn" : "debug",
      {
        sessionId: client.sessionId,
        reason,
        blocked: violation.blocked,
        blockedForMs: violation.blockedForMs,
        violationCount: violation.violationCount,
      },
      userId,
    );

    if (!violation.blocked) {
      this.rejectPlayCard(client, reason, details ?? null, requestId);
      return;
    }

    console.warn(
      `[BattleRoom][AntiCheat] Temporary play_card block user=${userId ?? "unknown"} session=${client.sessionId} reason=${reason} blockMs=${violation.blockedForMs}`,
    );

    this.rejectPlayCard(
      client,
      "TEMP_BLOCKED",
      {
        blockedForMs: violation.blockedForMs,
        violationReason: reason,
        maxViolationsInWindow: this.deps.playCardMaxViolationsInWindow,
        windowMs: this.deps.playCardViolationWindowMs,
      },
      requestId,
    );
  }

  private isFiniteIntInRange(value: unknown, min: number, max: number): boolean {
    if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
      return false;
    }

    return value >= min && value <= max;
  }
}
