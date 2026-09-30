/**
 * @summary Single entry of the per-player match history shown in the
 * profile panel. Compact on purpose - heavy replay blobs are fetched
 * lazily by `GET /player/replays/:matchId` only when the user taps
 * "Watch Replay".
 */
export interface MatchHistoryEntryDto {
  matchId: string;
  arenaId: string;
  modeId: string;
  /** True when player1 of the match is the requesting user. */
  isLocalPlayer1: boolean;
  /** Display name of the opponent (human nickname or bot name). */
  opponentName: string;
  opponentClanName: string | null;
  opponentTrophies: number;
  isBotMatch: boolean;
  /** True if the requesting user is the winnerUserId. */
  isWin: boolean;
  /** True when winnerUserId is null (and match status is finished). */
  isDraw: boolean;
  /** Signed delta of trophies for the requesting user. */
  trophiesDelta: number;
  /** Trophies of the requesting user AFTER the match. */
  trophiesAfter: number;
  /** Match duration in seconds; null when startedAt/endedAt missing. */
  durationSeconds: number | null;
  /** ISO timestamp string for sorting/display. */
  endedAt: string | null;
  /** True when a replay blob exists for this matchId. */
  hasReplay: boolean;
}

export interface MatchHistoryListResultDto {
  total: number;
  limit: number;
  offset: number;
  matches: MatchHistoryEntryDto[];
}
