export interface CreateBattleRoomOptions {
  matchId: string;
  arenaId: string;
  modeId: string;
  isBotMatch: boolean;
  region: string;
  preferredRegion: string;
  [key: string]: unknown;
}

export interface CreatedBattleRoom {
  roomId: string;
}

export interface BattleRoomGateway {
  hasBattleRoom(roomId: string): Promise<boolean>;
  createBattleRoom(options: CreateBattleRoomOptions): Promise<CreatedBattleRoom>;
}
