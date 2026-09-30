// src/routes/Admin/AdminReplayRoutes.ts
//
// Replay inspection endpoints for operators:
//   GET /admin/replays                - paginated list (header only)
//   GET /admin/replays/:matchId       - full replay (initial + inputs +
//                                        events + snapshots, gzip blobs
//                                        returned as base64 for JSON).

import { Express, Request, Response } from "express";
import { getReplayStorage } from "../../modules/Replay/MySqlReplayStorage.js";
import { validateAdminKey } from "../../utils/validateAdminKey.js";
import { adminLimiter, extractAdminKey } from "./shared.js";

export function registerAdminReplayRoutes(app: Express): void {
  app.get(
    "/admin/replays",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const limit = Math.min(
          200,
          Math.max(1, Number(req.query.limit ?? 50)),
        );
        const offset = Math.max(0, Number(req.query.offset ?? 0));
        const forUserIdRaw = Number(req.query.userId ?? 0);
        const forUserId =
          Number.isFinite(forUserIdRaw) && forUserIdRaw > 0
            ? forUserIdRaw
            : undefined;

        const { total, rows } = await getReplayStorage().list({
          forUserId,
          limit,
          offset,
        });

        return res.json({
          total,
          limit,
          offset,
          replays: rows,
        });
      } catch (err: any) {
        return res
          .status(500)
          .json({ error: err.message || "Internal server error" });
      }
    },
  );

  app.get(
    "/admin/replays/:matchId",
    adminLimiter,
    async (req: Request, res: Response) => {
      try {
        const adminKey = extractAdminKey(req);
        if (!validateAdminKey(adminKey)) {
          return res.status(401).json({ error: "Unauthorized" });
        }

        const matchId = String(req.params.matchId ?? "").trim();
        if (!matchId) {
          return res.status(400).json({ error: "MATCH_ID_REQUIRED" });
        }

        const replay = await getReplayStorage().get(matchId);
        if (!replay) {
          return res.status(404).json({ error: "REPLAY_NOT_FOUND" });
        }

        // Heavy blobs are returned base64 so this stays JSON-safe. The
        // playback client decodes + gunzips on its side. If you want raw
        // streams later, add a `?format=binary` flag and stream the blobs.
        return res.json({
          matchId: replay.matchId,
          seed: replay.seed,
          tickRate: replay.tickRate,
          totalTicks: replay.totalTicks,
          durationMs: replay.durationMs,
          compression: replay.compression,
          initialState: safeParse(replay.initialStateJson),
          participantUserIds: replay.participantUserIds,
          metadata: replay.metadata,
          createdAt: replay.createdAt,
          inputsBase64: replay.inputsPayload.toString("base64"),
          eventsBase64: replay.eventsPayload.toString("base64"),
          snapshotsBase64: replay.snapshotsPayload.toString("base64"),
        });
      } catch (err: any) {
        return res
          .status(500)
          .json({ error: err.message || "Internal server error" });
      }
    },
  );
}

function safeParse(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}
