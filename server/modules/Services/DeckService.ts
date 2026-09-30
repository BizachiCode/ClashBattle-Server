import { Repository } from "typeorm";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";

import { UnitStore } from "../Store/DataStore.js";
import { getDeckRequiredCards, getMaxDecks } from "../Auth/AccountPolicy.js";

import { DeckStateDto } from "../DTOs/DeckDTO.js";
import { toDeckStateDTO } from "../Mappers/DeckDTOMapper.js";

/**
 * Decks are POSITIONAL: `cardIds[i]` is the card in deck slot i, and an empty
 * string marks an empty slot (a hole left when the player removes a card from
 * the middle of the deck). Holes never count toward deck completeness and
 * battle-time consumers strip them. Trailing holes are not stored.
 */
export const isCardId = (id: string | null | undefined): id is string =>
  typeof id === "string" && id.length > 0;

/** Drops the trailing empty-slot placeholders (slots past the last card are implicit). */
export function trimTrailingEmptySlots(ids: string[]): string[] {
  let end = ids.length;
  while (end > 0 && !isCardId(ids[end - 1])) end--;
  return ids.slice(0, end);
}

/** The real cards of a deck, in slot order, without empty slots. */
export function playableDeckCards(ids: string[] | null | undefined): string[] {
  return Array.isArray(ids) ? ids.filter(isCardId) : [];
}

export class DeckService {
  constructor(
    private deckRepo: Repository<PlayerDeck>,
    private unitRepo: Repository<PlayerUnit>
  ) {}

  // ----------------------------------------------------
  // Public API
  // ----------------------------------------------------
  async getDeckState(userId: number): Promise<DeckStateDto> {
    const decks = await this.deckRepo.find({
      where: { user: { id: userId } },
      order: { index: "ASC" }
    });

    return toDeckStateDTO(decks);
  }

  async addCard(userId: number, deckIndex: number, unitId: string): Promise<DeckStateDto> {
    this.validateUnitExists(unitId);
    await this.validateUnitOwnership(userId, unitId);

    const deckSize = this.getDeckSize();
    const deck = await this.getDeckOrFail(userId, deckIndex);

    const ids = [...(deck.cardIds ?? [])];
    if (this.containsCard(ids, unitId)) throw new Error("CARD_ALREADY_PRESENT");
    // Fullness counts real cards only; "" entries are empty slots.
    if (playableDeckCards(ids).length >= deckSize) throw new Error("DECK_FULL");

    // Fill the first empty slot; only append when there is no hole.
    const hole = ids.findIndex((id) => !isCardId(id));
    if (hole >= 0) ids[hole] = unitId;
    else ids.push(unitId);

    deck.cardIds = ids;
    await this.deckRepo.save(deck);

    return this.getDeckState(userId);
  }

  async removeCard(userId: number, deckIndex: number, unitId: string): Promise<DeckStateDto> {
    const deck = await this.getDeckOrFail(userId, deckIndex);

    const ids = [...(deck.cardIds ?? [])];
    const idx = ids.findIndex((id) => isCardId(id) && id.toLowerCase() === unitId.toLowerCase());
    if (idx < 0) throw new Error("CARD_NOT_FOUND");

    // Positional remove: the slot becomes a hole so every other card keeps its slot.
    ids[idx] = "";
    deck.cardIds = trimTrailingEmptySlots(ids);
    await this.deckRepo.save(deck);

    return this.getDeckState(userId);
  }

  /**
   * Persists a new order for the deck (drag to move/swap). The client sends the
   * full positional list ("" = empty slot). Only the same set of real cards is
   * accepted, so a reorder can never add, drop or duplicate a card; that stays
   * the job of add/remove/replace.
   */
  async reorderCards(userId: number, deckIndex: number, cardIds: string[]): Promise<DeckStateDto> {
    const deckSize = this.getDeckSize();
    if (cardIds.length > deckSize) throw new Error("INVALID_REORDER");

    const deck = await this.getDeckOrFail(userId, deckIndex);
    const current = deck.cardIds ?? [];

    // Case-insensitive permutation check over the real cards (the client compares
    // unit ids ignoring case); empty slots never participate.
    const a = playableDeckCards(cardIds).map((s) => s.toLowerCase()).sort();
    const b = playableDeckCards(current).map((s) => s.toLowerCase()).sort();
    if (a.length !== b.length || a.some((v, i) => v !== b[i])) {
      throw new Error("INVALID_REORDER");
    }

    deck.cardIds = trimTrailingEmptySlots(cardIds.map((id) => (isCardId(id) ? id : "")));
    await this.deckRepo.save(deck);

    return this.getDeckState(userId);
  }

