// src/modules/BattleSimulation/Abilities/SummonSystem.ts

import { UnitRuntime, UnitState, UnitSummonRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import {
  AbilityDeps,
  AbilitySystem,
  abilityStateOf,
  secondsToTicks,
} from "./AbilitySystem.js";
import { ChildUnitSpawner } from "./ChildUnitSpawner.js";
import { computeDeathSpawnCells, deathSpawnRing } from "./DeathSpawnFormation.js";

/**
 * @summary Periodic summons - the spawner loop shared by TROOPS (Witch) and
 * spawner BUILDINGS (Graveyard / Tombstone / huts).
 *
 * This is the former BattleSession.updateBuildingSpawners loop, made
 * troop-agnostic and moved here so every periodic spawn goes through one
 * module. A unit summons when it has:
 *  - `abilities.summon` (count / interval / first interval / level /
 *    protection), for troops or buildings; or
 *  - the legacy building spawner fields (`isSpawner` + `spawnedUnitId` +
 *    `spawnInterval`), treated as a one-child wave every interval.
 *
 * Timeline (integer ticks, deterministic): the first wave comes
 * `firstIntervalSeconds` (0 = one interval) after the unit becomes active
 * (deploy finished), then one wave per `intervalSeconds`. A stunned/frozen
 * summoner PAUSES its timer (CR parity). Each wave spawns `count` children
 * in a ring around the summoner (DeathSpawnFormation) at the summoner's level
 * unless `spawnedLevel` overrides it, and emits one `unit_summon` event.
 *
 * Phase slot: `afterStatusEffects` (spawners run after status effects and
 * before the dead-unit cleanup, like the private game's step order).
 */
export class SummonSystem implements AbilitySystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
    private readonly children: ChildUnitSpawner,
  ) {}

  update(currentTick: number): void {
    // Snapshot the summoners first: waves insert new units into ctx.units and
    // a Map iterator would visit them in this same pass.
    const summoners: { unit: UnitRuntime; cfg: UnitSummonRuntime }[] = [];
    for (const unit of this.ctx.units.values()) {
      const cfg = SummonSystem.resolveConfig(unit);
      if (cfg) summoners.push({ unit, cfg });
    }

    for (const { unit, cfg } of summoners) {
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(unit)) continue;

      const state = abilityStateOf(unit);
      if (state.summonNextTick == null) {
        const first = cfg.firstIntervalSeconds > 0 ? cfg.firstIntervalSeconds : cfg.intervalSeconds;
        // The activation tick counts as the first tick of the countdown.
        state.summonNextTick = currentTick + secondsToTicks(first, this.ctx.tickRate, 1) - 1;
        state.summonWaveIndex = 0;
      }

      // Stun/freeze pauses the timer: push the deadline by the stunned tick.
      if ((unit.stunRemaining ?? 0) > 0) {
        state.summonNextTick += 1;
        continue;
      }

      if (currentTick < state.summonNextTick) continue;

      this.spawnWave(unit, cfg, state.summonWaveIndex ?? 0, currentTick);
      state.summonWaveIndex = (state.summonWaveIndex ?? 0) + 1;
      state.summonNextTick = currentTick + secondsToTicks(cfg.intervalSeconds, this.ctx.tickRate, 1);
    }
  }

  /**
   * The summon config of `unit`: its `abilities.summon` block, else the
   * legacy building spawner fields mapped to a one-child wave. Null = none.
   */
  static resolveConfig(unit: UnitRuntime): UnitSummonRuntime | null {
    const summon = unit.stats.abilities?.summon;
    if (summon && summon.spawnedUnitId && summon.count > 0) return summon;

    if (unit.stats.isSpawner && unit.stats.spawnedUnitId) {
      const interval = Math.max(0.05, unit.stats.spawnInterval ?? 6);
      return {
        spawnedUnitId: unit.stats.spawnedUnitId,
        count: 1,
        intervalSeconds: interval,
        firstIntervalSeconds: interval,
        spawnedLevel: 0,
        spawnProtectionSeconds: 0,
      };
    }
    return null;
  }

  private spawnWave(
    summoner: UnitRuntime,
    cfg: UnitSummonRuntime,
    waveIndex: number,
    currentTick: number,
  ): void {
    const level = cfg.spawnedLevel > 0 ? cfg.spawnedLevel : summoner.stats.level;
    const cells = computeDeathSpawnCells(
      deathSpawnRing(summoner),
      Math.max(1, Math.floor(cfg.count)),
      this.deps.mapWidth,
      this.deps.mapHeight,
    );

    let spawned = 0;
    for (const cell of cells) {
      const child = this.children.spawn(
        summoner.team,
        cfg.spawnedUnitId,
        level,
        cell,
        Math.max(0, cfg.spawnProtectionSeconds),
      );
      if (child) spawned++;
    }

    if (spawned > 0) {
      this.ctx.emitEvent("unit_summon", {
        unitRuntimeId: summoner.id,
        unitId: summoner.unitId,
        team: summoner.team,
        cellX: summoner.cell.x,
        cellY: summoner.cell.y,
        spawnedUnitId: cfg.spawnedUnitId,
        count: spawned,
        waveIndex,
        tick: currentTick,
      });
    }
  }
}
