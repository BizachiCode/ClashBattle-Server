import fs from "node:fs";
import path from "node:path";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";

function loadEnvironmentFiles(): void {
  const cwd = process.cwd();
  const initialNodeEnv = (process.env.NODE_ENV ?? "development")
    .trim()
    .toLowerCase();
  const normalizedNodeEnv = initialNodeEnv.length > 0 ? initialNodeEnv : "development";
  const externallyProvidedKeys = new Set(Object.keys(process.env));

  const envFiles = [
    ".env",
    `.env.${normalizedNodeEnv}`,
  ];

  for (const filename of envFiles) {
    const fullPath = path.join(cwd, filename);
    if (!fs.existsSync(fullPath)) {
      continue;
    }

    const content = fs.readFileSync(fullPath, "utf8");
    const parsed = parseDotenv(content);
    for (const [key, value] of Object.entries(parsed)) {
      if (externallyProvidedKeys.has(key)) {
        continue;
      }
      process.env[key] = value;
    }
  }

  if (!process.env.NODE_ENV || process.env.NODE_ENV.trim().length === 0) {
    process.env.NODE_ENV = normalizedNodeEnv;
  }
}

loadEnvironmentFiles();

const finiteNumber = (fallback: number, integer = false) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === null || value === "") {
        return fallback;
      }
      return value;
    },
    integer
      ? z.coerce.number().finite().int()
      : z.coerce.number().finite(),
  );

function parseEnvBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (value.length === 0) return fallback;
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: finiteNumber(2567, true),

  // Database
  MYSQL_HOST: z.string().default("localhost"),
  MYSQL_PORT: finiteNumber(3306, true),
  MYSQL_USERNAME: z.string().default("root"),
  MYSQL_PASSWORD: z.string().default(""),
  MYSQL_DATABASE: z.string().default("clash_backend"),
  DB_SYNCHRONIZE: z.string().optional(),
  DB_LOGGING: z.string().optional(),
  DB_CONNECTION_LIMIT: finiteNumber(20, true),
  DB_CONNECT_TIMEOUT: finiteNumber(5000, true),
  DB_INIT_TIMEOUT_MS: finiteNumber(10000, true),

  // Auth & Security
  JWT_SECRET: z.string().default("CHANGE_ME_SECRET"),
  // Session lifetimes (security settings). The access token is sent with every
  // request; the refresh token is the only credential the client keeps on the
  // device for auto-login (POST /auth/refresh), so no password is ever stored.
  JWT_ACCESS_TOKEN_TTL_SECONDS: finiteNumber(172800, true),
  JWT_REFRESH_TOKEN_TTL_DAYS: finiteNumber(60, true),
  ADMIN_API_KEY: z.string().default("changeme_admin_key"),
  ADMIN_BUNDLE_MAX_BYTES: finiteNumber(5 * 1024 * 1024, true),
  ALLOW_ADMIN_KEY_IN_BODY: z.string().optional(),

  // Express
  EXPRESS_JSON_LIMIT: z.string().default("512kb"),
  TRUST_PROXY: z.string().optional(),
  CORS_ORIGIN: z.string().optional(),
  TELEMETRY_MAX_PAYLOAD_BYTES: finiteNumber(8192, true),
  TELEMETRY_QUEUE_MAX_SIZE: finiteNumber(4000, true),
  TELEMETRY_FLUSH_INTERVAL_MS: finiteNumber(1000, true),
  TELEMETRY_BATCH_SIZE: finiteNumber(128, true),
  TELEMETRY_RETENTION_DAYS: finiteNumber(90, true),
  TELEMETRY_CLEANUP_INTERVAL_MS: finiteNumber(3600000, true),
  TELEMETRY_ALERT_CRASHES_PER_HOUR: finiteNumber(30, true),
  TELEMETRY_ALERT_FUNNEL_MIN_CONVERSION: finiteNumber(0.45),
  TELEMETRY_ALERT_MATCH_DNF_MAX_RATE: finiteNumber(0.15),

  // Distributed runtime / scaling
  ENABLE_REDIS_MATCHMAKER: z.string().optional(),
  REDIS_URL: z.string().default(""),
  REDIS_HOST: z.string().default("127.0.0.1"),
  REDIS_PORT: finiteNumber(6379, true),
  REDIS_USERNAME: z.string().default(""),
  REDIS_PASSWORD: z.string().default(""),
  REDIS_DB: finiteNumber(0, true),
  REDIS_TLS: z.string().optional(),
  SERVER_REGION: z.string().default("local"),
  SERVER_NODE_ROLE: z.string().default("all"),
  SERVER_PUBLIC_ADDRESS: z.string().default(""),

  // Monitoring
  ENABLE_MONITOR: z.string().optional(),
  MONITOR_TOKEN: z.string().default(""),
  MONITOR_ALLOW_QUERY_TOKEN: z.string().optional(),

  // Debug & feature flags
  ENABLE_DEBUG_ROUTES: z.string().optional(),
  DEBUG_ROUTES_TOKEN: z.string().default(""),
  DEBUG_ALLOW_QUERY_TOKEN: z.string().optional(),
  ENABLE_UNSAFE_DEV_ROUTES: z.string().optional(),
  ENABLE_PUBLIC_CONFIG_ROUTES: z.string().optional(),
  ALLOW_CLIENT_BATTLE_RESULT_ROUTE: z.string().optional(),
  BATTLE_VERBOSE_INPUT_LOGS: z.string().optional(),
  BATTLE_VERBOSE_SESSION_LOGS: z.string().optional(),
  BATTLE_VERBOSE_SIM_LOGS: z.string().optional(),
  DEBUG_PATHING: z.string().optional(),
  DEBUG_MOVEMENT: z.string().default(""),
  DEBUG_MOVEMENT_TICKS: z.string().optional(),

  // Battle realtime tuning
  BATTLE_TICK_RATE: finiteNumber(20, true),
  BATTLE_NET_TICK_RATE: finiteNumber(20, true),
  BATTLE_PLAYCARD_WINDOW_MS: finiteNumber(1000, true),
  BATTLE_PLAYCARD_BURST: finiteNumber(20, true),
  BATTLE_PLAYCARD_MIN_INTERVAL_MS: finiteNumber(70, true),
  BATTLE_PLAYCARD_REQUEST_CACHE: finiteNumber(64, true),
  BATTLE_PLAYCARD_VIOLATION_WINDOW_MS: finiteNumber(12000, true),
  BATTLE_PLAYCARD_MAX_VIOLATIONS: finiteNumber(8, true),
  BATTLE_PLAYCARD_BLOCK_MS: finiteNumber(8000, true),

  // Battle room limits (server lifecycle / perf only - game-feel knobs
  // like bot thinking time live in gameplay_settings.json now)
  BATTLE_MAX_CATCH_UP_TICKS: finiteNumber(2, true),
  BATTLE_EMPTY_ROOM_GRACE_BASE_MS: finiteNumber(90000, true),
  BATTLE_GUARD_CLEANUP_INTERVAL_MS: finiteNumber(30000, true),
  BATTLE_CELL_COORD_RANGE: finiteNumber(8192, true),
  BATTLE_DISCONNECT_TIMEOUT_MS: finiteNumber(3000, true),
  BATTLE_SEAT_RESERVATION_SECONDS: finiteNumber(45, true),
  BATTLE_STRESS_HEADLESS_MODE: z.string().optional(),
  BATTLE_STRESS_HEADLESS_SNAPSHOT_INTERVAL_MS: finiteNumber(1000, true),
  BATTLE_CATCHUP_LOG_INTERVAL_MS: finiteNumber(5000, true),
  BATTLE_CATCHUP_LOG_MIN_TICKS: finiteNumber(2, true),
  // Starts the match once one player has been ready this long while the
  // opponent never finished loading.
  BATTLE_FORCE_START_SECONDS: finiteNumber(30, true),

  // Movement tuning (lane bias, per-tick caps, walkable search) is gameplay:
  // it lives in Unity's GameplaySettings > Movement (Session/BattleTuning).

  // Simulation memory
  BATTLE_MAX_POOLED_BUCKETS: finiteNumber(64, true),

  // NOTE: Multi-spawn timing + tower base stats (HP / damage / range /
  // cooldown) + bot AI thinking cadence + initial card delay all live in
  // the Unity-exported gameplay_settings.json - see GameplaySettingsConfig.
  // Pathfinding fallback radii are hard-coded in BattleMapAdapter since
  // they're engine internals, not gameplay tuning.

  // Matchmaking pairing loop. ON = pairing, bot fallback and queue expiry
  // run in one central tick and the HTTP handlers only create/read tickets.
  // OFF = the old behaviour where every status poll runs a pairing attempt.
  MATCHMAKING_LOOP_ENABLED: z.string().optional(),
  MATCHMAKING_LOOP_TICK_MS: finiteNumber(500, true),
  // Per-tick caps: room creation is a remote call, so a burst must be bounded.
  MATCHMAKING_LOOP_MAX_PAIRS_PER_TICK: finiteNumber(40, true),
  MATCHMAKING_LOOP_MAX_BOTS_PER_TICK: finiteNumber(10, true),
  // Cleanup of dead matchmaking tickets (cancelled/expired/old matched).
  MATCHMAKING_TICKET_SWEEP_INTERVAL_MS: finiteNumber(600000, true),

  // Rate limits
  RATE_LIMIT_GLOBAL_MAX: finiteNumber(100, true),
  RATE_LIMIT_GLOBAL_WINDOW_MS: finiteNumber(60000, true),
  RATE_LIMIT_AUTH_MAX: finiteNumber(30, true),
  RATE_LIMIT_MATCHMAKING_MAX: finiteNumber(10, true),
  RATE_LIMIT_ADMIN_MAX: finiteNumber(6, true),
  RATE_LIMIT_CLAN_MAX: finiteNumber(20, true),
  RATE_LIMIT_TELEMETRY_MAX: finiteNumber(120, true),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("[Config] Invalid environment variables:", parsed.error.format());
  process.exit(1);
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === "production";

