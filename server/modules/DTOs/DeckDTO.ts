export interface DeckDto {
  index: number;
  name: string;
  cardIds: string[];
  isActive: boolean;
}

export interface DeckStateDto {
  selectedIndex: number;
  decks: DeckDto[];
}