import { User } from "../../entities/User.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";

import {
  AuthResult,
  AuthProfileResult,
  AuthCurrencyResult,
  AuthUnitResult,
  AuthDeckResult,
  AuthDeckStateResult
} from "../DTOs/AuthDTO.js";

/**
 * Converts a PlayerProfile + PlayerProgress into a DTO.
 */
export function toAuthProfileDTO(
  profile: PlayerProfile,
  progress: any
): AuthProfileResult {
  return {
    nickname: profile.nickname,
    displayName: profile.displayName,
    level: profile.level,
    exp: profile.exp,
    clanName: profile.clanName ?? null,
    clanTag: profile.clanTag ?? null,
    trophies: progress?.trophies ?? 0,
    bestTrophies: progress?.bestTrophies ?? 0,
    wins: progress?.wins ?? 0,
    losses: progress?.losses ?? 0,
    threeCrownWins: progress?.threeCrownWins ?? 0,
    winStreak: progress?.winStreak ?? 0,
    bestWinStreak: progress?.bestWinStreak ?? 0,
  };
}

/**
 * Converts user's currency entities into a DTO array.
 */
export function toAuthCurrencyDTO(
  currencies: PlayerCurrency[]
): AuthCurrencyResult[] {
  return currencies.map(c => ({
    currencyId: c.currencyId,
    amount: Number(c.amount ?? 0),
  }));
}

/**
 * Converts user's unit entities into a DTO array.
 */
export function toAuthUnitDTO(
  units: PlayerUnit[]
): AuthUnitResult[] {
  return units.map(u => ({
    unitId: u.unitId,
    level: u.level,
    copies: u.copies,
  }));
}

/**
 * Converts deck entities -> DeckState DTO.
 */
export function toAuthDeckStateDTO(
  decks: PlayerDeck[]
): AuthDeckStateResult {
  let selectedIndex = 0;

  const dtoDecks: AuthDeckResult[] = decks.map(d => {
    if (d.isActive) selectedIndex = d.index;
    return {
      index: d.index,
      name: d.name,
      cardIds: d.cardIds ?? [],
      isActive: !!d.isActive,
    };
  });

  return {
    selectedIndex,
    decks: dtoDecks,
  };
}
