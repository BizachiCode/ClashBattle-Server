import { matchMaker } from "colyseus";

/**
 * Live clan events: services publish on a per-clan presence channel and the clan's
 * ClanRoom (wherever it runs in the cluster) re-broadcasts them to its clients.
 * Used for the system lines created by REST actions (join, leave, kick, role
 * changes, donations), which used to reach other members only on a history reload.
 */
export function clanEventChannel(clanId: number): string {
  return `clan-events:${clanId}`;
}

/** Fire-and-forget: a missing presence (tests, no room open) must never fail the action. */
export function publishClanEvent(clanId: number, message: unknown): void {
  if (!clanId || clanId <= 0) return;
  try {
    const presence = (matchMaker as any)?.presence;
    if (!presence?.publish) return;
    Promise.resolve(presence.publish(clanEventChannel(clanId), JSON.stringify(message))).catch(() => undefined);
  } catch {
    // no presence available
  }
}
