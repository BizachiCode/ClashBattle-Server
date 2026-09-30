/**
 * Friendly battles use their own mode id. Settlement skips every progression
 * system for it (trophies, chests, pass points, victory gold, clan score...),
 * and matchmaking never accepts it from a client (reserved prefix).
 *
 * The id does not need an entry in gameplay_settings.json: the battle room and
 * the Unity client both fall back to the default mode's rules when it is
 * missing. Add a "friendly_1v1" GameModeSettings asset only to give friendly
 * battles rules of their own (duration, overtime...).
 */
export const FRIENDLY_MODE_PREFIX = "friendly";
export const FRIENDLY_MODE_ID = "friendly_1v1";

export function isFriendlyModeId(modeId: string | null | undefined): boolean {
  return typeof modeId === "string" && modeId.trim().toLowerCase().startsWith(FRIENDLY_MODE_PREFIX);
}
