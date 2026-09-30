/* eslint-disable no-console */
import cluster from "node:cluster";
import os from "node:os";

type NodeRole = "gateway" | "battle";

interface WorkerSpec {
  role: NodeRole;
  port: number;
  region: string;
  publicAddress: string;
  index: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.floor(parsed));
}

function parseEnvBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function buildWorkerSpecs(): WorkerSpec[] {
  const cpuCount = Math.max(1, os.cpus().length);
  const basePort = parsePositiveInt(process.env.LOCAL_CLUSTER_BASE_PORT, 2567);
  const publicHost =
    (process.env.LOCAL_CLUSTER_PUBLIC_HOST ?? "127.0.0.1").trim() || "127.0.0.1";
  const region = (process.env.SERVER_REGION ?? "local-dev").trim() || "local-dev";

  const requestedTotalWorkersRaw = process.env.LOCAL_CLUSTER_WORKERS;
  const defaultTotalWorkers = cpuCount > 2 ? cpuCount - 1 : cpuCount;
  const totalWorkers = parsePositiveInt(requestedTotalWorkersRaw, defaultTotalWorkers);

  const gatewayWorkers = parsePositiveInt(
    process.env.LOCAL_CLUSTER_GATEWAY_WORKERS,
    1,
  );

  const battleWorkersFromExplicit = process.env.LOCAL_CLUSTER_BATTLE_WORKERS;
  const battleWorkers = battleWorkersFromExplicit
    ? parsePositiveInt(battleWorkersFromExplicit, Math.max(1, totalWorkers - gatewayWorkers))
    : Math.max(1, totalWorkers - gatewayWorkers);

  const specs: WorkerSpec[] = [];
  let cursor = 0;

  for (let i = 0; i < gatewayWorkers; i += 1) {
    const port = basePort + cursor;
    specs.push({
      role: "gateway",
      port,
      region,
      publicAddress: `${publicHost}:${port}`,
      index: cursor,
    });
    cursor += 1;
  }

  for (let i = 0; i < battleWorkers; i += 1) {
    const port = basePort + cursor;
    specs.push({
      role: "battle",
      port,
      region,
      publicAddress: `${publicHost}:${port}`,
      index: cursor,
    });
    cursor += 1;
  }

  return specs;
}

function buildWorkerEnv(spec: WorkerSpec): NodeJS.ProcessEnv {
  const enableRedis = parseEnvBoolean(
    process.env.LOCAL_CLUSTER_ENABLE_REDIS,
    true,
  );
  const synchronizeSchema = parseEnvBoolean(
    process.env.LOCAL_CLUSTER_DB_SYNCHRONIZE,
    false,
  );
  const dbLogging = parseEnvBoolean(process.env.LOCAL_CLUSTER_DB_LOGGING, false);

  return {
    ...process.env,
    NODE_ENV: (process.env.NODE_ENV ?? "development").trim() || "development",
    PORT: String(spec.port),
    ENABLE_REDIS_MATCHMAKER: enableRedis ? "1" : "0",
    DB_SYNCHRONIZE: synchronizeSchema ? "1" : "0",
    DB_LOGGING: dbLogging ? "1" : "0",
    SERVER_NODE_ROLE: spec.role,
    SERVER_REGION: spec.region,
    SERVER_PUBLIC_ADDRESS: spec.publicAddress,
    LOCAL_CLUSTER_WORKER_INDEX: String(spec.index),
  };
}

async function runWorker(): Promise<void> {
  await import("../index.js");
}

function runPrimary(): void {
  const specs = buildWorkerSpecs();
  const cpuCount = Math.max(1, os.cpus().length);
  const autoRespawn = parseEnvBoolean(process.env.LOCAL_CLUSTER_AUTO_RESPAWN, true);
  const enableRedis = parseEnvBoolean(process.env.LOCAL_CLUSTER_ENABLE_REDIS, true);
  const dbSync = parseEnvBoolean(process.env.LOCAL_CLUSTER_DB_SYNCHRONIZE, false);

  console.log(
    `[LocalCluster] Starting totalWorkers=${specs.length} cpuCount=${cpuCount} redis=${enableRedis ? "on" : "off"} dbSync=${dbSync ? "on" : "off"}`,
  );
  for (const spec of specs) {
    console.log(
      `[LocalCluster] role=${spec.role} port=${spec.port} region=${spec.region} publicAddress=${spec.publicAddress}`,
    );
  }

  const workerSpecsById = new Map<number, WorkerSpec>();

  const spawnWorker = (spec: WorkerSpec): void => {
    const worker = cluster.fork(buildWorkerEnv(spec));
    workerSpecsById.set(worker.id, spec);
  };

  for (const spec of specs) {
    spawnWorker(spec);
  }

  cluster.on("online", (worker) => {
    const spec = workerSpecsById.get(worker.id);
    const tag = spec ? `${spec.role}:${spec.port}` : "unknown";
    console.log(`[LocalCluster] Worker online pid=${worker.process.pid} (${tag})`);
  });

  cluster.on("exit", (worker, code, signal) => {
    const spec = workerSpecsById.get(worker.id);
    workerSpecsById.delete(worker.id);
    const tag = spec ? `${spec.role}:${spec.port}` : "unknown";
    console.warn(
      `[LocalCluster] Worker exited pid=${worker.process.pid} code=${code ?? "null"} signal=${signal ?? "null"} (${tag})`,
    );

    if (!autoRespawn || !spec) {
      return;
    }

    spawnWorker(spec);
  });

  const shutdown = (signal: string) => {
    console.log(`[LocalCluster] Received ${signal}. Stopping workers...`);
    const workers = cluster.workers ?? {};
    for (const worker of Object.values(workers)) {
      worker?.process.kill("SIGTERM");
    }
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (cluster.isPrimary) {
  runPrimary();
} else {
  runWorker().catch((error) => {
    console.error("[LocalCluster] Worker failed to boot:", error);
    process.exit(1);
  });
}

