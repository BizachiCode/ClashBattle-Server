import { Express, Request, Response } from "express";
import { z } from "zod";

import { featureFlags } from "../config.js";
import { getAuthenticatedUserId } from "../middleware/requireAuthJwt.js";
import { getBattlePassProgressService } from "../modules/Factories/BattlePassFactory.js";
import { getChestSlotProgressService } from "../modules/Factories/ChestSlotFactory.js";
import { getProgressService } from "../modules/Factories/ProgressFactory.js";
import { getProfileService } from "../modules/Factories/ProfileFactory.js";
import { getTrophyRoadProgressService } from "../modules/Factories/TrophyRoadFactory.js";
import { getVictoryGoldProgressService } from "../modules/Factories/VictoryGoldFactory.js";

/**
 * @summary Sends a uniform 400 reply for Zod failures so the client can
 * map `VALIDATION_ERROR` to a stable translation id.
 */
function handleZodError(res: Response, err: unknown): boolean {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
    return true;
  }
  return false;
}

// -----------------------------------------------------------------------------
// Body schemas
// -----------------------------------------------------------------------------

// Shape only: ProfileService applies the AccountSettings nickname policy (length, characters).
const changeNicknameBody = z.object({
  newNickname: z.string().min(1).max(128),
});

const battleResultBody = z.object({
  isWin: z.boolean(),
  isThreeCrownWin: z.boolean().optional(),
  resultingTrophies: z.number().int().min(0).max(100000),
});

const claimTierBody = z.object({
  // Shape only: BattlePassProgressService checks the tier against the season's maxTier.
  tier: z.number().int().min(0).max(10000),
  premiumTrack: z.boolean(),
});

// milestoneId (TrophyRoadSettings) is preferred; milestoneIndex is kept for older clients.
const claimMilestoneBody = z.object({
  milestoneIndex: z.number().int().min(0).max(10000).optional(),
  milestoneId: z.string().max(128).optional(),
});

const chestSlotBody = z.object({
  slotIndex: z.number().int().min(0).max(16),
});

// -----------------------------------------------------------------------------

export function registerPlayerRoutes(app: Express): void {

  // ----------------------
  //  PROFILE
  // ----------------------
  app.post(
    "/player/profile/change-nickname",
    async (req: Request, res: Response) => {
      const profileService = getProfileService();

      try {
        const userId = getAuthenticatedUserId(req);
        const { newNickname } = changeNicknameBody.parse(req.body);

        const result = await profileService.changeNickname(userId, newNickname);
        res.json(result);
      } catch (err: any) {
        if (handleZodError(res, err)) return;
        res.status(400).json({ error: err.message || "CHANGE_NICKNAME_ERROR" });
      }
    }
  );

  // ----------------------
  //  PROGRESS
  // ----------------------
  app.get("/player/progress", async (req: Request, res: Response) => {
    const progressService = getProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const p = await progressService.get(userId);
      res.json(p);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "PROGRESS_ERROR" });
    }
  });

  if (featureFlags.allowClientBattleResultRoute) {
    app.post("/player/progress/battle-result", async (req: Request, res: Response) => {
      const progressService = getProgressService();

      try {
        const userId = getAuthenticatedUserId(req);
        const { isWin, isThreeCrownWin, resultingTrophies } = battleResultBody.parse(req.body);
        const p = await progressService.registerBattleResult(userId, {
          isWin,
          isThreeCrownWin: !!isThreeCrownWin,
          resultingTrophies,
        });
        res.json(p);
      } catch (err: any) {
        if (handleZodError(res, err)) return;
        res.status(400).json({ error: err.message || "BATTLE_RESULT_ERROR" });
      }
    });
  }

  // ----------------------
  //  BATTLE PASS
  // ----------------------
  app.get("/player/battle-pass", async (req: Request, res: Response) => {
    const battlePassService = getBattlePassProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const save = await battlePassService.getSaveData(userId);
      res.json({ save });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "BATTLE_PASS_SYNC_ERROR" });
    }
  });

  app.post("/player/battle-pass/unlock-premium", async (req: Request, res: Response) => {
    const battlePassService = getBattlePassProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const result = await battlePassService.unlockPremiumPass(userId);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "BATTLE_PASS_UNLOCK_ERROR" });
    }
  });

  app.post("/player/battle-pass/claim-tier", async (req: Request, res: Response) => {
    const battlePassService = getBattlePassProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const { tier, premiumTrack } = claimTierBody.parse(req.body);
      const result = await battlePassService.claimTier(userId, tier, premiumTrack);
      res.json(result);
    } catch (err: any) {
      if (handleZodError(res, err)) return;
      res.status(400).json({ error: err.message || "BATTLE_PASS_CLAIM_ERROR" });
    }
  });

  // ----------------------
  //  TROPHY ROAD
  // ----------------------
  app.get("/player/trophy-road", async (req: Request, res: Response) => {
    const trophyRoadService = getTrophyRoadProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const save = await trophyRoadService.getSaveData(userId);
      res.json({ save });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "TROPHY_ROAD_SYNC_ERROR" });
    }
  });

  app.post("/player/trophy-road/claim", async (req: Request, res: Response) => {
    const trophyRoadService = getTrophyRoadProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const { milestoneIndex, milestoneId } = claimMilestoneBody.parse(req.body);
      const result = await trophyRoadService.claimMilestone(userId, milestoneIndex, milestoneId);
      res.json(result);
    } catch (err: any) {
      if (handleZodError(res, err)) return;
      res.status(400).json({ error: err.message || "TROPHY_ROAD_CLAIM_ERROR" });
    }
  });

  // ----------------------
  //  CHEST SLOTS
  // ----------------------
  app.get("/player/chest-slots", async (req: Request, res: Response) => {
    const chestSlotService = getChestSlotProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const save = await chestSlotService.getSaveData(userId);
      res.json({ save });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "CHEST_SLOT_SYNC_ERROR" });
    }
  });

  app.post("/player/chest-slots/open", async (req: Request, res: Response) => {
    const chestSlotService = getChestSlotProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const { slotIndex } = chestSlotBody.parse(req.body);
      const result = await chestSlotService.openChest(userId, slotIndex);
      res.json(result);
    } catch (err: any) {
      if (handleZodError(res, err)) return;
      res.status(400).json({ error: err.message || "CHEST_SLOT_OPEN_ERROR" });
    }
  });

  // ----------------------
  //  VICTORY GOLD
  // ----------------------
  app.get("/player/victory-gold", async (req: Request, res: Response) => {
    const victoryGoldService = getVictoryGoldProgressService();

    try {
      const userId = getAuthenticatedUserId(req);
      const save = await victoryGoldService.getSaveData(userId);
      res.json({ save });
    } catch (err: any) {
      res.status(400).json({ error: err.message || "VICTORY_GOLD_SYNC_ERROR" });
    }
  });
}
