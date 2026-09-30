// src/modules/BattleSimulation/Targeting/AggroPullRules.ts

import { UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { ResolvedTarget } from "../Combat/CombatTypes.js";
import { TargetSelection } from "./TargetSelection.js";

/**
 * Whether the candidate target should be reached by switching the current
 * attack target (`attack`) or by re-routing toward it as an engagement
 * (`engage`).
 */
export type PullMode = "attack" | "engage";

export interface PullDecision {
  target: ResolvedTarget;
  mode: PullMode;
}

/**
 * @summary Clash Royale-style aggro pulling.
 *
 * Two scenarios where these rules fire:
 *
 *  1. PRE-FIRST-HIT PULL: a unit is committing to a structure but has NOT
 *     applied its first hit yet. If an enemy troop steps inside its aggro
 *     range, the unit must redirect to that troop. {@link findPullForStructureTarget}.
 *
 *  2. WALKING LOOKAHEAD: a unit is travelling to its objective tower.
 *     We expand its detection range slightly so it picks up troops a few
 *     tiles ahead before stepping past them. {@link findWalkingLookahead}.
 *
 * Both helpers only return troop targets (buildings/towers go through the
 * regular target-selection path). They are pure observers - the caller is
 * responsible for switching state.
 */
export class AggroPullRules {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly selection: TargetSelection,
  ) {}

  /**
   * Returns a pull decision when an attacking unit (currently aiming at a
   * structure) should switch to a troop instead, BEFORE landing its first
   * committed hit on the structure.
   *
   * Returns null when:
   *  - The unit's preferredTarget does not allow troop targeting.
   *  - No valid troop is inside attack/aggro range.
   *  - The unit is locked to a building-only role and the alternative is
   *    another structure (delegates to {@link TargetSelection}).
   */
  findPullForStructureTarget(
    unit: UnitRuntime,
    currentStructureKey: string,
  ): PullDecision | null {
    const pref = unit.stats.preferredTarget;
    if (pref !== "Any" && pref !== "BuildingOnly" && pref !== "TowerOnly") {
      return null;
    }

    if (pref !== "BuildingOnly" && pref !== "TowerOnly") {
      const troopInRange = this.selection.findBestTroopInAttackRange(unit);
      if (troopInRange) {
        return { target: troopInRange, mode: "attack" };
      }

      const troopAggroRange = Math.max(
        unit.stats.aggroRangeCells,
        this.selection.reactiveTroopAggroRange,
      );
      const troopInAggro = this.selection.findBestTroopInRadius(unit, troopAggroRange);
      if (troopInAggro) {
        return { target: troopInAggro, mode: "engage" };
      }
    }

    if (pref === "BuildingOnly" || pref === "TowerOnly") {
      const structureInRange = this.selection.findAlternativeStructureInAttackRange(
        unit,
        currentStructureKey,
      );
      if (structureInRange) {
        return { target: structureInRange, mode: "attack" };
      }

      const structureInAggro = this.selection.findAlternativeStructureInAggroRange(
        unit,
        currentStructureKey,
      );
      if (structureInAggro) {
        return { target: structureInAggro, mode: "engage" };
      }
    }

    return null;
  }

  /**
   * Returns a pull decision when a walking unit should pick a nearby troop
   * as an engagement target (e.g. mini-pekka steps past a knight that was
   * just dropped behind her).
   *
   * Uses the same reactive radius as the structure pull so the behavior is
   * symmetric: any troop the unit would have pulled toward at the tower
   * is also pulled toward during the walk.
   */
  findWalkingLookahead(unit: UnitRuntime): PullDecision | null {
    const pref = unit.stats.preferredTarget;
    if (pref === "BuildingOnly" || pref === "TowerOnly") return null;

    // 1) Troop already inside the attack box -> switch to attack on next tick.
    const troopInRange = this.selection.findBestTroopInAttackRange(unit);
    if (troopInRange) {
      return { target: troopInRange, mode: "attack" };
    }

    // 2) Troop just outside attack but inside the reactive aggro band -> engage.
    const lookaheadRadius = Math.max(
      unit.stats.aggroRangeCells,
      this.selection.reactiveTroopAggroRange,
    );
    const troopInBand = this.selection.findBestTroopInRadius(unit, lookaheadRadius);
    if (troopInBand) {
      return { target: troopInBand, mode: "engage" };
    }

    return null;
  }
}
