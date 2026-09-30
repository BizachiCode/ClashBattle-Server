// src/modules/ClanWar/ClanWarModes.ts

/**
 * Mode id prefix of clan war battles. Settlement pays war fame instead of
 * trophies for these, so only the server may assign such a mode id.
 */
export const CLAN_WAR_MODE_PREFIX = "clan_war";

export function isClanWarModeId(modeId: string | null | undefined): boolean {
  return (modeId ?? "").trim().toLowerCase().startsWith(CLAN_WAR_MODE_PREFIX);
}
