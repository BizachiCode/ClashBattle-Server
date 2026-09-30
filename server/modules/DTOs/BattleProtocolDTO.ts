/** Payload for the "client_ready" message. Reserved for future fields. */
export interface ClientReadyPayload {}

/**
 * Payload for the "play_card" message sent by the Unity client.
 * The server derives direction/lane from the provided grid cell.
 */
export interface PlayCardPayload {
  cardIndex: number;
  cellX: number;
  cellY: number;
  requestId?: number;
}

/** Payload for battle quick-emote message sent by clients. */
export interface BattleEmotePayload {
  emojiId: string;
}

/** Broadcast payload sent to both players when an emote is used. */
export interface BattleEmoteBroadcastPayload {
  userId: number;
  emojiId: string;
  sentAt: string;
}

/** Direct battle pass award sent to a specific player at match settlement time. */
export interface BattlePassAwardPayload {
  matchId: string;
  passPointsAwarded: number;
  seasonId: string;
  isWin: boolean;
  isThreeCrownWin: boolean;
}

/** Direct victory gold award sent to a specific player at match settlement time. */
export interface VictoryGoldAwardPayload {
  matchId: string;
  currencyId: string;
  awardedAmount: number;
  appliedAmount: number;
  dailyWinsClaimed: number;
  dailyLimit: number;
  nextResetAtUnix: number;
  newCurrencyBalance: number;
}
