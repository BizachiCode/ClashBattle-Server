/** Single card entry inside a bot deck. */
export interface BotDeckCardConfig {
  unitId: string;
  level: number;
}

/** Single bot profile exported from bots.json. */
export interface BotProfileConfig {
  nickname: string;
  personality: string;
  deck: BotDeckCardConfig[];
}

/** Bot configurations bound to a specific arena and trophy range. */
export interface BotArenaConfig {
  arenaId: string;
  minTrophies: number;
  maxTrophies: number;
  bots: BotProfileConfig[];
}

export interface BotsConfig {
  arenas: BotArenaConfig[];
}