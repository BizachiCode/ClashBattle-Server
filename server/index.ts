import "reflect-metadata";
import { listen } from "@colyseus/tools";
import app from "./app.config.js";
import { env, isProduction, scalingConfig } from "./config.js";
import { logger } from "./modules/Logger/index.js";
import {
  installSignalHandlers,
  registerPreDrainStep,
  registerShutdownStep,
} from "./modules/Lifecycle/GracefulShutdown.js";
import { stopTelemetryPipeline } from "./modules/Factories/TelemetryFactory.js";
import { stopReplayRetentionCron } from "./modules/Replay/ReplayRetention.js";
import { stopMatchmakingPairingLoop } from "./modules/Services/MatchmakingPairingLoop.js";
import { stopMatchmakingTicketSweepCron } from "./modules/Matchmaking/TicketSweep.js";
import { stopClanWarCron } from "./modules/ClanWar/ClanWarCron.js";

// Wire teardown steps that must run AFTER the room drain phase. The
// graceful-shutdown module handles DB + Redis disposal itself.
registerShutdownStep({
  name: "telemetry-flush",
  run: async () => {
    await stopTelemetryPipeline();
  },
});

registerShutdownStep({
  name: "replay-retention-cron",
  run: async () => {
    stopReplayRetentionCron();
  },
});

registerShutdownStep({
  name: "clan-war-cron",
  run: async () => {
    stopClanWarCron();
  },
});

// The pairing loop creates battle rooms, so it must stop BEFORE the drain
// phase or it keeps producing rooms for the whole drain window.
registerPreDrainStep({
  name: "matchmaking-pairing-loop",
  run: async () => {
    stopMatchmakingPairingLoop();
  },
});

registerPreDrainStep({
  name: "matchmaking-ticket-sweep-cron",
  run: async () => {
    stopMatchmakingTicketSweepCron();
  },
});

// Signal handlers must be installed before listen() so a SIGTERM received
// during boot is still handled cleanly.
installSignalHandlers();

const server = listen(app);

function printStartupBanner() {
  const mode = isProduction ? "PRODUCTION" : "DEVELOPMENT";
  const role = (scalingConfig.nodeRole || "all").toUpperCase();
  const region = (scalingConfig.region || "local").toUpperCase();

  // The ASCII logo stays on plain console so it survives JSON log shipping
  // (operators see it in their PM2/journalctl tail). Operational events go
  // through pino so they show up in structured form.
  const logo = [
    "",
    "   ________    ___   _____ __  __   ____  ___   ______________    ______",
    "  / ____/ /   /   | / ___// / / /  / __ )/   | /_  __/_  __/ /   / ____/",
    " / /   / /   / /| | \\__ \\/ /_/ /  / __  / /| |  / /   / / / /   / __/   ",
    "/ /___/ /___/ ___ |___/ / __  /  / /_/ / ___ | / /   / / / /___/ /___   ",
    "\\____/_____/_/  |_/____/_/ /_/  /_____/_/  |_|/_/   /_/ /_____/_____/   ",
    "",
    "                           REALTIME SERVER READY",
    "",
    `   Mode   : ${mode}`,
    `   Port   : ${env.PORT}`,
    `   Role   : ${role}`,
    `   Region : ${region}`,
    `   PID    : ${process.pid}`,
    "",
  ];

  for (const line of logo) {
    process.stdout.write(`${line}\n`);
  }
}

server
  .then(() => {
    printStartupBanner();
    logger.info(
      {
        port: env.PORT,
        role: scalingConfig.nodeRole,
        region: scalingConfig.region,
        mode: isProduction ? "production" : "development",
      },
      "server listening",
    );
  })
  .catch((error) => {
    logger.error({ err: error?.message ?? String(error) }, "server startup failed");
    process.exit(1);
  });
