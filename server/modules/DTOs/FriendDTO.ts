// Wire shapes of /friends/* and /friendly/*. Field names match the Unity
// client's FriendData.cs exactly (parsed with JsonUtility): strings are never
// null, timestamps are epoch milliseconds.

export interface FriendInfoDTO {
  userId: number;
  displayName: string;
  level: number;
  trophies: number;
  clanName: string;
  clanBadgeId: string;
  /** "online" | "in_battle" | "offline" */
  status: string;
  lastSeenMs: number;
}

export interface FriendListResultDTO {
  friends: FriendInfoDTO[];
}

export interface FriendRequestInfoDTO {
  requestId: number;
  /** The OTHER player's user id. */
  userId: number;
  displayName: string;
  level: number;
  trophies: number;
  clanName: string;
  clanBadgeId: string;
  /** "incoming" | "outgoing" */
  direction: string;
  createdAtMs: number;
}

export interface FriendRequestListResultDTO {
  requests: FriendRequestInfoDTO[];
}

export interface BlockedUserInfoDTO {
  userId: number;
  displayName: string;
  createdAtMs: number;
}

export interface BlockedListResultDTO {
  blocked: BlockedUserInfoDTO[];
}

export type FriendRelationship =
  | "none"
  | "friend"
  | "pending_outgoing"
  | "pending_incoming"
  | "blocked"
  | "self";

export interface FriendSearchEntryDTO {
  userId: number;
  displayName: string;
  playerTag: string;
  level: number;
  trophies: number;
  clanName: string;
  clanBadgeId: string;
  relationship: FriendRelationship;
}

export interface FriendSearchResultDTO {
  players: FriendSearchEntryDTO[];
}

export interface FriendRequestSendResultDTO {
  requestId: number;
  requestCreated: boolean;
  autoAccepted: boolean;
}

export interface FriendlyChallengeInfoDTO {
  challengeId: number;
  /** "incoming" | "outgoing" */
  direction: string;
  otherUserId: number;
  otherName: string;
  otherTrophies: number;
  otherClanName: string;
  /** "pending" | "accepted" | "declined" | "cancelled" | "expired" */
  status: string;
  matchId: string;
  expiresAtMs: number;
  nowMs: number;
}

export interface FriendlyChallengeListResultDTO {
  challenges: FriendlyChallengeInfoDTO[];
}

/** Flat payload of a social push (unused fields stay 0 / ""). */
export interface SocialEventPayloadDTO {
  userId: number;
  displayName: string;
  requestId: number;
  challengeId: number;
  matchId: string;
  status: string;
}
