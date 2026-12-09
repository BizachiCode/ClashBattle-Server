// src/modules/BattleSimulation/Abilities/ChildUnitSpawner.ts

import { BattleTeam, GridCoord, UnitRuntime } from "../Session/BattleTypes.js";
import { AbilityDeps, UnitStatsResolver } from "./AbilitySystem.js";

/**
 * @summary Shared "spawn a child unit" seam for every ability that creates
 * units (death spawn, summon waves / spawner buildings).
 *
 * Stats come from the unit catalog through a resolver injected by
 * BattleSession (the simulation itself has no catalog access). Children spawn
 * with no deploy delay (they enter the fight immediately, like CR death
 * spawns) and an optional damage-immunity window (`spawnProtectionSeconds`,
 * implemented as ability i-frames: the body still walks, attacks and can be
 * targeted). `deps.spawnUnit` snaps the requested cell to the nearest free
 * walkable cell and emits `unit_spawned`.
 */
export class ChildUnitSpawner {
  private resolver: UnitStatsResolver | null = null;
  private readonly warnedMissing = new Set<string>();

  constructor(private readonly deps: AbilityDeps) {}

  setStatsResolver(resolver: UnitStatsResolver | null): void {
    this.resolver = resolver;
  }

  /**
   * @param deployDelaySeconds 0 for ability children (they fight at once);
   *   a unit-drop spell (Spells/DeployUnitsSpell) passes a real deploy delay.
   */
  spawn(
    team: BattleTeam,
    unitId: string,
    level: number,
    cell: GridCoord,
    spawnProtectionSeconds: number,
    deployDelaySeconds = 0,
  ): UnitRuntime | null {
    if (!unitId) return null;
    const stats = this.resolver ? this.resolver(unitId, Math.max(1, level)) : null;
    if (!stats) {
      if (!this.warnedMissing.has(unitId)) {
        this.warnedMissing.add(unitId);
        console.warn(
          `[Abilities] Cannot spawn child unit '${unitId}': no stats (unknown unit id or no stats resolver).`,
        );
      }
      return null;
    }

    const child = this.deps.spawnUnit({
      team,
      unitId,
      stats,
      deployDelaySeconds: Math.max(0, deployDelaySeconds),
      spawnCell: { x: cell.x | 0, y: cell.y | 0 },
    });

    if (child && spawnProtectionSeconds > 0) {
      child.invulnerableRemaining = Math.max(child.invulnerableRemaining ?? 0, spawnProtectionSeconds);
    }
    return child;
  }
}
