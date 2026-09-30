import config from "@colyseus/tools";
import { matchMaker, type ServerOptions } from "@colyseus/core";
import { RedisDriver } from "@colyseus/redis-driver";
import express from "express";
import helmet from "helmet";
import { monitor } from "@colyseus/monitor";
import { playground } from "@colyseus/playground";
import { metricsRegistry } from "./modules/Metrics/index.js";
import { registerHealthRoutes } from "./modules/Lifecycle/HealthChecks.js";
import { startReplayRetentionCron, stopReplayRetentionCron } from "./modules/Replay/ReplayRetention.js";
import { ResilientRedisPresence } from "./modules/Services/ResilientRedisPresence.js";
import { startMatchmakingPairingLoop } from "./modules/Services/MatchmakingPairingLoop.js";
import { startMatchmakingTicketSweepCron } from "./modules/Matchmaking/TicketSweep.js";
import { getMatchmakingService } from "./modules/Factories/MatchmakingFactory.js";
import { startClanWarCron } from "./modules/ClanWar/ClanWarCron.js";

import { LobbyRoom } from "./rooms/LobbyRoom.js";
import { BattleRoom } from "./rooms/BattleRoom.js";
import { ClanRoom } from "./rooms/ClanRoom.js";
import { PresenceRoom } from "./rooms/PresenceRoom.js";

import { initializeDatabase } from "./database.js";
import { DataStore } from "./modules/Store/DataStore.js";
import { registerRoutes } from "./routes/index.js";
import { startTelemetryPipeline } from "./modules/Factories/TelemetryFactory.js";
import {
  env,
  isProduction,
  featureFlags,
  redisConfig,
  scalingConfig,
} from "./config.js";
import cors from "cors";

const PROCESS_REGION_KEY_PREFIX = "clash:process:region:v1:";
const PROCESS_ROLE_KEY_PREFIX = "clash:process:role:v1:";
const PROCESS_REGION_TTL_SECONDS = 120;
const PROCESS_REGION_HEARTBEAT_INTERVAL_MS = 30_000;
const PROCESS_REGION_CACHE_TTL_MS = 2_500;

type NodeRole = "all" | "gateway" | "battle";

interface ProcessMetadata {
  region: string | null;
  role: NodeRole;
}

let processRegionHeartbeatTimer: NodeJS.Timeout | null = null;
let processRegionCacheRefreshedAtMs = 0;
const processMetadataCache = new Map<string, ProcessMetadata>();

function normalizeRegion(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  return normalized.slice(0, 32);
}

function normalizeNodeRole(raw: unknown): NodeRole | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "all" ||
    normalized === "gateway" ||
    normalized === "battle"
  ) {
    return normalized;
  }
  return null;
}

function acceptsRoleForRoom(role: NodeRole, roomName: string): boolean {
  if (role === "all") return true;
  if (roomName === "battle") return role === "battle";
  return role === "gateway";
}

function buildRedisConnectionOptions(): any {
  if (redisConfig.url.length > 0) {
    return redisConfig.url;
  }

  return {
    host: redisConfig.host,
    port: redisConfig.port,
    username: redisConfig.username || undefined,
    password: redisConfig.password || undefined,
    db: redisConfig.db,
    tls: redisConfig.useTls ? {} : undefined,
  };
}

async function resolveProcessMetadata(
  processIds: string[],
): Promise<Map<string, ProcessMetadata>> {
  if (!redisConfig.enabled) {
    return new Map<string, ProcessMetadata>();
  }

  const now = Date.now();
  if (now - processRegionCacheRefreshedAtMs > PROCESS_REGION_CACHE_TTL_MS) {
    processMetadataCache.clear();
  }

  const missingIds: string[] = [];
  for (const processId of processIds) {
    if (!processMetadataCache.has(processId)) {
      missingIds.push(processId);
    }
  }

  if (missingIds.length > 0) {
    const resolved = await Promise.all(
      missingIds.map(async (processId) => {
        try {
          const regionKey = `${PROCESS_REGION_KEY_PREFIX}${processId}`;
          const roleKey = `${PROCESS_ROLE_KEY_PREFIX}${processId}`;
          const [regionRaw, roleRaw] = await Promise.all([
            matchMaker.presence.get(regionKey),
            matchMaker.presence.get(roleKey),
          ]);
          const region = normalizeRegion(regionRaw);
          const role = normalizeNodeRole(roleRaw) ?? "all";
          return [processId, { region, role }] as const;
        } catch {
          return [processId, { region: null, role: "all" as NodeRole }] as const;
        }
      }),
    );

    for (const [processId, metadata] of resolved) {
      processMetadataCache.set(processId, metadata);
    }
    processRegionCacheRefreshedAtMs = now;
  }

  return new Map<string, ProcessMetadata>(
    processIds
      .map((processId) => [processId, processMetadataCache.get(processId)] as const)
      .filter((entry): entry is [string, ProcessMetadata] => !!entry[1]),
  );
}

