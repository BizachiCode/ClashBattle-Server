import { Express, Request, Response } from "express";
import { z } from "zod";

import { getDeckService } from "../modules/Factories/DeckFactory.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { extractUserId } from "../utils/extractUserId.js";

// deckIndex: shape bound only; DeckService allows 0 .. AccountSettings.maxDecks - 1.
const cardBodySchema = z.object({
  deckIndex: z.coerce.number().int().min(0).max(63),
  unitId: z.string().min(1),
});

const renameBodySchema = z.object({
  deckIndex: z.coerce.number().int().min(0).max(63),
  name: z.string().max(30),
});

const selectBodySchema = z.object({
  deckIndex: z.coerce.number().int().min(0).max(63),
});

// Positional list: "" entries are empty deck slots. DeckService checks the
// length against deckRequiredCards and that the real cards are unchanged.
const reorderBodySchema = z.object({
  deckIndex: z.coerce.number().int().min(0).max(63),
  cardIds: z.array(z.string().max(64)).max(32),
});

const replaceBodySchema = z.object({
  deckIndex: z.coerce.number().int().min(0).max(63),
  slotIndex: z.coerce.number().int().min(0).max(31),
  unitId: z.string().min(1),
});

export function registerDeckRoutes(app: Express): void {
  app.get("/player/decks", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const state = await deckService.getDeckState(userId);
      res.json(state);
    } catch (err: any) {
      res.status(401).json({ error: err.message || "DECKS_ERROR" });
    }
  });

  app.post("/player/decks/add-card", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const { deckIndex, unitId } = cardBodySchema.parse(req.body ?? {});
      const state = await deckService.addCard(userId, deckIndex, unitId);
      res.json(state);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "ADD_CARD_ERROR" });
    }
  });

  app.post("/player/decks/remove-card", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const { deckIndex, unitId } = cardBodySchema.parse(req.body ?? {});
      const state = await deckService.removeCard(userId, deckIndex, unitId);
      res.json(state);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "REMOVE_CARD_ERROR" });
    }
  });

  app.post("/player/decks/rename", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const { deckIndex, name } = renameBodySchema.parse(req.body ?? {});
      const state = await deckService.renameDeck(userId, deckIndex, name);
      res.json(state);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "RENAME_DECK_ERROR" });
    }
  });

  app.post("/player/decks/select", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const { deckIndex } = selectBodySchema.parse(req.body ?? {});
      const state = await deckService.setActiveDeck(userId, deckIndex);
      res.json(state);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "SELECT_DECK_ERROR" });
    }
  });

  app.post("/player/decks/reorder", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const { deckIndex, cardIds } = reorderBodySchema.parse(req.body ?? {});
      const state = await deckService.reorderCards(userId, deckIndex, cardIds);
      res.json(state);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "REORDER_DECK_ERROR" });
    }
  });

  app.post("/player/decks/replace", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const deckService = getDeckService();

    try {
      const userId = extractUserId(req, auth);
      const { deckIndex, slotIndex, unitId } = replaceBodySchema.parse(req.body ?? {});
      const state = await deckService.replaceCard(userId, deckIndex, slotIndex, unitId);
      res.json(state);
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: err.issues });
      }
      res.status(400).json({ error: err.message || "REPLACE_CARD_ERROR" });
    }
  });
}