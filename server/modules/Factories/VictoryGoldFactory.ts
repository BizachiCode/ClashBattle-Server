import { AppDataSource } from "../../database.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { VictoryGoldProgressService } from "../Services/VictoryGoldProgressService.js";

export function getVictoryGoldProgressService(): VictoryGoldProgressService {
  return new VictoryGoldProgressService(
    AppDataSource.getRepository(PlayerProgress),
    AppDataSource.getRepository(PlayerCurrency),
  );
}