export const featureFlags = {
  trustProxy: parseEnvBoolean(env.TRUST_PROXY, !isProduction),
  enableRedisMatchmaker: parseEnvBoolean(env.ENABLE_REDIS_MATCHMAKER, false),
  redisTls: parseEnvBoolean(env.REDIS_TLS, false),
  enableMonitor: parseEnvBoolean(env.ENABLE_MONITOR, !isProduction),
  monitorAllowQueryToken: parseEnvBoolean(
    env.MONITOR_ALLOW_QUERY_TOKEN,
    !isProduction,
  ),
  enableDebugRoutes: parseEnvBoolean(env.ENABLE_DEBUG_ROUTES, !isProduction),
  debugAllowQueryToken: parseEnvBoolean(
    env.DEBUG_ALLOW_QUERY_TOKEN,
    !isProduction,
  ),
  enableUnsafeDevRoutes: parseEnvBoolean(
    env.ENABLE_UNSAFE_DEV_ROUTES,
    !isProduction,
  ),
  enablePublicConfigRoutes: parseEnvBoolean(
    env.ENABLE_PUBLIC_CONFIG_ROUTES,
    !isProduction,
  ),
  allowClientBattleResultRoute: parseEnvBoolean(
    env.ALLOW_CLIENT_BATTLE_RESULT_ROUTE,
    !isProduction,
  ),
  allowAdminKeyInBody: parseEnvBoolean(
    env.ALLOW_ADMIN_KEY_IN_BODY,
    !isProduction,
  ),
  verboseInputLogs: parseEnvBoolean(env.BATTLE_VERBOSE_INPUT_LOGS, false),
  verboseSessionLogs: parseEnvBoolean(env.BATTLE_VERBOSE_SESSION_LOGS, false),
  verboseSimulationLogs: parseEnvBoolean(env.BATTLE_VERBOSE_SIM_LOGS, false),
  debugPathing: parseEnvBoolean(env.DEBUG_PATHING, false),
  debugMovementFlag: env.DEBUG_MOVEMENT.trim(),
  debugMovementTicks: parseEnvBoolean(env.DEBUG_MOVEMENT_TICKS, false),
  stressHeadlessMode: parseEnvBoolean(env.BATTLE_STRESS_HEADLESS_MODE, true),
} as const;

const realtimeTickRate = clampInt(env.BATTLE_TICK_RATE, 10, 60);
const realtimeNetTickRate = clampInt(
  env.BATTLE_NET_TICK_RATE,
  5,
  realtimeTickRate,
);

export const battleRealtimeConfig = {
  tickRate: realtimeTickRate,
  netTickRate: realtimeNetTickRate,
  playCardWindowMs: clampInt(env.BATTLE_PLAYCARD_WINDOW_MS, 200, 5000),
  playCardBurstLimitPerWindow: clampInt(env.BATTLE_PLAYCARD_BURST, 2, 200),
  playCardMinIntervalMs: clampInt(env.BATTLE_PLAYCARD_MIN_INTERVAL_MS, 0, 1000),
  playCardRequestCacheSize: clampInt(env.BATTLE_PLAYCARD_REQUEST_CACHE, 8, 512),
  playCardViolationWindowMs: clampInt(env.BATTLE_PLAYCARD_VIOLATION_WINDOW_MS, 1000, 60000),
  playCardMaxViolationsInWindow: clampInt(env.BATTLE_PLAYCARD_MAX_VIOLATIONS, 2, 64),
  playCardBlockMs: clampInt(env.BATTLE_PLAYCARD_BLOCK_MS, 1000, 120000),
} as const;

