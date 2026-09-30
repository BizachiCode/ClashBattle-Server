// src/modules/BattleSimulation/Buildings/BuildingSystems.ts

import { UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import type { AttackPhaseController } from "../Combat/AttackPhaseController.js";
import { attachFootprint } from "./BuildingFootprint.js";
import { BuildingLifetimeDecay } from "./BuildingLifetimeDecay.js";
import { ElixirCollectorSystem, ElixirGrantHost } from "./ElixirCollectorSystem.js";
import { HiddenBuildingSystem } from "./HiddenBuildingSystem.js";
import { InfernoRampSystem } from "./InfernoRampSystem.js";

/** Simulation capabilities the building modules need beyond the shared context. */
export interface BuildingDeps {
  attacks: AttackPhaseController;
  mapWidth: number;
  mapHeight: number;
}

/**
 * @summary Owns every building module and exposes ONE method per simulation
 * phase slot, so BattleSimulation only carries small hooks (same pattern as
 * Abilities/AbilityRegistry):
 *
 *   spawnUnit          -> onUnitSpawned(unit)          footprint cells + centered body
 *   step():
 *     Phase 1   lifecycle (deploy + lifetime countdown)
 *               -> afterLifecycle(dt)                 lifetime HP decay
 *     Phase 3.6 (before combat)
 *               -> beforeCombat(tick)                 inferno ramp
 *     Phase 4   combat (towers + projectiles)
 *               -> afterCombat(tick)                  hidden (Tesla) phase machine
 *     Phase 5c  (after status effects)
 *               -> afterStatusEffects(tick)           elixir collector payouts
 *   applyStun          -> onStunned(unit)              inferno reset
 *   resolveAttackHitDamage -> damageMultiplier(unit)   inferno stage multiplier
 *
 * Stateless rules live next to it: BuildingFootprint (geometry, aim cell),
 * BuildingCombatRules (no-attack buildings, dead zone, LOS), and
 * BuildingPlacementRules (footprint placement, used by BattleSession).
 */
export class BuildingSystems {
  readonly decay: BuildingLifetimeDecay;
  readonly inferno: InfernoRampSystem;
  readonly hidden: HiddenBuildingSystem;
  readonly elixir: ElixirCollectorSystem;

  /**
   * Largest footprint reach (cells) of any building spawned this match. The
   * spatial index buckets a body on its ANCHOR cell, so radius queries are
   * padded by this much to still find a footprint cell that is in range while
   * its anchor is not. 0 until a multi-cell building exists (no cost).
   */
  private maxFootprintReach = 0;

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: BuildingDeps,
  ) {
    this.decay = new BuildingLifetimeDecay(ctx);
    this.inferno = new InfernoRampSystem(ctx);
    this.hidden = new HiddenBuildingSystem(ctx, deps.attacks);
    this.elixir = new ElixirCollectorSystem(ctx);
  }

  /** Injects the session's elixir bank (Elixir Collector payouts). */
  setElixirHost(host: ElixirGrantHost | null): void {
    this.elixir.setHost(host);
  }

  /** Padding (cells) for spatial radius queries, see {@link maxFootprintReach}. */
  get searchPadding(): number {
    return this.maxFootprintReach;
  }

  // -------------------------------------------------------------------------
  // Lifecycle hooks
  // -------------------------------------------------------------------------

  /** A unit was just created by BattleSimulation.spawnUnit. */
  onUnitSpawned(unit: UnitRuntime): void {
    if (!unit.stats.isBuilding || !unit.stats.buildingRules) return;
    const reach = attachFootprint(unit, this.deps.mapWidth, this.deps.mapHeight);
    if (reach > this.maxFootprintReach) this.maxFootprintReach = reach;
    // A pop-up starts underground with its guard already up: its first
    // active tick runs combat BEFORE the hidden phase machine.
    this.hidden.onSpawned(unit);
  }

  /** Phase 1 (after deploy / lifetime countdown). */
  afterLifecycle(deltaSeconds: number): void {
    this.decay.update(deltaSeconds);

    // A footprint freed by a lifetime expiry (hp written to 0 by the
    // lifecycle, no DamageResolver) must reopen the corridor now, not
    // whenever something else dirties the occupancy.
    if (this.maxFootprintReach > 0) {
      for (const unit of this.ctx.units.values()) {
        if (unit.footprintCells && unit.hp <= 0 && unit.state !== UnitState.Dead) {
          this.ctx.markOccupancyDirty();
          break;
        }
      }
    }
  }

  /** Phase 3.6 (after the post-movement targeting, before combat). */
  beforeCombat(currentTick: number): void {
    this.inferno.update(currentTick);
  }

  /** Phase 4.9 (after towers and projectiles). */
  afterCombat(currentTick: number): void {
    this.hidden.update(currentTick);
  }

  /** Phase 5c (after the status-effect decay). */
  afterStatusEffects(currentTick: number): void {
    this.elixir.update(currentTick);
  }

  // -------------------------------------------------------------------------
  // Seams for the core layers
  // -------------------------------------------------------------------------

  /** A stun / freeze just landed on `unit` (inferno charge wipe). */
  onStunned(unit: UnitRuntime): void {
    if (unit.stats.buildingRules?.inferno?.resetOnStun) this.inferno.reset(unit);
  }

  /** Multiplier on the hit `unit` lands now (inferno stage; 1 otherwise). */
  damageMultiplier(unit: UnitRuntime): number {
    return unit.stats.buildingRules?.inferno ? this.inferno.getDamageMultiplier(unit) : 1;
  }
}

/** Replicated inferno stage (UnitViewState.infernoStage): 0 = weakest / not beaming. */
export function infernoStageOf(unit: UnitRuntime): number {
  return unit.stats.buildingRules?.inferno ? unit.buildingState?.infernoStage ?? 0 : 0;
}

/** Replicated hidden phase (UnitViewState.hiddenPhase): 0 surfaced, 1 hidden, 2 rising, 3 sinking. */
export function hiddenPhaseOf(unit: UnitRuntime): number {
  return HiddenBuildingSystem.phaseOf(unit);
}
