// src/routes/PlayerReplayRoutes.ts
//
// Replay endpoints for the in-game replay viewer. All routes are JWT-gated
// via the path-mounted `requireAuthJwt` on `/player/*` (see routes/index.ts).

import { Express, Request, Response } from "express";
import { getAuthenticatedUserId } from "../middleware/requireAuthJwt.js";
import { getReplayStorage } from "../modules/Replay/MySqlReplayStorage.js";
import { DataStore } from "../modules/Store/DataStore.js";

/**
 * @summary Returns true when the Unity-side design toggle keeps replays
 * available to players. Defaults to true so legacy bundles don't hide
 * replays accidentally.
 */
function replaysEnabledByDesign(): boolean {
  const gs = DataStore.getGameplaySettings?.();
  return (gs as any)?.enableReplays !== false;
}

export function registerPlayerReplayRoutes(app: Express): void {
  /**
   * @summary Lists replays in which the authenticated user participated.
   * Returns headers only (no heavy blobs) so the list view is cheap.
   */
  app.get("/player/replays", async (req: Request, res: Response) => {
    try {
      // Short-circuit when the design team disabled replays for this build:
      // return an empty list (NOT 404) so the client UI can simply hide the
      // replay tab without an error popup.
      if (!replaysEnabledByDesign()) {
        return res.json({ total: 0, limit: 0, offset: 0, replays: [] });
      }

      const userId = getAuthenticatedUserId(req);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20)));
      const offset = Math.max(0, Number(req.query.offset ?? 0));

      const { total, rows } = await getReplayStorage().list({
        forUserId: userId,
        limit,
        offset,
      });

      // Strip seed from the headers - it's only useful to the operator
      // tooling, and there's no need to leak deterministic-RNG details to
      // every player.
      return res.json({
        total,
        limit,
        offset,
        replays: rows.map(({ seed: _seed, ...header }) => header),
      });
    } catch (err: any) {
      return res
        .status(400)
        .json({ error: err.message || "REPLAY_LIST_ERROR" });
    }
  });

  /**
   * @summary Returns a full replay. The user must have participated in
   * the match - we check against `participantUserIds`. Returns initial
   * state as parsed JSON and the three streams base64-encoded (the client
   * decodes + gunzips locally).
   */
  app.get("/player/replays/:matchId", async (req: Request, res: Response) => {
    try {
      if (!replaysEnabledByDesign()) {
        return res.status(404).json({ error: "REPLAYS_DISABLED" });
      }

      const userId = getAuthenticatedUserId(req);
      const matchId = String(req.params.matchId ?? "").trim();
      if (!matchId) {
        return res.status(400).json({ error: "MATCH_ID_REQUIRED" });
      }

      const replay = await getReplayStorage().get(matchId);
      if (!replay) {
        return res.status(404).json({ error: "REPLAY_NOT_FOUND" });
      }

      // Authorization: only participants can fetch a player-facing replay.
      // Bot matches list the human player on participantUserIds and that's
      // all we need to gate access correctly.
      if (!replay.participantUserIds.includes(userId)) {
        return res.status(403).json({ error: "REPLAY_FORBIDDEN" });
      }

      return res.json({
        matchId: replay.matchId,
        tickRate: replay.tickRate,
        totalTicks: replay.totalTicks,
        durationMs: replay.durationMs,
        compression: replay.compression,
        initialState: safeParse(replay.initialStateJson),
        metadata: replay.metadata,
        createdAt: replay.createdAt,
        inputsBase64: replay.inputsPayload.toString("base64"),
        eventsBase64: replay.eventsPayload.toString("base64"),
        snapshotsBase64: replay.snapshotsPayload.toString("base64"),
      });
    } catch (err: any) {
      return res
        .status(400)
        .json({ error: err.message || "REPLAY_GET_ERROR" });
    }
  });
}

function safeParse(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}
