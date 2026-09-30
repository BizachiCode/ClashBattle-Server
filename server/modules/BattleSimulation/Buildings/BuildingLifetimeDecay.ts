// src/modules/BattleSimulation/Buildings/BuildingLifetimeDecay.ts

import { UnitState } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";

/**
 * @summary Clash Battle lifetime DECAY: a building with a lifetime loses its
 * HP linearly (maxHp spread over `buildingLifetimeSeconds`) instead of popping
 * out of existence at full health. The existing lifetime countdown
 * (BattleSimulation.updateUnitLifecycle) stays the hard floor that ends it
 * exactly on time.
 *
 * Opt-in per card: `buildingRules.decayHpOverLifetime` (UnitData
 * building.decayHpOverLifetime).
 *
 * The drain is written straight to `hp`, NOT through the DamageResolver:
 *  - it is not an attacker's hit, so it must not reach the "combat_hits"
 *    channel (the client flashes hit feedback per combat hit); the HP still
 *    replicates through the snapshot and the client shows it as decay;
 *  - it must reach a hidden (Tesla) body, which is immune to every damage
 *    source - otherwise an underground pop-up would never expire;
 *  - a decay death is reported by unit_died with cause "other" (no killer).
 * Deploying bodies do not decay (the lifetime floor still ends them on time).
 *
 * Phase slot: right after the lifecycle (deploy + lifetime countdown).
 * Determinism: fixed-step `deltaSeconds`, Map insertion order.
 */
export class BuildingLifetimeDecay {
  constructor(private readonly ctx: BattleSimulationContext) {}

  update(deltaSeconds: number): void {
    if (deltaSeconds <= 0) return;

    for (const unit of this.ctx.units.values()) {
      if (unit.stats.buildingRules?.decayHpOverLifetime !== true) continue;
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(unit)) continue;

      const lifetime = unit.stats.buildingLifetimeSeconds ?? 0;
      if (!(lifetime > 0)) continue;

      const drain = (Math.max(1, unit.stats.maxHp) / lifetime) * deltaSeconds;
      unit.hp = Math.max(0, unit.hp - drain);
      if (unit.hp <= 0) {
        // Dead cleanup + occupancy rebuild pick it up this tick.
        this.ctx.markOccupancyDirty();
      }
    }
  }
}
