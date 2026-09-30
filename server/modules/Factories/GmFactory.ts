import { AppDataSource } from "../../database.js";
import { GmService } from "../Services/GmService.js";

let instance: GmService | null = null;

export function getGmService(): GmService {
  if (!instance) {
    instance = new GmService(AppDataSource);
  }
  return instance;
}