async function selectProcessIdByRegion(_roomName: string, clientOptions: any): Promise<string> {
  const allStats = await matchMaker.stats.fetchAll();
  if (!Array.isArray(allStats) || allStats.length === 0) {
    return matchMaker.processId;
  }

  const preferredRegion = normalizeRegion(
    clientOptions?.preferredRegion ?? clientOptions?.region,
  );
  const sortedDefault = [...allStats].sort(
    (a, b) => (a.roomCount - b.roomCount) || (a.ccu - b.ccu),
  );
  if (!preferredRegion) {
    const metadataMap = await resolveProcessMetadata(
      sortedDefault.map((row) => row.processId),
    );
    const roleFiltered = sortedDefault.filter((row) => {
      const role = metadataMap.get(row.processId)?.role ?? "all";
      return acceptsRoleForRoom(role, _roomName);
    });
    return roleFiltered[0]?.processId ?? sortedDefault[0]?.processId ?? matchMaker.processId;
  }

  const metadataMap = await resolveProcessMetadata(
    allStats.map((row) => row.processId),
  );

  const eligibleByRole = allStats.filter((row) => {
    const role = metadataMap.get(row.processId)?.role ?? "all";
    return acceptsRoleForRoom(role, _roomName);
  });

  const regionCandidates = eligibleByRole
    .filter((row) => metadataMap.get(row.processId)?.region === preferredRegion)
    .sort((a, b) => (a.roomCount - b.roomCount) || (a.ccu - b.ccu));

  if (regionCandidates.length > 0) {
    return regionCandidates[0].processId;
  }

  const roleFallback = [...eligibleByRole].sort(
    (a, b) => (a.roomCount - b.roomCount) || (a.ccu - b.ccu),
  );
  if (roleFallback.length > 0) {
    return roleFallback[0].processId;
  }

  return sortedDefault[0]?.processId ?? matchMaker.processId;
}

function buildServerOptions(): ServerOptions {
  const options: ServerOptions = {};
  if (scalingConfig.publicAddress.length > 0) {
    options.publicAddress = scalingConfig.publicAddress;
  }

  if (!redisConfig.enabled) {
    return options;
  }

  const redisOptions = buildRedisConnectionOptions();
  // RedisPresence plus subscription replay after reconnects: a lost
  // subscription would otherwise silently stop the matchmaking wake channel.
  options.presence = new ResilientRedisPresence(redisOptions);
  options.driver = new RedisDriver(redisOptions);
  options.selectProcessIdToCreateRoom = selectProcessIdByRegion;
  return options;
}

async function publishLocalProcessRegion(): Promise<void> {
  if (!redisConfig.enabled) return;

  const processId = matchMaker.processId;
  const region = normalizeRegion(scalingConfig.region);
  const role = normalizeNodeRole(scalingConfig.nodeRole) ?? "all";
  if (!processId || !region) return;

  try {
    await Promise.all([
      matchMaker.presence.setex(
        `${PROCESS_REGION_KEY_PREFIX}${processId}`,
        region,
        PROCESS_REGION_TTL_SECONDS,
      ),
      matchMaker.presence.setex(
        `${PROCESS_ROLE_KEY_PREFIX}${processId}`,
        role,
        PROCESS_REGION_TTL_SECONDS,
      ),
    ]);
  } catch (error) {
    console.warn("[Scaling] Failed to publish process metadata:", error);
  }
}

function startProcessRegionHeartbeat(): void {
  if (!redisConfig.enabled || processRegionHeartbeatTimer) return;

  processRegionHeartbeatTimer = setInterval(() => {
    void publishLocalProcessRegion();
  }, PROCESS_REGION_HEARTBEAT_INTERVAL_MS);
  processRegionHeartbeatTimer.unref?.();
}

