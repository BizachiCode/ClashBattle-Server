// src/modules/BattleSimulation/Buildings/ElixirCollectorSystem.ts

import { BattleTeam, UnitBuildingState, UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";

/**
 * Seam the SESSION implements: the elixir bars live in BattleSession, the
 * simulation has no access to them. Returns the elixir actually granted
 * (capped by the owner's max elixir; 0 when the bar is full).
 */
export type ElixirGrantHost = (team: BattleTeam, amount: number) => number;

/**
 * @summary Elixir Collector: pays `amount` elixir to its owner every
 * `intervalSeconds` while alive. Config: `buildingRules.elixirCollector`.
 *
 * Timeline (integer ticks, same shape as the SummonSystem spawner loop): the
 * first payout comes `firstIntervalSeconds` (0 = one interval) after the
 * deploy ends, then one per interval. A stunned / frozen collector PAUSES its
 * timer. Each payout emits `building_elixir` on the ability channel (count =
 * elixir granted, 0 when the bar was already full so the client can still
 * show the machine working).
 *
 * Without a host (simulation-only tests, or a session that never wired one)
 * the timer still runs and the event still fires, granting 0.
 *
 * OWNS `buildingState.elixirNextTick / elixirPayoutIndex`.
 * Phase slot: after status effects (next to the summon waves).
 */
export class ElixirCollectorSystem {
  private host: ElixirGrantHost | null = null;

  constructor(private readonly ctx: BattleSimulationContext) {}

  setHost(host: ElixirGrantHost | null): void {
    this.host = host;
  }

  update(currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const cfg = unit.stats.buildingRules?.elixirCollector;
      if (!cfg) continue;
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(unit)) continue;

      const state = stateOf(unit);
      if (state.elixirNextTick == null) {
        const first = cfg.firstIntervalSeconds > 0 ? cfg.firstIntervalSeconds : cfg.intervalSeconds;
        // The activation tick counts as the first tick of the countdown.
        state.elixirNextTick = currentTick + this.ticksFor(first) - 1;
        state.elixirPayoutIndex = 0;
      }

      if ((unit.stunRemaining ?? 0) > 0) {
        state.elixirNextTick += 1; // stun / freeze pauses the timer
        continue;
      }
      if (currentTick < state.elixirNextTick) continue;

      const granted = this.host ? Math.max(0, this.host(unit.team, cfg.amount)) : 0;
      this.ctx.emitEvent("building_elixir", {
        unitRuntimeId: unit.id,
        unitId: unit.unitId,
        team: unit.team,
        cellX: unit.cell.x,
        cellY: unit.cell.y,
        count: Math.round(granted),
        damage: cfg.amount,
        waveIndex: state.elixirPayoutIndex ?? 0,
        tick: currentTick,
      });

      state.elixirPayoutIndex = (state.elixirPayoutIndex ?? 0) + 1;
      state.elixirNextTick = currentTick + this.ticksFor(cfg.intervalSeconds);
    }
  }

  private ticksFor(seconds: number): number {
    return Math.max(1, Math.ceil(Math.max(0, seconds) * this.ctx.tickRate - 1e-9));
  }
}

function stateOf(unit: UnitRuntime): UnitBuildingState {
  if (!unit.buildingState) unit.buildingState = {};
  return unit.buildingState;
}
