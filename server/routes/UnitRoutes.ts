import { Express, Request, Response } from "express";

import { featureFlags } from "../config.js";
import { getAuthService } from "../modules/Factories/AuthFactory.js";
import { getUnitService } from "../modules/Factories/UnitFactory.js";
import { extractUserId } from "../utils/extractUserId.js";

export function registerUnitRoutes(app: Express): void {
    app.get("/player/units", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const unitService = getUnitService();

    try {
        const userId = extractUserId(req, auth);
        const units = await unitService.getUnits(userId);
        res.json({ units });
    } catch (err: any) {
        res.status(400).json({ error: err.message || "UNITS_ERROR" });
    }
    });

    if (featureFlags.enableUnsafeDevRoutes) {
    app.post("/player/units/add-copies", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const unitService = getUnitService();

    try {
        const userId = extractUserId(req, auth);
        const { unitId, amount } = req.body || {};
        const unit = await unitService.addCopies(
        userId,
        String(unitId || ""),
        Number(amount)
        );
        res.json({ unit });
    } catch (err: any) {
        res.status(400).json({ error: err.message || "ADD_COPIES_ERROR" });
    }
    });

    app.post("/player/units/set-level", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const unitService = getUnitService();

    try {
        const userId = extractUserId(req, auth);
        const { unitId, level } = req.body || {};
        const unit = await unitService.setLevel(
        userId,
        String(unitId || ""),
        Number(level)
        );
        res.json({ unit });
    } catch (err: any) {
        res.status(400).json({ error: err.message || "SET_LEVEL_ERROR" });
    }
    });
    }

    /**
     * Upgrades a unit, consuming both copies and currency according to
     * server-side configuration (GameConfig + UnitStore). Also grants
     * account XP based on the rarity curve from ProgressSettings; the
     * resulting profile snapshot is shipped back so the client UI can
     * refresh the XP bar in one round-trip.
     */
    app.post("/player/units/upgrade", async (req: Request, res: Response) => {
    const auth = getAuthService();
    const unitService = getUnitService();

    try {
        const userId = extractUserId(req, auth);
        const { unitId } = req.body || {};
        const result = await unitService.upgradeByCopies(userId, String(unitId || ""));
        res.json({
            unit: result.unit,
            profile: result.profile,
            expAwarded: result.expAwarded,
        });
    } catch (err: any) {
        res.status(400).json({ error: err.message || "UPGRADE_ERROR" });
    }
    });
}
