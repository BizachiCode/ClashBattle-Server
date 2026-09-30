import { Express, Request, Response } from "express";
import { z } from "zod";

import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getEmojiLoadoutService } from "../modules/Factories/EmojiLoadoutFactory.js";
import { extractUserId } from "../utils/extractUserId.js";

const idBodySchema = z.object({
  emojiId: z.string().min(1).max(64),
});

const setBodySchema = z.object({
  emojiIds: z.array(z.string().min(1).max(64)).max(32),
});

export function registerEmojiLoadoutRoutes(app: Express): void {
  app.get("/player/emojis/loadout", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const service = getEmojiLoadoutService();

    try {
      const userId = extractUserId(req, auth);
      const result = await service.getLoadout(userId);
      res.json(result);
    } catch (err: any) {
      res.status(401).json({ error: err.message || "EMOJI_LOADOUT_ERROR" });
    }
  });

  app.post("/player/emojis/loadout/equip", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const service = getEmojiLoadoutService();

    try {
      const userId = extractUserId(req, auth);
      const { emojiId } = idBodySchema.parse(req.body ?? {});
      const result = await service.equip(userId, emojiId);
      res.json(result);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res
          .status(400)
          .json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "EMOJI_EQUIP_ERROR" });
    }
  });

  app.post("/player/emojis/loadout/unequip", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const service = getEmojiLoadoutService();

    try {
      const userId = extractUserId(req, auth);
      const { emojiId } = idBodySchema.parse(req.body ?? {});
      const result = await service.unequip(userId, emojiId);
      res.json(result);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res
          .status(400)
          .json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "EMOJI_UNEQUIP_ERROR" });
    }
  });

  app.post("/player/emojis/loadout/set", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const service = getEmojiLoadoutService();

    try {
      const userId = extractUserId(req, auth);
      const { emojiIds } = setBodySchema.parse(req.body ?? {});
      const result = await service.setLoadout(userId, emojiIds);
      res.json(result);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res
          .status(400)
          .json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "EMOJI_SET_ERROR" });
    }
  });
}
