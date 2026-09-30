// src/modules/Metrics/index.ts

import { Registry, collectDefaultMetrics, Counter, Gauge, Histogram } from "prom-client";

/**
 * @summary Prometheus registry for the entire process.
 *
 * Lives once per process. `collectDefaultMetrics` adds Node-level vitals
 * (event-loop lag, RSS, gc duration, etc) - these are essentially free.
 * Custom gameplay metrics are declared below.
 *
 * Performance notes:
 *  - `inc()` and `observe()` are O(1) but still cost a few ns each. Do NOT
 *    call them from inside per-unit / per-tick loops. Aggregate per-tick
 *    counts into a local variable and add once at the end of the tick.
 *  - Histograms with many buckets allocate more memory and slow observe().
 *    The default bucket list for tick duration is tuned for 1-50ms range.
 *  - `prom-client` writes are synchronous (no IO). Scrape is the only IO
 *    and only happens when Prometheus pulls /metrics.
 */
export const metricsRegistry = new Registry();

collectDefaultMetrics({
  register: metricsRegistry,
  prefix: "node_",
});

// ---------------------------------------------------------------------------
// Battle metrics
// ---------------------------------------------------------------------------

/** Number of battle rooms currently active in this process. */
export const battleRoomsGauge = new Gauge({
  name: "clash_battle_rooms_active",
  help: "Active BattleRoom instances on this process.",
  registers: [metricsRegistry],
});

/**
 * Tick duration histogram. We sample at the end of step() so the value is
 * the full simulation phase + state sync.
 *
 * Buckets are in milliseconds, sized for a 20-50 TPS server: anything past
 * 50ms is already a frame skip on a 20 TPS tick, anything past 200ms is a
 * cataclysm worth paging on.
 */
export const tickDurationHistogram = new Histogram({
  name: "clash_battle_tick_duration_ms",
  help: "Duration of a single BattleSimulation tick (step + sync) in ms.",
  buckets: [0.5, 1, 2, 3, 5, 8, 12, 20, 32, 50, 80, 120, 200],
  registers: [metricsRegistry],
});

/** Total number of attack swings that entered Windup phase. */
export const attackStartsCounter = new Counter({
  name: "clash_combat_attack_starts_total",
  help: "Attack swings entering Windup phase.",
  registers: [metricsRegistry],
});

/** Total number of attack swings that landed their hit. */
export const attackHitsCounter = new Counter({
  name: "clash_combat_attack_hits_total",
  help: "Attack swings that successfully applied damage.",
  registers: [metricsRegistry],
});

/** Total number of attack swings cancelled before hit, broken down by reason. */
export const attackCancelsCounter = new Counter({
  name: "clash_combat_attack_cancels_total",
  help: "Attack swings cancelled before applying damage.",
  labelNames: ["reason"],
  registers: [metricsRegistry],
});

/** Total projectiles spawned. */
export const projectilesSpawnedCounter = new Counter({
  name: "clash_combat_projectiles_spawned_total",
  help: "Projectiles spawned by ranged units or towers.",
  registers: [metricsRegistry],
});

/** Total projectile impacts. */
export const projectileImpactsCounter = new Counter({
  name: "clash_combat_projectile_impacts_total",
  help: "Projectile impact events resolved.",
  registers: [metricsRegistry],
});

// ---------------------------------------------------------------------------
// Match lifecycle metrics
// ---------------------------------------------------------------------------

/** Matches completed, broken down by reason ("time_out", "king_destroyed", etc). */
export const matchesEndedCounter = new Counter({
  name: "clash_match_ended_total",
  help: "Matches finished, labelled by termination reason.",
  labelNames: ["reason"],
  registers: [metricsRegistry],
});

/** Match duration histogram (seconds). */
export const matchDurationHistogram = new Histogram({
  name: "clash_match_duration_seconds",
  help: "Match duration in seconds, from creation to completion.",
  buckets: [15, 30, 60, 90, 120, 180, 240, 300, 420, 600],
  registers: [metricsRegistry],
});

// ---------------------------------------------------------------------------
// Matchmaking metrics
// ---------------------------------------------------------------------------

/**
 * Tickets in QUEUED at the start of the last pairing tick. Only the node that
 * ran the tick writes it, so scrape it with max() across instances.
 */
export const matchmakingQueueDepthGauge = new Gauge({
  name: "matchmaking_queue_depth",
  help: "Matchmaking tickets in QUEUED status observed by the last pairing tick.",
  registers: [metricsRegistry],
});

/** Wall time of one pairing tick in seconds (skipped ticks are not observed). */
export const matchmakingPairingTickHistogram = new Histogram({
  name: "matchmaking_pairing_tick_seconds",
  help: "Duration of one central matchmaking pairing tick in seconds.",
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

/** Matches created by matchmaking, labelled human (PvP pair) or bot (fallback). */
export const matchmakingMatchesCreatedCounter = new Counter({
  name: "matchmaking_matches_created_total",
  help: "Matches created by matchmaking, by opponent type.",
  labelNames: ["type"],
  registers: [metricsRegistry],
});

/**
 * Reserved pairs rolled back to QUEUED (lost reservation race, room creation
 * failure, half-linked pair). A sustained non-zero rate needs a look.
 */
export const matchmakingReservationRevertsCounter = new Counter({
  name: "matchmaking_reservation_reverts_total",
  help: "Ticket reservations rolled back to QUEUED before a match went live.",
  registers: [metricsRegistry],
});

// ---------------------------------------------------------------------------
// HTTP metrics (used by both /metrics and ad-hoc instrumentation)
// ---------------------------------------------------------------------------

/** HTTP request durations grouped by route and status family. */
export const httpRequestDurationHistogram = new Histogram({
  name: "clash_http_request_duration_ms",
  help: "HTTP request duration in milliseconds.",
  labelNames: ["method", "route", "status"],
  buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500],
  registers: [metricsRegistry],
});