export const dbConfig = {
  connectionLimit: env.DB_CONNECTION_LIMIT,
  connectTimeout: env.DB_CONNECT_TIMEOUT,
  initTimeoutMs: env.DB_INIT_TIMEOUT_MS,
} as const;

export const battleRoomConfig = {
  maxCatchUpTicks: env.BATTLE_MAX_CATCH_UP_TICKS,
  emptyRoomGraceBaseMs: env.BATTLE_EMPTY_ROOM_GRACE_BASE_MS,
  guardCleanupIntervalMs: env.BATTLE_GUARD_CLEANUP_INTERVAL_MS,
  cellCoordRange: env.BATTLE_CELL_COORD_RANGE,
  disconnectTimeoutMs: env.BATTLE_DISCONNECT_TIMEOUT_MS,
  seatReservationSeconds: clampInt(env.BATTLE_SEAT_RESERVATION_SECONDS, 15, 300),
  stressHeadlessMode: featureFlags.stressHeadlessMode,
  stressHeadlessSnapshotIntervalMs: clampInt(
    env.BATTLE_STRESS_HEADLESS_SNAPSHOT_INTERVAL_MS,
    100,
    10_000,
  ),
  catchUpLogIntervalMs: clampInt(env.BATTLE_CATCHUP_LOG_INTERVAL_MS, 250, 60_000),
  catchUpLogMinTicks: clampInt(env.BATTLE_CATCHUP_LOG_MIN_TICKS, 2, 16),
  forceStartSeconds: clampInt(env.BATTLE_FORCE_START_SECONDS, 5, 300),
} as const;

export const simConfig = {
  maxPooledBuckets: env.BATTLE_MAX_POOLED_BUCKETS,
} as const;

// sessionConfig removed - multi-spawn timing now reads from
// gameplaySettings (multiSpawnDelayBase/Variance/Radius/FallbackRings)
// with hard-coded engine fallbacks in BattleSession.ts.

// towerStatsConfig removed - see BattleMapAdapter for runtime reads from
// the Unity-exported gameplaySettings (with hard-coded engine fallbacks).

/**
 * @summary Central matchmaking pairing loop. `enabled` is the rollback switch
 * (false restores poll-driven pairing); the caps are clamped so a bad env
 * value can't turn the loop into an unbounded room-creation burst.
 */
export const matchmakingLoopConfig = {
  enabled: parseEnvBoolean(env.MATCHMAKING_LOOP_ENABLED, true),
  tickMs: clampInt(env.MATCHMAKING_LOOP_TICK_MS, 100, 10_000),
  maxPairsPerTick: clampInt(env.MATCHMAKING_LOOP_MAX_PAIRS_PER_TICK, 1, 500),
  maxBotsPerTick: clampInt(env.MATCHMAKING_LOOP_MAX_BOTS_PER_TICK, 0, 200),
  ticketSweepIntervalMs: clampInt(
    env.MATCHMAKING_TICKET_SWEEP_INTERVAL_MS,
    60_000,
    24 * 60 * 60 * 1000,
  ),
} as const;

export const rateLimitConfig = {
  globalMax: env.RATE_LIMIT_GLOBAL_MAX,
  globalWindowMs: env.RATE_LIMIT_GLOBAL_WINDOW_MS,
  authMax: env.RATE_LIMIT_AUTH_MAX,
  matchmakingMax: env.RATE_LIMIT_MATCHMAKING_MAX,
  adminMax: env.RATE_LIMIT_ADMIN_MAX,
  clanMax: env.RATE_LIMIT_CLAN_MAX,
  telemetryMax: env.RATE_LIMIT_TELEMETRY_MAX,
} as const;

export const adminConfig = {
  bundleMaxBytes: Math.max(1024, Math.floor(env.ADMIN_BUNDLE_MAX_BYTES)),
} as const;

export const telemetryConfig = {
  maxPayloadBytes: Math.max(256, Math.floor(env.TELEMETRY_MAX_PAYLOAD_BYTES)),
} as const;

