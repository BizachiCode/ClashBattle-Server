// src/modules/BattleSimulation/Navigation/LaneObjectiveRules.ts

/**
 * Inputs of {@link orderLaneObjectives}. Generic over the tower type so the
 * rule stays a pure, unit-testable function.
 */
export interface LaneObjectiveInput<T> {
  /** Enemy king tower when alive, else null. */
  king: T | null;
  /**
   * The enemy princess designated for the unit's lane by the painted lane
   * meta (alive or not). Null when the map has no lane meta.
   */
  lanePrincess: T | null;
  /** Whether {@link lanePrincess} is still standing. */
  lanePrincessAlive: boolean;
  /** Alive enemy princess towers, nearest first. */
  alivePrincesses: readonly T[];
  /** Squared distance from the unit to the tower's approach cell. */
  distanceSq(tower: T): number;
}

/**
 * @summary Objective order for a FRESH objective pick (spawn, lane re-pick
 * after a won fight or an expired chase, objective destroyed). The sticky
 * `objectiveTowerId` keeps a committed unit on its tower, so this order never
 * flip-flops a marching unit. Clash Battle rules:
 *
 *  1. **Lane princess alive**: the lane princess, then the other princess, then
 *     the king - EXCEPT when the king is already closer than the lane princess.
 *     A unit re-picking DEEP in enemy territory (it chased bait past the
 *     princess line) must not backtrack to a princess now BEHIND it when the
 *     king is straight ahead.
 *  2. **Lane princess destroyed**: the KING, never the opposite lane's princess
 *     (which is almost always closer in a straight line while the unit is still
 *     marching up its lane, and would send it across the arena). The opposite
 *     princess is only a last-resort fallback.
 *  3. **No lane meta**: nearest structure - the closest princess when it is
 *     strictly closer than the king, else the king.
 *
 * Returns candidates in priority order; may repeat a tower (the caller
 * de-duplicates). Deterministic: no clock, no randomness, stable order.
 */
export function orderLaneObjectives<T>(input: LaneObjectiveInput<T>): T[] {
  const { king, lanePrincess, lanePrincessAlive, alivePrincesses } = input;
  const out: T[] = [];

  if (lanePrincess && lanePrincessAlive) {
    if (king && input.distanceSq(king) < input.distanceSq(lanePrincess)) {
      out.push(king); // rule 1: no backtracking when the king is straight ahead
    }
    out.push(lanePrincess);
    for (const tower of alivePrincesses) {
      if (tower !== lanePrincess) out.push(tower);
    }
    if (king) out.push(king);
    return out;
  }

  if (lanePrincess) {
    // Rule 2: the lane's princess fell -> the king, not the other lane.
    if (king) out.push(king);
    out.push(...alivePrincesses);
    return out;
  }

  // Rule 3: no lane designation at all -> nearest structure.
  const closest = alivePrincesses.length > 0 ? alivePrincesses[0] : null;
  if (king && closest) {
    if (input.distanceSq(closest) < input.distanceSq(king)) {
      out.push(closest, king);
    } else {
      out.push(king, closest);
    }
  } else if (king) {
    out.push(king);
  }
  out.push(...alivePrincesses);
  if (king) out.push(king);
  return out;
}
