import { Express, Request, Response } from "express";

import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { extractUserId } from "../utils/extractUserId.js";
import { BattlePassSettingsStore } from "../modules/Store/BattlePassSettingsStore.js";
import { ChestSlotSettingsStore } from "../modules/Store/ChestSlotSettingsStore.js";
import { TrophyRoadSettingsStore } from "../modules/Store/TrophyRoadSettingsStore.js";
import { VictoryGoldSettingsStore } from "../modules/Store/VictoryGoldSettingsStore.js";

export function registerProgressionRoutes(app: Express): void {
  // ────────────── BATTLE PASS CONFIG ──────────────
  app.get("/progression/battle-pass", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      extractUserId(req, auth);
      const config = BattlePassSettingsStore.get();
      res.json(config);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "BATTLE_PASS_CONFIG_ERROR" });
    }
  });

  // ────────────── CHEST SLOT CONFIG ──────────────
  app.get("/progression/chest-slots", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      extractUserId(req, auth);
      const config = ChestSlotSettingsStore.get();
      res.json(config);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CHEST_SLOT_CONFIG_ERROR" });
    }
  });

  // ────────────── TROPHY ROAD CONFIG ──────────────
  app.get("/progression/trophy-road", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      extractUserId(req, auth);
      const config = TrophyRoadSettingsStore.get();
      res.json(config);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "TROPHY_ROAD_CONFIG_ERROR" });
    }
  });

  // ────────────── VICTORY GOLD CONFIG ──────────────
  app.get("/progression/victory-gold", async (req: Request, res: Response) => {
    try {
      const auth = getAuthService();
      extractUserId(req, auth);
      const config = VictoryGoldSettingsStore.get();
      res.json(config);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "VICTORY_GOLD_CONFIG_ERROR" });
    }
  });
}
