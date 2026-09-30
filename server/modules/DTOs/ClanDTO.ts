// src/modules/DTOs/ClanDTO.ts

export interface ClanInfoDTO {
  id: number;
  name: string;
  tag: string;
  description: string;
  badgeId: string;
  clanType: number;
  requiredTrophies: number;
  region: string | null;
  totalScore: number;
  memberCount: number;
  maxMembers: number;
}

export interface ClanMemberDTO {
  userId: number;
  displayName: string;
  role: number;
  trophies: number;
  donationsThisPeriod: number;
  contributionPoints: number;
  lastActiveAt: string | null;
  joinedAt: string | null;
}

export interface ClanFullDTO {
  info: ClanInfoDTO;
  members: ClanMemberDTO[];
}

export interface ClanSearchResultDTO {
  clans: ClanInfoDTO[];
  totalCount: number;
  /** Leaderboard only: the viewer's clan rank (0 = no clan) and its row. */
  myClanRank?: number;
  myClan?: ClanInfoDTO | null;
}

export interface ClanJoinRequestDTO {
  id: number;
  userId: number;
  playerName: string;
  playerTrophies: number;
  message: string | null;
  createdAt: string;
}

export interface ClanChatMessageDTO {
  id: number;
  messageType: number;
  senderName: string;
  senderRole: number;
  senderUserId: number;
  content: string | null;
  emojiId: string | null;
  timestamp: string;
  metadata: string | null;
}

export interface ClanDonationRequestDTO {
  id: number;
  requesterId: number;
  requesterName: string;
  unitId: string;
  amountRequested: number;
  amountReceived: number;
  fulfilled: boolean;
  createdAt: string;
}

export interface ClanJoinResponseDTO {
  joined: boolean;
  requestCreated: boolean;
}

/** Result of a donation for the donor's client. */
export interface ClanDonateResultDTO {
  donated: number;
  unitId: string;
  donorCopies: number;
  donorLevel: number;
  rewardCurrencyId: string;
  rewardAmount: number;
  /** Donor's balance of rewardCurrencyId after the reward (-1 = no reward). */
  rewardBalance: number;
  /** Account EXP granted to the donor (ClanSettings.donationExpReward x cards). */
  expAwarded: number;
  /** Donor's account level / EXP after the reward (-1 when unchanged). */
  profileLevel: number;
  profileExp: number;
}
