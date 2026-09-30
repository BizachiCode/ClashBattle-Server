/* eslint-disable no-console */

type JsonObject = Record<string, unknown>;

function readArg(name: string): string | null {
  const prefix = `--${name}=`;
  for (let i = 0; i < process.argv.length; i += 1) {
    const part = process.argv[i];
    if (part.startsWith(prefix)) {
      return part.slice(prefix.length);
    }

    if (part === `--${name}`) {
      return process.argv[i + 1] ?? null;
    }
  }
  return null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function parseIntArg(name: string, fallback: number): number {
  const raw = readArg(name);
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback;
}

async function requestJson(
  baseUrl: string,
  path: string,
  method: "GET" | "POST",
  adminKey: string,
  body?: JsonObject,
): Promise<any> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-admin-key": adminKey,
    },
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
  });

  const raw = await response.text();
  const parsed = raw.length > 0 ? JSON.parse(raw) : {};
  if (!response.ok) {
    throw new Error(parsed?.error ?? raw ?? `HTTP_${response.status}`);
  }
  return parsed;
}

function printStatus(status: any): void {
  const runId = status?.runId ?? "-";
  const running = status?.running ? "yes" : "no";
  const config = status?.config ?? {};
  const total = status?.totals ?? {};
  const runtime = status?.runtime ?? {};
  const rooms = status?.rooms ?? {};

  console.clear();
  console.log("Bot-vs-Bot Stress Test");
  console.log("======================");
  console.log(`runId: ${runId}`);
  console.log(`running: ${running}`);
  console.log(
    `config: requested=${config.requestedMatches ?? 0} mode=${config.modeId ?? "-"} arena=${config.arenaId ?? "-"} region=${config.preferredRegion ?? "-"}`,
  );
  console.log(
    `matches: tracked=${total.trackedMatches ?? 0} active=${total.activeMatches ?? 0} finished=${total.finishedMatches ?? 0} cancelled=${total.cancelledMatches ?? 0} failed=${total.failedMatches ?? 0}`,
  );
  console.log(
    `completion: ${(((total.completionRate ?? 0) as number) * 100).toFixed(1)}%  avgDurationSec: ${Number(total.avgDurationSec ?? 0).toFixed(2)}`,
  );
  console.log(
    `runtime: cpu(host)=${Number(runtime.cpuPercent ?? 0).toFixed(2)}% cpu(core)=${Number(runtime.cpuCorePercent ?? 0).toFixed(1)}% rss=${Number(runtime.rssMb ?? 0).toFixed(1)}MB heap=${Number(runtime.heapUsedMb ?? 0).toFixed(1)}MB lag=${Number(runtime.eventLoopLagMs ?? 0).toFixed(1)}ms`,
  );
  console.log(
    `rooms: battle=${rooms.battleRoomsActive ?? 0} stress=${rooms.stressRoomsActive ?? 0} avgClients=${Number(rooms.avgClientsPerBattleRoom ?? 0).toFixed(2)} maxClients=${rooms.maxClientsInBattleRoom ?? 0}`,
  );

  const sample = Array.isArray(status?.recentMatches)
    ? status.recentMatches.slice(0, 8)
    : [];
  if (sample.length > 0) {
    console.log("\nRecent matches:");
    for (const row of sample) {
      console.log(
        ` - ${row.matchId} | ${row.status} | duration=${row.durationSec ?? "-"}s`,
      );
    }
  }
}

async function main(): Promise<void> {
  const baseUrl = (readArg("base-url") ?? "http://localhost:2567").replace(
    /\/+$/,
    "",
  );
  const adminKey = readArg("admin-key") ?? process.env.ADMIN_API_KEY ?? "";
  const matches = parseIntArg("matches", 10);
  const modeId = readArg("mode-id");
  const arenaId = readArg("arena-id");
  const preferredRegion = readArg("preferred-region");
  const pollMs = parseIntArg("poll-ms", 2000);
  const stopOnly = hasFlag("stop");
  const once = hasFlag("once");

  if (!adminKey) {
    throw new Error("Missing admin key. Use --admin-key=... or ADMIN_API_KEY env.");
  }

  if (stopOnly) {
    const stopped = await requestJson(
      baseUrl,
      "/admin/stress/bot-battles/stop",
      "POST",
      adminKey,
      {},
    );
    console.log(JSON.stringify(stopped, null, 2));
    return;
  }

  const startPayload: JsonObject = { matches };
  if (modeId && modeId.trim().length > 0) startPayload.modeId = modeId.trim();
  if (arenaId && arenaId.trim().length > 0) startPayload.arenaId = arenaId.trim();
  if (preferredRegion && preferredRegion.trim().length > 0) {
    startPayload.preferredRegion = preferredRegion.trim().toLowerCase();
  }

  const started = await requestJson(
    baseUrl,
    "/admin/stress/bot-battles/start",
    "POST",
    adminKey,
    startPayload,
  );

  console.log(`Started stress run: ${started?.runId ?? "unknown"}`);

  if (once) {
    console.log(JSON.stringify(started, null, 2));
    return;
  }

  for (;;) {
    const status = await requestJson(
      baseUrl,
      "/admin/stress/bot-battles/status",
      "GET",
      adminKey,
    );
    printStatus(status);

    const isRunning = !!status?.running;
    const activeMatches = Number(status?.totals?.activeMatches ?? 0);
    if (!isRunning && activeMatches <= 0) {
      console.log("\nRun completed.");
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

main().catch((error) => {
  console.error("[botStressRunner] Fatal error:", error?.message ?? error);
  process.exitCode = 1;
});