export const telemetryPipelineConfig = {
  queueMaxSize: clampInt(env.TELEMETRY_QUEUE_MAX_SIZE, 100, 100000),
  flushIntervalMs: clampInt(env.TELEMETRY_FLUSH_INTERVAL_MS, 100, 60000),
  batchSize: clampInt(env.TELEMETRY_BATCH_SIZE, 1, 2000),
  retentionDays: clampInt(env.TELEMETRY_RETENTION_DAYS, 1, 3650),
  cleanupIntervalMs: clampInt(env.TELEMETRY_CLEANUP_INTERVAL_MS, 60000, 86400000),
} as const;

export const telemetryAlertConfig = {
  crashesPerHour: clampInt(env.TELEMETRY_ALERT_CRASHES_PER_HOUR, 1, 100000),
  funnelMinConversion: Math.max(
    0,
    Math.min(1, Number(env.TELEMETRY_ALERT_FUNNEL_MIN_CONVERSION)),
  ),
  matchDnfMaxRate: Math.max(
    0,
    Math.min(1, Number(env.TELEMETRY_ALERT_MATCH_DNF_MAX_RATE)),
  ),
} as const;

const normalizedServerRegion = env.SERVER_REGION.trim().toLowerCase() || "local";
const rawNodeRole = env.SERVER_NODE_ROLE.trim().toLowerCase();
const normalizedServerNodeRole =
  rawNodeRole === "battle" || rawNodeRole === "gateway" || rawNodeRole === "all"
    ? rawNodeRole
    : "all";

export const redisConfig = {
  enabled: featureFlags.enableRedisMatchmaker,
  useTls: featureFlags.redisTls,
  url: env.REDIS_URL.trim(),
  host: env.REDIS_HOST.trim() || "127.0.0.1",
  port: clampInt(env.REDIS_PORT, 1, 65535),
  username: env.REDIS_USERNAME.trim(),
  password: env.REDIS_PASSWORD,
  db: clampInt(env.REDIS_DB, 0, 15),
} as const;

export const scalingConfig = {
  region: normalizedServerRegion,
  nodeRole: normalizedServerNodeRole,
  publicAddress: env.SERVER_PUBLIC_ADDRESS.trim(),
} as const;

if (isProduction) {
  const looksLikePlaceholder = (value: string): boolean =>
    /(change[_-]?me|changeme|example|your[_-]?)/i.test(value);

  const productionErrors: string[] = [];

  if (
    env.JWT_SECRET === "CHANGE_ME_SECRET" ||
    env.JWT_SECRET.length < 32 ||
    looksLikePlaceholder(env.JWT_SECRET)
  ) {
    productionErrors.push(
      "JWT_SECRET must be set and have at least 32 characters in production.",
    );
  }

  if (
    env.ADMIN_API_KEY === "changeme_admin_key" ||
    env.ADMIN_API_KEY.length < 32 ||
    looksLikePlaceholder(env.ADMIN_API_KEY)
  ) {
    productionErrors.push(
      "ADMIN_API_KEY must be set and have at least 32 characters in production.",
    );
  }

  if (featureFlags.enableMonitor && env.MONITOR_TOKEN.trim().length === 0) {
    productionErrors.push(
      "MONITOR_TOKEN must be set when ENABLE_MONITOR is enabled in production.",
    );
  }

  if (featureFlags.enableDebugRoutes && env.DEBUG_ROUTES_TOKEN.trim().length === 0) {
    productionErrors.push(
      "DEBUG_ROUTES_TOKEN must be set when ENABLE_DEBUG_ROUTES is enabled in production.",
    );
  }

  if (productionErrors.length > 0) {
    console.error("[Config] Invalid production configuration:");
    for (const err of productionErrors) {
      console.error(` - ${err}`);
    }
    process.exit(1);
  }

  if (featureFlags.enableUnsafeDevRoutes) {
    console.warn(
      "[Config] WARNING: ENABLE_UNSAFE_DEV_ROUTES is enabled in production.",
    );
  }

  if (featureFlags.allowClientBattleResultRoute) {
    console.warn(
      "[Config] WARNING: ALLOW_CLIENT_BATTLE_RESULT_ROUTE is enabled in production.",
    );
  }

  if (featureFlags.allowAdminKeyInBody) {
    // The body channel makes the admin key visible to proxies, NGINX access
    // logs, error reporters, etc. Never enable in production unless you know
    // exactly which upstream component is filtering bodies before logging.
    console.warn(
      "[Config] WARNING: ALLOW_ADMIN_KEY_IN_BODY is enabled in production. " +
        "Admin keys may leak to upstream proxies / access logs.",
    );
  }
}
