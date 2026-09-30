import { AppDataSource } from "../../database.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { ProgressService } from "../Services/ProgressService.js";

export function getProgressService(): ProgressService {
  return new ProgressService(
    AppDataSource.getRepository(PlayerProgress)
  );
}