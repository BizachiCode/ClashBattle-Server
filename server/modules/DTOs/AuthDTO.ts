export interface AuthCurrencyResult {
  currencyId: string;
  amount: number;
}

export interface AuthUnitResult {
  unitId: string;
  level: number;
  copies: number;
}

export interface AuthDeckResult {
  index: number;
  name: string;
  cardIds: string[];
  isActive: boolean;
}

export interface AuthDeckStateResult {
  selectedIndex: number;
  decks: AuthDeckResult[];
}

export interface AuthProfileResult {
  nickname: string;
  displayName: string;
  level: number;
  exp: number;
  clanName: string | null;
  clanTag: string | null;
  trophies: number;
  bestTrophies: number;
  wins: number;
  losses: number;
  threeCrownWins: number;
  winStreak: number;
  bestWinStreak: number;
}

export interface AuthClanSnapshotResult {
  clanId: number;
  clanTag: string;
  clanName: string;
  badgeId: string;
  totalScore: number;
  myRole: number;
  myTrophies: number;
}

export interface AuthEmojiLoadoutResult {
  emojiIds: string[];
}

export interface AuthResult {
  /** Short-lived access token (Bearer). */
  token: string;
  /**
   * Long-lived refresh token. The client stores ONLY this (never the password)
   * and exchanges it at POST /auth/refresh for a new pair.
   */
  refreshToken: string;
  userId: number;
  profile: AuthProfileResult;
  clan: AuthClanSnapshotResult | null;
  currencies: AuthCurrencyResult[];
  units: AuthUnitResult[];
  deckState: AuthDeckStateResult;
  emojiLoadout: AuthEmojiLoadoutResult;
}

