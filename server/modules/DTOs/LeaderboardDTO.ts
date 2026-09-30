// src/modules/DTOs/LeaderboardDTO.ts

export interface PlayerLeaderboardEntryDTO {
  rank: number;
  userId: number;
  nickname: string;
  level: number;
  trophies: number;
  bestTrophies: number;
  wins: number;
  clanName: string | null;
  clanTag: string | null;
  clanBadgeId: string | null;
}

export interface PlayerLeaderboardResultDTO {
  players: PlayerLeaderboardEntryDTO[];
  totalCount: number;
  /** The requesting player's own row (rank 0 = not ranked yet), null when unknown. */
  me: PlayerLeaderboardEntryDTO | null;
}
