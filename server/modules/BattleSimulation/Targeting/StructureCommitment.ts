// src/modules/BattleSimulation/Targeting/StructureCommitment.ts

import { UnitRuntime } from "../Session/BattleTypes.js";

/** Minimal shape of a resolved target that may point at a structure. */
export interface StructureKeyTarget {
  unitId?: number | null;
  towerId?: string | null;
}

/** Predicate: is the unit with this runtime id a building (not a troop)? */
export type IsBuildingResolver = (unitId: number) => boolean;

/**
 * @summary Owns the "a unit locks onto a structure the moment it ACQUIRES it
 * in attack range" lifecycle (Clash Royale parity: reached range -> no aggro
 * switch, ever).
 *
 * Timeline for a unit walking up to a tower / defensive building:
 *  - **During the walk-up** the unit is *uncommitted*: the troop lookahead /
 *    {@link AggroPullRules} may still steal it toward a freshly dropped troop
 *    (gated by the "troop closer than the tower" rule), and melee units lock
 *    early at attackRange + 1 cell (the tower lock corridor).
 *  - **The instant the structure target is acquired in range**
 *    (TargetingController.commitAttack / BattleSimulation.switchAttackTarget)
 *    the structure is committed via {@link commitOnHit}. From then on the
 *    unit stays on that structure until it dies, leaves range, becomes
 *    untargetable, or the movement simulator re-picks a lane (which calls
 *    {@link clear}). Swing start merely re-asserts the same commitment.
 *
 * Keeping the key derivation in one place means the commit and pull rules can
 * never disagree on what counts as "the same structure".
 */
export const StructureCommitment = {
  /**
   * Stable identity key for a tower or a building-unit target. Returns null
   * for troop targets (troops are never "committed" as structures; a troop
   * target is kept by the regular retention rules instead).
   */
  keyFor(
    target: StructureKeyTarget | null | undefined,
    isBuilding: IsBuildingResolver,
  ): string | null {
    if (!target) return null;
    if (target.towerId != null) return `tower:${target.towerId}`;
    if (target.unitId != null && isBuilding(target.unitId)) {
      return `unit:${target.unitId}`;
    }
    return null;
  },

  /** True when the unit has already committed to `structureKey`. */
  isCommittedTo(unit: UnitRuntime, structureKey: string): boolean {
    return unit.committedStructureTargetKey === structureKey;
  },

  /**
   * Commits the unit to the structure described by `target`. No-op for troop
   * targets. Called at target ACQUISITION (commitAttack/switchAttackTarget) so
   * the aggro-pull window closes the moment the structure is reached in range;
   * re-asserted at windup start.
   */
  commitOnHit(
    unit: UnitRuntime,
    target: StructureKeyTarget | null | undefined,
    isBuilding: IsBuildingResolver,
  ): void {
    const key = this.keyFor(target, isBuilding);
    if (key) unit.committedStructureTargetKey = key;
  },

  /** Clears any structure commitment (unit left the structure / re-laned). */
  clear(unit: UnitRuntime): void {
    unit.committedStructureTargetKey = null;
  },
};
