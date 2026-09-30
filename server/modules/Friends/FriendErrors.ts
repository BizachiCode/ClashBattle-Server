/**
 * Error codes of the friend + friendly battle API. They travel as
 * `{ error: CODE }` and must match FriendErrorCodes in the Unity client
 * (the UI text key is "friends_error_" + lowercase code).
 */
export const FriendErrors = {
  PlayerNotFound: "PLAYER_NOT_FOUND",
  QueryTooShort: "QUERY_TOO_SHORT",
  CannotAddSelf: "CANNOT_ADD_SELF",
  /** Generic refusal when a block exists (never says who blocked whom). */
  CannotAddPlayer: "CANNOT_ADD_PLAYER",
  AlreadyFriends: "ALREADY_FRIENDS",
  RequestAlreadySent: "REQUEST_ALREADY_SENT",
  RequestNotFound: "REQUEST_NOT_FOUND",
  FriendLimitReached: "FRIEND_LIMIT_REACHED",
  TargetFriendLimitReached: "TARGET_FRIEND_LIMIT_REACHED",
  PendingLimitReached: "PENDING_LIMIT_REACHED",
  NotFriends: "NOT_FRIENDS",
  CannotChallengeSelf: "CANNOT_CHALLENGE_SELF",
  /** Generic refusal when a block exists. */
  CannotChallengePlayer: "CANNOT_CHALLENGE_PLAYER",
  NotFriendOrClanmate: "NOT_FRIEND_OR_CLANMATE",
  TargetOffline: "TARGET_OFFLINE",
  TargetBusy: "TARGET_BUSY",
  AlreadyInMatch: "ALREADY_IN_MATCH",
  ChallengeNotFound: "CHALLENGE_NOT_FOUND",
  ChallengeExpired: "CHALLENGE_EXPIRED",
  ChallengeNotAccepted: "CHALLENGE_NOT_ACCEPTED",
  RateLimited: "RATE_LIMITED",
  /** Same code matchmaking uses: the caller's own deck has empty slots. */
  DeckIncomplete: "DECK_INCOMPLETE",
} as const;

/** Social push kinds (SocialEventKinds on the client). */
export const SocialEventKinds = {
  FriendRequest: "friend_request",
  FriendRequestAccepted: "friend_request_accepted",
  FriendRequestRejected: "friend_request_rejected",
  FriendRequestCancelled: "friend_request_cancelled",
  /** Also sent on block, on purpose: the blocked player only sees the friendship disappear. */
  FriendRemoved: "friend_removed",
  FriendStatusChanged: "friend_status",
  FriendlyChallenge: "friendly_challenge",
  FriendlyAccepted: "friendly_accepted",
  FriendlyDeclined: "friendly_declined",
  FriendlyCancelled: "friendly_cancelled",
  FriendlyExpired: "friendly_expired",
} as const;

export type SocialEventKind = (typeof SocialEventKinds)[keyof typeof SocialEventKinds];

/** "online" | "in_battle" | "offline" (FriendStatus on the client). */
export const FriendStatus = {
  Online: "online",
  InBattle: "in_battle",
  Offline: "offline",
} as const;

export type FriendStatusValue = (typeof FriendStatus)[keyof typeof FriendStatus];
