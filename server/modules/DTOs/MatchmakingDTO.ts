import { BattleMatchStatus, BattleMatch } from "../../entities/BattleMatch.js";
import { MatchmakingTicket } from "../../entities/MatchmakingTicket.js";

export interface MatchPlayerSnapshotDTO {
  userId: number;
  nickname: string;
  clanName: string | null;
  clanTag: string | null;
  trophies: number;
  trophiesStart: number;
  deckIndex: number | null;
  deckCardIds: string[] | null;
  isBot: boolean;
}

export interface MatchDetailsDTO {
  matchId: string;
  arenaId: string;
  modeId: string;
  status: BattleMatchStatus;
  isBotMatch: boolean;

  player1Id: number;
  player2Id: number | null;

  player1TrophiesStart: number;
  player2TrophiesStart: number;

  player1DeckIndex: number | null;
  player2DeckIndex: number | null;

  player1DeckCardIds: string[] | null;
  player2DeckCardIds: string[] | null;

  player1: MatchPlayerSnapshotDTO;
  player2: MatchPlayerSnapshotDTO;
  localPlayer: MatchPlayerSnapshotDTO;
  enemyPlayer: MatchPlayerSnapshotDTO;

  botNickname: string | null;
  botPersonality: string | null;
  botDeck: { unitId: string; level: number }[] | null;

  /** See {@link MatchSummaryDTO.colyseusRoomId}. */
  colyseusRoomId: string | null;

  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface MatchmakingTicketDTO {
  ticketId: number;
  status: string;
  arenaId: string;
  modeId: string;
  trophies: number;
  playerLevel: number;
  clanTag: string | null;
  createdAt: string;
}

export interface MatchSummaryDTO {
  matchId: string;
  arenaId: string;
  modeId: string;
  isBotMatch: boolean;
  localPlayer: MatchPlayerSnapshotDTO;
  enemyPlayer: MatchPlayerSnapshotDTO;
  /**
   * Colyseus room bound to this match, when known. A hint for a faster join
   * (JoinById); the client falls back to the matchId join when it fails.
   */
  colyseusRoomId: string | null;
}

export interface EnqueueResult {
  ticket: MatchmakingTicket;
  match?: BattleMatch;
}

export interface MatchmakingStatusResult {
  ticket: MatchmakingTicket | null;
  match: BattleMatch | null;
}
