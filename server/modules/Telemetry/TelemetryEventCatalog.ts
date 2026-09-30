export const TelemetryEventCategory = {
  Lifecycle: "lifecycle",
  Auth: "auth",
  Matchmaking: "matchmaking",
  Battle: "battle",
  Economy: "economy",
  Clan: "clan",
  Crash: "crash",
} as const;

export const TelemetryEventName = {
  AppLaunch: "app_launch",
  AuthRegisterSuccess: "auth_register_success",
  AuthLoginSuccess: "auth_login_success",
  AuthGuestLoginSuccess: "auth_guest_login_success",
  AuthBootstrapSuccess: "auth_bootstrap_success",
  MatchmakingEnqueue: "matchmaking_enqueue",
  MatchmakingMatched: "matchmaking_matched",
  MatchmakingCancel: "matchmaking_cancel",
  MatchmakingResumeDetected: "matchmaking_resume_detected",
  BattleRoomJoinSuccess: "battle_room_joined",
  BattleRoomJoinFailed: "battle_room_join_failed",
  BattleDisconnected: "battle_disconnected",
  BattleReconnected: "battle_reconnected",
  BattlePlayCardRejected: "battle_play_card_rejected",
  BattleFinished: "battle_finished",
  ShopPurchaseSuccess: "shop_purchase_success",
  ShopPurchaseFailed: "shop_purchase_failed",
  IAPPurchaseSuccess: "iap_purchase_success",
  IAPPurchaseFailed: "iap_purchase_failed",
  LootboxOpen: "lootbox_open",
  ClanCreate: "clan_create",
  ClanJoin: "clan_join",
  ClanLeave: "clan_leave",
  ClientCrash: "client_crash",
} as const;

export const DefaultTelemetryFunnelSteps = [
  TelemetryEventName.AppLaunch,
  TelemetryEventName.AuthLoginSuccess,
  TelemetryEventName.MatchmakingEnqueue,
  TelemetryEventName.BattleRoomJoinSuccess,
  TelemetryEventName.BattleFinished,
] as const;

export type TelemetryEventNameValue =
  (typeof TelemetryEventName)[keyof typeof TelemetryEventName];

export type TelemetryEventCategoryValue =
  (typeof TelemetryEventCategory)[keyof typeof TelemetryEventCategory];
