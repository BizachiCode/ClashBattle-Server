// src/modules/BattleSimulation/Spells/SpellFreezeStatus.ts

import { UnitRuntime } from "../Session/BattleTypes.js";
import { spellStatusOf } from "./SpellStatusState.js";

/**
 * @summary FREEZE LOOK of a spell stun (`spell.stunAsFreeze`, e.g. a frost
 * nova): the gameplay is the plain sim stun (no move, no attack, swing
 * cancelled); this module only remembers that the stun should be DRAWN as a
 * freeze, replicated as `UnitViewState.frozenPhase` (schema 37).
 *
 * OWNS `spellStatus.freezeRemaining`. It is marked right after the stun lands
 * (only when it did land: i-frames refuse it) and decays with the fixed step,
 * like the stun. The phase is on while BOTH timers run, so a longer plain stun
 * on top of a freeze keeps the stun and drops the icy look when the freeze ends.
 * Offline mirror: Offline/Spells/OfflineSpellStatus.cs.
 */
export const SpellFreezeStatus = {
  /** A spell stun of `seconds` was just applied to `unit`: draw it as a freeze. */
  mark(unit: UnitRuntime, seconds: number): void {
    if (!(seconds > 0) || unit.hp <= 0) return;
    if ((unit.stunRemaining ?? 0) < seconds - 1e-6) return; // the stun did not land
    const status = spellStatusOf(unit);
    status.freezeRemaining = Math.max(status.freezeRemaining ?? 0, seconds);
  },

  /** One fixed step of the freeze look timer. */
  decay(unit: UnitRuntime, deltaSeconds: number): void {
    const status = unit.spellStatus;
    if (!status || (status.freezeRemaining ?? 0) <= 0) return;
    status.freezeRemaining = Math.max(0, (status.freezeRemaining ?? 0) - deltaSeconds);
  },
};

/** Replicated frozen phase (0 none / 1 frozen: the stun is drawn as ice). A dead body thaws (its death plays). */
export function frozenPhaseOf(unit: UnitRuntime): number {
  if (unit.hp <= 0) return 0;
  return (unit.spellStatus?.freezeRemaining ?? 0) > 0 && (unit.stunRemaining ?? 0) > 0 ? 1 : 0;
}
