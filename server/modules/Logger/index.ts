// src/modules/Logger/index.ts

import pino, { LoggerOptions } from "pino";
import { isProduction } from "../../config.js";

/**
 * @summary Process-wide structured logger.
 *
 * Why pino:
 *  - Asynchronous, JSON-by-default - does not block the event loop while
 *    a single battle tick runs.
 *  - Allows child loggers with stable bindings (matchId, roomId, userId),
 *    which lets ops/Datadog filter on the entire match lifecycle.
 *  - 5-10x faster than winston under load (we may emit thousands of log
 *    lines per second when hundreds of rooms are active).
 *
 * Conventions used inside the project:
 *  - Top-level fields go straight into the JSON ({ matchId, roomId, ... }).
 *  - The `msg` is a short human-readable label, NOT formatted with values.
 *  - The error itself is passed as `{ err }` so pino's serializer captures
 *    stack + cause without us stringifying it.
 *
 * Do NOT log inside per-unit / per-tick hot paths. Logger is for discrete
 * events (room start, match end, errors, mode changes). For per-tick
 * diagnostics, use the existing `featureFlags.verbose*` gates which compile
 * to nothing in production.
 */
const baseOptions: LoggerOptions = {
  level: process.env.LOG_LEVEL ?? (isProduction ? "info" : "debug"),
  base: {
    pid: process.pid,
    service: "clash-battle-server",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    // Never log auth material, even by accident. These paths are scrubbed
    // anywhere they appear in the tree.
    paths: [
      "password",
      "passwordHash",
      "token",
      "adminKey",
      "authorization",
      "headers.authorization",
      "headers['x-admin-key']",
      "headers['x-auth-token']",
      "req.headers.authorization",
      "req.headers['x-admin-key']",
      "req.headers['x-auth-token']",
    ],
    censor: "[REDACTED]",
  },
};

/**
 * @summary Root logger used by boot code. Components should prefer
 * {@link makeLogger} so each module gets a `module:` field for filtering.
 */
export const logger = pino(
  isProduction
    ? baseOptions
    : {
        ...baseOptions,
        transport: {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:HH:MM:ss.l",
            ignore: "pid,hostname,service",
          },
        },
      },
);

/**
 * @summary Returns a child logger tagged with a module name.
 * Use this at the top of any file that emits multiple log lines so they
 * can be filtered by module in Datadog/Grafana.
 *
 * @example
 *   const log = makeLogger("BattleRoom");
 *   log.info({ matchId, roomId }, "match started");
 */
export function makeLogger(module: string) {
  return logger.child({ module });
}
