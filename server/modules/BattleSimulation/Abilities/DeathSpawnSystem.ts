// src/modules/BattleSimulation/Abilities/DeathSpawnSystem.ts

import { UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityDeps } from "./AbilitySystem.js";
import { ChildUnitSpawner } from "./ChildUnitSpawner.js";
import { computeDeathSpawnCells, deathSpawnRing } from "./DeathSpawnFormation.js";

/**
 * @summary Death spawn - units that appear when this unit dies (Golem ->
 * Golemites, Tombstone -> Skeletons, Barbarian Hut -> Barbarians).
 *
 * Archetype-agnostic: troops AND buildings (a building dying by damage or by
 * lifetime expiry goes through the same cleanup). Children are placed in a
 * ring around the body ({@link DeathSpawnFormation}), at the dying unit's
 * level unless `spawnedLevel` overrides it, with no deploy delay and optional
 * spawn protection.
 *
 * Trigger: `AbilityRegistry.afterCleanup` with the units that died this tick
 * (BattleSimulation.cleanupDeadUnits marks each death exactly once, so a unit
 * can never death-spawn twice). Emits `unit_death_spawn` for the client.
 */
export class DeathSpawnSystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
    private readonly children: ChildUnitSpawner,
  ) {}

  onUnitDied(unit: UnitRuntime): void {
    const cfg = unit.stats.abilities?.deathSpawn;
    if (!cfg || !cfg.spawnedUnitId) return;
    const count = Math.max(0, Math.floor(cfg.count));
    if (count <= 0) return;

    const level = cfg.spawnedLevel > 0 ? cfg.spawnedLevel : unit.stats.level;
    const cells = computeDeathSpawnCells(
      deathSpawnRing(unit),
      count,
      this.deps.mapWidth,
      this.deps.mapHeight,
    );

    let spawned = 0;
    for (const cell of cells) {
      const child = this.children.spawn(
        unit.team,
        cfg.spawnedUnitId,
        level,
        cell,
        Math.max(0, cfg.spawnProtectionSeconds),
      );
      if (child) spawned++;
    }

    if (spawned > 0) {
      this.ctx.emitEvent("unit_death_spawn", {
        unitRuntimeId: unit.id,
        unitId: unit.unitId,
        team: unit.team,
        cellX: unit.cell.x,
        cellY: unit.cell.y,
        spawnedUnitId: cfg.spawnedUnitId,
        count: spawned,
        tick: this.ctx.currentTick,
      });
    }
  }
}
