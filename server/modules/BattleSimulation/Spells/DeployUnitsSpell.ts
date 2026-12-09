// src/modules/BattleSimulation/Spells/DeployUnitsSpell.ts

import { BattleTeam, GridCoord, UnitRuntime } from "../Session/BattleTypes.js";
import type { CastSpellParams } from "../BattleSimulation.js";
import {
  computeDeathSpawnCells,
  DEFAULT_BODY_HALF_EXTENT_CELLS,
} from "../Abilities/DeathSpawnFormation.js";
import { SpellDeployRules } from "./SpellConfigParser.js";

/** What the unit drop needs from the simulation. */
export interface DeployUnitsDeps {
  mapWidth: number;
  mapHeight: number;
  /** One area wave of the spell at its cast cell (castAreaSpell: damage, knockback, stun, freeze). */
  areaHit(params: CastSpellParams): void;
  /** Abilities/ChildUnitSpawner.spawn with a deploy delay (catalog stats, free-cell snap). */
  spawnChild(
    team: BattleTeam,
    unitId: string,
    level: number,
    cell: GridCoord,
    deployDelaySeconds: number,
  ): UnitRuntime | null;
}

/**
 * @summary UNIT DROP (castShape "DeployUnits", a flying barrel): at the impact
 * instant the spell first hits like an area spell (`stats.damage` in
 * `spell.radius`, with its knockback / stun; nothing when the damage or the
 * radius is 0), then `deploy.spawnCount` troops of `deploy.unitId` land for
 * the caster's team around the cast cell.
 *
 *  - Formation: the deterministic ring of the death spawns
 *    (Abilities/DeathSpawnFormation, one cell = 1 body: 1 = center, 2 =
 *    left/right, 3+ = evenly spaced); every cell is snapped to the nearest
 *    free walkable cell by the sim's spawnUnit (river, towers, other bodies).
 *  - Each troop is a normal deploy: `deploy.deployDelaySeconds` of Deploying
 *    (immune, no move, no attack), unit_spawned event, then it walks its lane.
 *  - Level: `deploy.unitLevel`, or the spell's own level when 0.
 *
 * Offline mirror: Offline/Spells/OfflineDeployUnitsSpell.cs.
 */
export class DeployUnitsSpell {
  private readonly warnedMissing = new Set<string>();

  constructor(private readonly deps: DeployUnitsDeps) {}

  /** Impact hit + landing. Returns the troops that landed. */
  land(params: CastSpellParams, rules: SpellDeployRules): UnitRuntime[] {
    this.deps.areaHit(params);

    if (!rules.unitId) {
      if (!this.warnedMissing.has(params.unitId)) {
        this.warnedMissing.add(params.unitId);
        console.warn(`[Spells] '${params.unitId}' is a DeployUnits spell without deploy.unitId: nothing lands.`);
      }
      return [];
    }

    const level = rules.unitLevel > 0 ? rules.unitLevel : Math.max(1, params.stats.level ?? 1);
    const cells = computeDeathSpawnCells(
      { x: params.centerCell.x, y: params.centerCell.y, halfExtent: DEFAULT_BODY_HALF_EXTENT_CELLS },
      rules.spawnCount,
      this.deps.mapWidth,
      this.deps.mapHeight,
    );

    const landed: UnitRuntime[] = [];
    for (const cell of cells) {
      const unit = this.deps.spawnChild(params.team, rules.unitId, level, cell, rules.deployDelaySeconds);
      if (unit) landed.push(unit);
    }
    return landed;
  }
}
