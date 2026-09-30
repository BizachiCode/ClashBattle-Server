// src/modules/BattleSimulation/Combat/TowerTargetLock.ts

import { TowerRuntime, UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "./BattleSimulationContext.js";
import { distanceSquaredToTower } from "../Buildings/BuildingFootprint.js";

/**
 * @summary Crown tower target lock (Clash Royale parity): a tower keeps
 * shooting the unit it locked onto until that unit dies, leaves the tower
 * range, or becomes untargetable (dash / spirit leap / hidden building). Only
 * then does it pick the nearest enemy again. Without the lock a tower
 * re-picked the nearest unit on every shot, so a freshly dropped troop
 * "pulled" the tower off the unit it was already firing at.
 *
 * Mirrored offline by `Offline/Targeting/OfflineBattleSimulator.Targeting.cs`
 * (ResolveOfflineTowerTarget). Pure queries + one runtime field
 * (`TowerRuntime.lockedTargetUnitId`); deterministic.
 */
export const TowerTargetLock = {
  /**
   * The locked unit when it is still a legal target inside `rangeCells`;
   * otherwise the lock is dropped and null is returned (caller re-acquires).
   */
  keep(ctx: BattleSimulationContext, tower: TowerRuntime): UnitRuntime | null {
    const lockedId = tower.lockedTargetUnitId ?? null;
    if (lockedId == null) return null;

    const unit = ctx.getUnit(lockedId);
    const rangeSq = tower.config.rangeCells * tower.config.rangeCells;
    const valid =
      !!unit &&
      unit.team !== tower.team &&
      unit.hp > 0 &&
      !ctx.isUnitDeploying(unit) &&
      (unit.untargetableRemaining ?? 0) <= 0 &&
      distanceSquaredToTower(ctx, unit, tower) <= rangeSq;

    if (!valid) {
      tower.lockedTargetUnitId = null;
      return null;
    }
    return unit!;
  },

  /** Locks the tower onto `unit` (null clears the lock). */
  lock(tower: TowerRuntime, unit: UnitRuntime | null): void {
    tower.lockedTargetUnitId = unit ? unit.id : null;
  },
};
