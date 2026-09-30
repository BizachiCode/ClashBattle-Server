import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { DeckDto, DeckStateDto } from "../DTOs/DeckDTO.js";

/** Converts a single deck into a DTO */
export function toDeckDTO(deck: PlayerDeck): DeckDto {
  return {
    index: deck.index,
    name: deck.name,
    cardIds: deck.cardIds ?? [],
    isActive: !!deck.isActive,
  };
}

/** Converts an array of decks into a DeckStateDto */
export function toDeckStateDTO(decks: PlayerDeck[]): DeckStateDto {
  let selectedIndex = 0;

  const list = decks.map(d => {
    if (d.isActive) selectedIndex = d.index;
    return toDeckDTO(d);
  });

  return {
    selectedIndex,
    decks: list,
  };
}
