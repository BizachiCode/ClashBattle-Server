import Redis, { type RedisOptions } from "ioredis";
import { RedisPresence } from "@colyseus/redis-presence";

/**
 * @summary RedisPresence that survives a lost subscriber connection.
 *
 * @colyseus/redis-presence fixed this only in 0.17.8; this server is on 0.16.
 * The matchmaking wake channel and Colyseus' own cross-process calls ride on
 * presence pub/sub, so a subscriber that reconnects without replaying its
 * SUBSCRIBEs leaves matchmaking silently dead. This class:
 *
 * 1. Rebuilds the subscriber with `enableReadyCheck: false` (ioredis only
 *    replays SUBSCRIBEs after "ready", which a slow INFO can block).
 * 2. Re-issues SUBSCRIBE for every tracked topic on each "ready".
 * 3. Adds "error" listeners on both connections, since an ioredis client
 *    without one crashes the process on the first connection error.
 *
 * Cluster mode is not supported (this server passes a URL or a single-node
 * options object, see buildRedisConnectionOptions in app.config.ts).
 */
export class ResilientRedisPresence extends RedisPresence {
  constructor(options?: string | RedisOptions) {
    super(options);

    // The parent attaches its "message" handler lazily on the first
    // subscribe(), so the original connection holds nothing worth keeping.
    void (this.sub as Redis).quit().catch(() => {});
    this.sub =
      typeof options === "string"
        ? new Redis(options, { enableReadyCheck: false })
        : new Redis({ ...(options ?? {}), enableReadyCheck: false });
    this.sub.setMaxListeners(0);

    this.sub.on("error", (err: Error) => {
      console.warn(
        "[RedisPresence] Subscriber connection error (will auto-reconnect):",
        err?.message ?? err,
      );
    });
    this.pub.on("error", (err: Error) => {
      console.warn(
        "[RedisPresence] Publisher connection error (will auto-reconnect):",
        err?.message ?? err,
      );
    });

    this.sub.on("ready", () => {
      const topics = this.subscriptions
        .eventNames()
        .filter((name): name is string => typeof name === "string");
      if (topics.length === 0) return;

      (this.sub as Redis)
        .subscribe(...topics)
        .then(() => {
          console.log(
            `[RedisPresence] Subscriber ready, replayed ${topics.length} subscription(s).`,
          );
        })
        .catch((err) => {
          console.warn(
            "[RedisPresence] Failed to replay subscriptions after reconnect:",
            err?.message ?? err,
          );
        });
    });
  }
}
