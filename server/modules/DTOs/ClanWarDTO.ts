// src/modules/DTOs/ClanWarDTO.ts

import type { ProgressionRewardConfig } from "../Services/ProgressionRewardService.js";

// ════════════════════════════════════════════
//  Settings (Data/clan_war_settings.json)
// ════════════════════════════════════════════

export interface ClanWarLeagueConfig {
  leagueId: string;
  displayName: string;
  /** Minimum clan war trophies to be placed in this league. */
  minWarTrophies: number;
  /** Multiplies currency amounts of placement rewards. */
  rewardMultiplier: number;
}

export interface ClanWarPlacementRewardConfig {
  /** 1-based final rank this reward applies to. */
  rank: number;
  rewards: ProgressionRewardConfig[];
}

export interface ClanWarSettingsConfig {
  /** Mode id of war battles. Must start with "clan_war" (settlement keys off the prefix). */
  warModeId: string;
  /** How many clans share one river race. */
  clansPerRace: number;
  /** Training days at the start of every war week. */
  trainingDays: number;
  /** War (battle) days after training. trainingDays + warDays <= 7. */
  warDays: number;
  /** War decks each player can use per day (counted per player across the week's races). */
  warDecksPerDay: number;
  /** Total clan fame needed to cross the finish line (non-colosseum weeks). */
  finishLineFame: number;
  /** Every Nth week is a colosseum week (no early finish, ranked by fame). 0 disables. */
  colosseumEveryNthWeek: number;
  /** War trophy change by final rank (index 0 = rank 1). */
  warTrophyDeltasByRank: number[];
  /** Multiplier applied to trophy deltas on colosseum weeks. */
  colosseumTrophyMultiplier: number;
  /** Fame for winning a war battle. */
  warBattleWinFame: number;
  /** Fame for losing (or drawing) a war battle. */
  warBattleLossFame: number;
  /** Multiplier applied to fame earned during training days (0 = boat does not move). */
  trainingFameMultiplier: number;
  /** When true a clan may still join a race after war days started. */
  allowJoinDuringWarDays: boolean;
  /** Only participants with fame > 0 receive placement rewards. */
  requireParticipationForRewards: boolean;
  /** Currency paid at week end to every member who fought at least once ("" = off). */
  warParticipationCurrencyId: string;
  /** Amount of warParticipationCurrencyId (0 = off). */
  warParticipationAmount: number;
  /** Per-rank rewards granted to each eligible participant at week end. */
  placementRewards: ClanWarPlacementRewardConfig[];
  /** War leagues ordered by minWarTrophies ascending. */
  leagues: ClanWarLeagueConfig[];
}

// ════════════════════════════════════════════
//  State DTOs (sent to the Unity client, flat / JsonUtility-friendly)
// ════════════════════════════════════════════

export interface ClanWarClanStandingDTO {
  clanId: number;
  name: string;
  tag: string;
  badgeId: string;
  fame: number;
  warTrophies: number;
  /** 1..N when the boat crossed the finish line, 0 otherwise. */
  finishRank: number;
  /** Current standing in the race (1..N). */
  position: number;
  isMyClan: boolean;
}

export interface ClanWarParticipantDTO {
  userId: number;
  displayName: string;
  fame: number;
  decksUsedToday: number;
  decksUsedTotal: number;
  battlesPlayed: number;
  battlesWon: number;
}

export interface ClanWarStateDTO {
  /** False when the clan has no race this week (e.g. joined too late). */
  hasRace: boolean;
  /** Set when the clan could not join a race ("RACE_JOIN_CLOSED"). */
  reason: string;
  raceId: string;
  seasonId: string;
  weekIndex: number;
  isColosseum: boolean;
  /** 0 = training, 1 = war, 2 = finished. */
  state: number;
  /** 0-based day within the war week. */
  dayIndex: number;
  trainingEndsAtMs: number;
  warEndsAtMs: number;
  /** Start of the next war week. */
  nextWeekStartMs: number;
  nowMs: number;
  finishLineFame: number;
  warDecksPerDay: number;
  decksRemainingToday: number;
  myClanId: number;
  myLeagueId: string;
  clans: ClanWarClanStandingDTO[];
  participants: ClanWarParticipantDTO[];
}

export interface ClanWarLogEntryDTO {
  raceId: string;
  seasonId: string;
  weekIndex: number;
  isColosseum: boolean;
  finalRank: number;
  fame: number;
  warTrophyDelta: number;
  endedAtMs: number;
}

export interface ClanWarLogDTO {
  entries: ClanWarLogEntryDTO[];
}

export interface ClanWarLeaderboardEntryDTO {
  clanId: number;
  name: string;
  tag: string;
  badgeId: string;
  warTrophies: number;
  leagueId: string;
}

export interface ClanWarLeaderboardDTO {
  clans: ClanWarLeaderboardEntryDTO[];
}

/** Per-player war result attached to the battle settlement summary. */
export interface ClanWarBattleSettlementDTO {
  userId: number;
  fameEarned: number;
  clanFame: number;
  decksRemainingToday: number;
  finishedRace: boolean;
}