  /**
   * Atomically puts an owned card into a slot, replacing whatever was there
   * (the "use card, then pick the card to replace" flow). Works on an empty
   * slot too. Avoids the transient incomplete deck of a remove-then-add.
   */
  async replaceCard(userId: number, deckIndex: number, slotIndex: number, newUnitId: string): Promise<DeckStateDto> {
    this.validateUnitExists(newUnitId);
    await this.validateUnitOwnership(userId, newUnitId);

    const deckSize = this.getDeckSize();
    if (slotIndex < 0 || slotIndex >= deckSize) throw new Error("INVALID_SLOT");

    const deck = await this.getDeckOrFail(userId, deckIndex);
    const ids = [...(deck.cardIds ?? [])];
    while (ids.length <= slotIndex) ids.push("");

    const newLower = newUnitId.toLowerCase();

    // Already in that slot: nothing to do.
    if (isCardId(ids[slotIndex]) && ids[slotIndex].toLowerCase() === newLower) {
      return this.getDeckState(userId);
    }

    // No duplicates: the new card can't already sit in another slot.
    if (this.containsCard(ids, newUnitId)) throw new Error("CARD_ALREADY_PRESENT");

    ids[slotIndex] = newUnitId;
    deck.cardIds = trimTrailingEmptySlots(ids);
    await this.deckRepo.save(deck);

    return this.getDeckState(userId);
  }

  async renameDeck(userId: number, deckIndex: number, name: string): Promise<DeckStateDto> {
    const deck = await this.getDeckOrFail(userId, deckIndex);

    deck.name =
      name && name.trim().length > 0
        ? name.trim()
        : `Deck ${deckIndex + 1}`;

    await this.deckRepo.save(deck);

    return this.getDeckState(userId);
  }

  async setActiveDeck(userId: number, deckIndex: number): Promise<DeckStateDto> {
    const deck = await this.getDeckOrFail(userId, deckIndex);
    if (!deck) throw new Error("DECK_NOT_FOUND");

    await this.deckRepo
      .createQueryBuilder()
      .update(PlayerDeck)
      .set({ isActive: false })
      .where("userId = :userId", { userId })
      .execute();

    await this.deckRepo
      .createQueryBuilder()
      .update(PlayerDeck)
      .set({ isActive: true })
      .where("userId = :userId", { userId })
      .andWhere("`index` = :deckIndex", { deckIndex })
      .execute();

    return this.getDeckState(userId);
  }

  // ----------------------------------------------------
  // Private helpers
  // ----------------------------------------------------
  private getDeckSize(): number {
    return getDeckRequiredCards();
  }

  private containsCard(ids: string[], unitId: string): boolean {
    const lower = unitId.toLowerCase();
    return ids.some((id) => isCardId(id) && id.toLowerCase() === lower);
  }

  private async getDeckOrFail(userId: number, deckIndex: number): Promise<PlayerDeck> {
    // Only the first AccountSettings.maxDecks slots are usable (same as the client).
    if (!Number.isInteger(deckIndex) || deckIndex < 0 || deckIndex >= getMaxDecks()) {
      throw new Error("DECK_NOT_FOUND");
    }

    const deck = await this.deckRepo.findOne({
      where: { user: { id: userId }, index: deckIndex }
    });

    if (!deck) throw new Error("DECK_NOT_FOUND");
    return deck;
  }

  private validateUnitExists(unitId: string): void {
    if (!UnitStore.findById(unitId)) {
      throw new Error("INVALID_UNIT");
    }
  }

  private async validateUnitOwnership(userId: number, unitId: string): Promise<void> {
    const owns = await this.unitRepo.findOne({
      where: { user: { id: userId }, unitId }
    });

    if (!owns) throw new Error("UNIT_NOT_OWNED");
  }
}