export default config({
  displayLogs: false,
  options: {
    ...buildServerOptions(),
    greet: false,
  },

  initializeGameServer: (gameServer) => {
    // Keep all handlers registered on every process.
    // joinOrCreate() validates handler existence on the process that receives HTTP.
    // Role-based routing is enforced by selectProcessIdByRegion().
    gameServer.define("lobby", LobbyRoom);
    gameServer.define("presence", PresenceRoom);
    gameServer.define("battle", BattleRoom).filterBy(["matchId", "region"]);
    gameServer.define("clan", ClanRoom).filterBy(["clanId"]);

    console.log(
      `[Scaling] role=${scalingConfig.nodeRole} region=${scalingConfig.region} handlers=lobby,battle,clan`,
    );
  },

  initializeExpress: (app) => {
    app.disable("x-powered-by");

    // CORS
    app.use(cors({
      origin: isProduction ? (env.CORS_ORIGIN ?? false) : true,
      methods: ["GET", "POST"],
      allowedHeaders: ["Content-Type", "Authorization", "x-admin-key", "x-monitor-token"],
      credentials: true,
      maxAge: 86400,
    }));

    // Security headers via helmet. Replaces the previously hand-rolled
    // X-Content-Type-Options / X-Frame-Options / Referrer-Policy / CSP / HSTS
    // setup. helmet keeps the header set in sync with upstream security
    // recommendations so the template doesn't drift over time.
    //
    // - CSP locked down to "default-src 'none'; frame-ancestors 'none'" for
    //   our API surface (no inline scripts, no remote loads, no iframing).
    // - HSTS is enabled only in production: development browsers would cache
    //   it forever and break local HTTP testing.
    app.use(
      helmet({
        contentSecurityPolicy: {
          useDefaults: false,
          directives: {
            defaultSrc: ["'none'"],
            frameAncestors: ["'none'"],
          },
        },
        crossOriginEmbedderPolicy: false,
        crossOriginOpenerPolicy: { policy: "same-origin" },
        crossOriginResourcePolicy: { policy: "same-origin" },
        referrerPolicy: { policy: "strict-origin-when-cross-origin" },
        xXssProtection: false,
        strictTransportSecurity: isProduction
          ? { maxAge: 63072000, includeSubDomains: true }
          : false,
      }),
    );

    if (featureFlags.trustProxy) {
      app.set("trust proxy", 1);
    }

    app.use(express.json({ limit: env.EXPRESS_JSON_LIMIT }));

    // Health probes (/health, /health/liveness, /health/readiness). The
    // readiness probe caches the DB + Redis ping result for 5s so K8s
    // polling does not become its own source of load.
    registerHealthRoutes(app);

    // Prometheus scrape endpoint. The /metrics path is intentionally on
    // the same surface as the gameplay API so scraping uses the same TLS
    // and proxy chain - operators typically gate it at the ingress
    // layer rather than here.
    app.get("/metrics", async (_req, res) => {
      try {
        res.set("Content-Type", metricsRegistry.contentType);
        res.end(await metricsRegistry.metrics());
      } catch (err: any) {
        res.status(500).end(err?.message ?? "metrics_error");
      }
    });

    registerRoutes(app);

    if (!isProduction) {
      //app.use("/", playground());
    }

    if (featureFlags.enableMonitor) {
      const monitorToken = env.MONITOR_TOKEN.trim();

      if (monitorToken.length > 0) {
        app.use("/monitor", (req, res, next) => {
          const provided = String(
            req.header("x-monitor-token") ??
              (featureFlags.monitorAllowQueryToken ? req.query.token : "") ??
              "",
          ).trim();

          if (provided !== monitorToken) {
            return res.status(403).send("Forbidden");
          }

          return next();
        });
      }

      app.use("/monitor", monitor());
    }
  },

  beforeListen: async () => {
    await initializeDatabase();
    await DataStore.init();
    startTelemetryPipeline();
    await publishLocalProcessRegion();
    startProcessRegionHeartbeat();
    // Replay retention sweep: cleans up replays older than the value set
    // by the design team in GameplaySettings.replayRetentionDays. No-op
    // when capture is disabled or the field is 0.
    startReplayRetentionCron();
    // Central matchmaking pairing loop: the only place tickets are paired,
    // bot-matched and expired. No-op when MATCHMAKING_LOOP_ENABLED=false or
    // on a battle-role node. The service is passed as an accessor so the loop
    // module never imports the factory.
    startMatchmakingPairingLoop(() => getMatchmakingService());
    // Cleanup of dead matchmaking tickets.
    startMatchmakingTicketSweepCron();
    // Clan war settlement sweep: settles finished races nobody opened and
    // retries week-end rewards that failed.
    startClanWarCron();
  }
});
