import { MatchmakingTicket } from "../../entities/MatchmakingTicket.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import {
  MatchmakingTicketDTO,
  MatchSummaryDTO,
  MatchDetailsDTO,
  MatchPlayerSnapshotDTO,
} from "../DTOs/MatchmakingDTO.js";

function sanitizeDeck(cardIds: string[] | null | undefined): string[] | null {
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    return [];
  }

  return cardIds.filter((id) => typeof id === "string" && id.length > 0);
}

function toPlayerSnapshotFromMatch(
  match: BattleMatch,
  side: "player1" | "player2"
): MatchPlayerSnapshotDTO {
  if (side === "player1") {
    const user = match.player1;
    const profile = user?.profile;
    const progress = user?.progress;

    return {
      userId: user?.id ?? 0,
      nickname:
        profile?.displayName ??
        profile?.nickname ??
        "Player",
      clanName: profile?.clanName ?? null,
      clanTag: profile?.clanTag ?? null,
      trophies: Math.max(0, progress?.trophies ?? match.player1TrophiesStart ?? 0),
      trophiesStart: Math.max(0, match.player1TrophiesStart ?? 0),
      deckIndex: match.player1DeckIndex ?? null,
      deckCardIds: sanitizeDeck(match.player1DeckCardIds),
      isBot: false,
    };
  }

  if (match.player2) {
    const user = match.player2;
    const profile = user.profile;
    const progress = user.progress;

    return {
      userId: user.id,
      nickname:
        profile?.displayName ??
        profile?.nickname ??
        "Opponent",
      clanName: profile?.clanName ?? null,
      clanTag: profile?.clanTag ?? null,
      trophies: Math.max(0, progress?.trophies ?? match.player2TrophiesStart ?? 0),
      trophiesStart: Math.max(0, match.player2TrophiesStart ?? 0),
      deckIndex: match.player2DeckIndex ?? null,
      deckCardIds: sanitizeDeck(match.player2DeckCardIds),
      isBot: false,
    };
  }

  return {
    userId: 0,
    nickname: match.botNickname || "Bot",
    clanName: "Bot Clan",
    clanTag: "BOT",
    trophies: Math.max(0, match.player2TrophiesStart ?? 0),
    trophiesStart: Math.max(0, match.player2TrophiesStart ?? 0),
    deckIndex: null,
    deckCardIds: sanitizeDeck(match.player2DeckCardIds),
    isBot: true,
  };
}

export function toTicketDTO(ticket: MatchmakingTicket): MatchmakingTicketDTO {
  return {
    ticketId: ticket.id,
    status: ticket.status,
    arenaId: ticket.arenaId,
    modeId: ticket.modeId,
    trophies: ticket.trophies,
    playerLevel: ticket.playerLevel,
    clanTag: ticket.clanTag ?? null,
    createdAt: ticket.createdAt.toISOString(),
  };
}

export function toMatchDTO(match: BattleMatch, requesterUserId: number): MatchSummaryDTO {
  const player1 = toPlayerSnapshotFromMatch(match, "player1");
  const player2 = toPlayerSnapshotFromMatch(match, "player2");
  const requesterIsPlayer1 = player1.userId === requesterUserId;

  return {
    matchId: match.matchId,
    arenaId: match.arenaId,
    modeId: match.modeId,
    isBotMatch: !!match.isBotMatch,
    localPlayer: requesterIsPlayer1 ? player1 : player2,
    enemyPlayer: requesterIsPlayer1 ? player2 : player1,
    colyseusRoomId: match.colyseusRoomId ?? null,
  };
}

export function toMatchDetailsDTO(
  match: BattleMatch,
  requesterUserId: number
): MatchDetailsDTO {
  const player1 = toPlayerSnapshotFromMatch(match, "player1");
  const player2 = toPlayerSnapshotFromMatch(match, "player2");
  const requesterIsPlayer1 = player1.userId === requesterUserId;

  return {
    matchId: match.matchId,
    arenaId: match.arenaId,
    modeId: match.modeId,
    status: match.status,
    isBotMatch: !!match.isBotMatch,

    player1Id: match.player1.id,
    player2Id: match.player2 ? match.player2.id : null,

    player1TrophiesStart: match.player1TrophiesStart,
    player2TrophiesStart: match.player2TrophiesStart,

    player1DeckIndex: match.player1DeckIndex,
    player2DeckIndex: match.player2DeckIndex,

    player1DeckCardIds: match.player1DeckCardIds,
    player2DeckCardIds: match.player2DeckCardIds,

    player1,
    player2,
    localPlayer: requesterIsPlayer1 ? player1 : player2,
    enemyPlayer: requesterIsPlayer1 ? player2 : player1,

    botNickname: match.botNickname,
    botPersonality: match.botPersonality,
    botDeck: match.botDeck,

    colyseusRoomId: match.colyseusRoomId ?? null,

    createdAt: match.createdAt.toISOString(),
    startedAt: match.startedAt ? match.startedAt.toISOString() : null,
    endedAt: match.endedAt ? match.endedAt.toISOString() : null,
  };
}
