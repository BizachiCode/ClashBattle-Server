// src/modules/BattleSimulation/Spells/SpellSlowStatus.ts

import { UnitRuntime } from "../Session/BattleTypes.js";
import { spellStatusOf } from "./SpellStatusState.js";

/**
 * @summary SLOW status of a lingering zone (`zone.slowMoveSpeedMultiplier` /
 * `zone.slowAttackSpeedMultiplier`, both 0.05..1): a slowed unit walks and
 * swings slower (the swing and the gap between swings are divided by the
 * attack multiplier, the reverse of rage).
 *
 * OWNS `spellStatus.slowed / slowMoveMultiplier / slowAttackMultiplier`. The
 * zones of tick N offer the slow (overlapping zones do not stack: the lowest
 * multipliers win); the movement and the swings of tick N+1 read it; the flag
 * is cleared by SpellMechanics right before the zones of tick N+1 run again.
 * So a slow lasts exactly while the unit stays inside, with no float timer.
 * Read by UnitMovementSimulator (move) and BattleSimulation.attackSpeedMultiplier
 * (swings), multiplied with the rage. Offline mirror: Offline/Spells/OfflineSpellStatus.cs.
 */
export const SpellSlowStatus = {
  /** A zone slows `unit` this tick (strongest = lowest multiplier wins). */
  offer(unit: UnitRuntime, move: number, attack: number): void {
    const status = spellStatusOf(unit);
    if (status.slowed === true) {
      status.slowMoveMultiplier = Math.min(status.slowMoveMultiplier ?? 1, move);
      status.slowAttackMultiplier = Math.min(status.slowAttackMultiplier ?? 1, attack);
    } else {
      status.slowed = true;
      status.slowMoveMultiplier = move;
      status.slowAttackMultiplier = attack;
    }
  },

  /** Move-speed multiplier of `unit` this tick (1 when not slowed). */
  moveSpeedMultiplierOf(unit: UnitRuntime): number {
    const status = unit.spellStatus;
    if (!status || status.slowed !== true) return 1;
    return clampMultiplier(status.slowMoveMultiplier);
  },

  /** Attack-speed multiplier of `unit` this tick (1 when not slowed). */
  attackSpeedMultiplierOf(unit: UnitRuntime): number {
    const status = unit.spellStatus;
    if (!status || status.slowed !== true) return 1;
    return clampMultiplier(status.slowAttackMultiplier);
  },
};

function clampMultiplier(value: number | undefined): number {
  const n = Number(value ?? 1);
  return Number.isFinite(n) ? Math.min(1, Math.max(0.05, n)) : 1;
}
