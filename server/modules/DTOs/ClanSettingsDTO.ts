// src/modules/DTOs/ClanSettingsDTO.ts

export interface ArenaDonationConfigDTO {
  arenaId: string;
  requestableCardCount: number;
}

export interface ClanBadgeEntryDTO {
  badgeId: string;
  displayName: string;
  iconIndex: number;
}

export interface ClanSettingsConfig {
  maxMembers: number;
  minNameLength: number;
  maxNameLength: number;
  minTagLength: number;
  maxTagLength: number;
  maxDescriptionLength: number;
  /** Max characters of one clan chat message (after stripping HTML tags). */
  maxChatMessageLength: number;
  minTrophiesToCreate: number;
  rejoinCooldownSeconds: number;
  maxPendingRequestsPerPlayer: number;
  donationRequestCooldownSeconds: number;
  maxDonationsPerPeriod: number;
  donationPeriodSeconds: number;
  donationGoldReward: number;
  donationExpReward: number;
  donationContributionReward: number;
  donationRewardCurrencyId: string;
  arenaDonationConfigs: ArenaDonationConfigDTO[];
  availableBadges: ClanBadgeEntryDTO[];
  availableRegions: string[];
}
