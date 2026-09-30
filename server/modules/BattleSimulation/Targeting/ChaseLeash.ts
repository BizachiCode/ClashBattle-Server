// src/modules/BattleSimulation/Targeting/ChaseLeash.ts

import { UnitRuntime } from "../Session/BattleTypes.js";

/**
 * @summary Chase leash: a reactive engagement (chase) lasts at most
 * `engageUntilTick` (3 s window set by TargetingController.engage). When the
 * leash expires the enemy ESCAPED: the engagement is dropped and the unit is
 * flagged for a lane / objective RE-PICK (`needsLaneReselection`, consumed by
 * UnitMovementSimulator.ensureObjectiveAndPath).
 *
 * Clash Royale parity: a unit pulled away from its spawn lane by a chase
 * resumes against the CLOSEST enemy tower from where the chase left it
 * (possibly the other lane's princess, or the king when it is straight ahead:
 * Navigation/LaneObjectiveRules), not the tower it was born aiming at - which
 * could mean walking back across the map.
 *
 * Offline mirror: `Offline/Targeting/OfflineBattleSimulator.LaneObjective.cs`.
 */
export const ChaseLeash = {
  /**
   * Expires a stale chase. Returns true when it expired this call (engagement
   * cleared, re-pick flagged); false while the leash still holds or when the
   * unit is not chasing.
   */
  expireIfDue(unit: UnitRuntime, currentTick: number): boolean {
    if (unit.engageTargetUnitId == null || unit.engageUntilTick == null) return false;
    if (currentTick < unit.engageUntilTick) return false;

    unit.engageTargetUnitId = null;
    unit.engageTargetTowerId = null;
    unit.engageUntilTick = undefined;
    unit.needsLaneReselection = true;
    return true;
  },
};
