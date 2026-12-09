// src/modules/BattleSimulation/Spells/SpellStatusState.ts

import { UnitRuntime, UnitSpellStatusState } from "../Session/BattleTypes.js";

/** Lazily creates the per-unit spell status bag (`unit.spellStatus`). */
export function spellStatusOf(unit: UnitRuntime): UnitSpellStatusState {
  if (!unit.spellStatus) unit.spellStatus = {};
  return unit.spellStatus;
}
