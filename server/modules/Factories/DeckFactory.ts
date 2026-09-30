import { AppDataSource } from "../../database.js";
import { PlayerDeck } from "../../entities/PlayerDeck.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { DeckService } from "../Services/DeckService.js";

export function getDeckService(): DeckService {
  return new DeckService(
    AppDataSource.getRepository(PlayerDeck),
    AppDataSource.getRepository(PlayerUnit)
  );
}
