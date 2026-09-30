/** Single visual level inside an arena, mapped by trophy range. */
export interface ArenaLevelConfig {
  levelIndex: number;
  minTrophies: number;
  maxTrophies: number;
}

/** Single arena definition as exported to arenas.json. */
export interface ArenaConfig {
  arenaId: string;
  displayName: string;
  trophiesRequired: number;
  mapName: string;
  loadAdditively: boolean;
  levels: ArenaLevelConfig[];
}

export interface ArenasConfig {
  arenas: ArenaConfig[];
}