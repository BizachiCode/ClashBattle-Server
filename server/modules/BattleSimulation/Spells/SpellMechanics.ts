// src/modules/BattleSimulation/Spells/SpellMechanics.ts

import { BattleTeam, GridCoord, UnitRuntime } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import type { DamageResolver } from "../Combat/DamageResolver.js";
import type { ActiveSpellRuntime, CastSpellParams } from "../BattleSimulation.js";
import type { RageZone } from "../Abilities/RageSystem.js";
import { UnitSpellConfig } from "../../DTOs/UnitConfigDTO.js";
import {
  isSpellMechanicShape,
  parseSpellDeploy,
  parseSpellStrike,
  parseSpellZone,
  SpellMechanicShape,
} from "./SpellConfigParser.js";
import { DeployUnitsSpell } from "./DeployUnitsSpell.js";
import { LingeringZoneSystem } from "./LingeringZoneSystem.js";
import { SpellFreezeStatus } from "./SpellFreezeStatus.js";
import { SpellPull } from "./SpellPull.js";
import { StrikeStrongestSpell } from "./StrikeStrongestSpell.js";

/** Simulation capabilities the spell modules need (closures built once by BattleSimulation). */
export interface SpellMechanicDeps {
  /** The sim's persistent spells (state.spells / replay `sp`). */
  activeSpells: Map<number, ActiveSpellRuntime>;
  allocateSpellId(): number;
  mapWidth: number;
  mapHeight: number;
  /** Grid walkability of an in-bounds cell (same map as the knockback). */
  isWalkable(cellX: number, cellY: number): boolean;
  invalidateUnitSpatialIndex(): void;
  damage: DamageResolver;
  applyStun(unit: UnitRuntime, seconds: number): void;
  /** One area wave of the spell at its cast cell (BattleSimulation.castAreaSpell). */
  areaHit(params: CastSpellParams): void;
  spawnChild(
    team: BattleTeam,
    unitId: string,
    level: number,
    cell: GridCoord,
    deployDelaySeconds: number,
  ): UnitRuntime | null;
  addRageZone(zone: RageZone): void;
  isInvulnerable(unit: UnitRuntime): boolean;
}

/** A cast waiting for its distance-scaled impact delay. */
interface PendingImpact {
  applyAtSeconds: number;
  shape: SpellMechanicShape;
  params: CastSpellParams;
}

/**
 * @summary Owns the spell mechanics added on top of the area wave and the
 * rolling Log, and exposes the few hooks BattleSimulation calls (same pattern
 * as Abilities/AbilityRegistry and Buildings/BuildingSystems):
 *
 *   castSpell            -> schedule(params, delay)      LingeringArea / StrikeStrongest /
 *                                                        DeployUnits: impact queued (true)
 *   castAreaSpell + Log  -> onSpellStun(unit, spell, s)  freeze look (stunAsFreeze)
 *   updateActiveSpells   -> ownsActiveSpell(spell)       zone entries advance here
 *   step() Phase 5a.1    -> update(tick)                 statuses reset, impacts due,
 *                                                        zones tick, freeze look decay
 *   movement / swings    -> SpellSlowStatus, SpellPull.isHeld (static readers)
 *
 * Modules: LingeringZoneSystem, StrikeStrongestSpell, DeployUnitsSpell,
 * SpellSlowStatus, SpellPull, SpellFreezeStatus; config in SpellConfigParser.
 * Every timeline is on the fixed tick and every scan in Map insertion order
 * (deterministic). Impacts use the same clock as the area waves
 * (`elapsedSeconds >= applyAtSeconds`), so a strike and a fireball cast
 * together land on the same tick. Offline mirror: Offline/Spells/.
 */
export class SpellMechanics {
  readonly pull: SpellPull;
  readonly zones: LingeringZoneSystem;
  readonly strike: StrikeStrongestSpell;
  readonly deploy: DeployUnitsSpell;

  private readonly pending: PendingImpact[] = [];

  constructor(
    private readonly ctx: BattleSimulationContext,
    deps: SpellMechanicDeps,
  ) {
    this.pull = new SpellPull(ctx, deps);
    this.zones = new LingeringZoneSystem(ctx, deps, this.pull);
    this.strike = new StrikeStrongestSpell(ctx, deps);
    this.deploy = new DeployUnitsSpell(deps);
  }

  /** Casts waiting for their impact (tests / debug). */
  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * castSpell hook. Returns false for the shapes BattleSimulation resolves
   * itself (AreaOnGround, DirectionalLine, unknown); otherwise queues the impact.
   */
  schedule(params: CastSpellParams, impactDelaySeconds: number): boolean {
    const shape = params.spellConfig?.castShape;
    if (!isSpellMechanicShape(shape)) return false;
    this.pending.push({
      applyAtSeconds: this.ctx.elapsedSeconds + Math.max(0, impactDelaySeconds),
      shape,
      params,
    });
    return true;
  }

  /** updateActiveSpells hook: true for the entries this layer advances and removes. */
  ownsActiveSpell(spell: ActiveSpellRuntime): boolean {
    return this.zones.owns(spell);
  }

  /**
   * A spell stun of `seconds` just hit `unit` (area wave or rolling Log):
   * drawn as a freeze when the spell asks for it (`stunAsFreeze`).
   */
  onSpellStun(
    unit: UnitRuntime,
    spell: Pick<UnitSpellConfig, "stunAsFreeze"> | null | undefined,
    seconds: number,
  ): void {
    if (spell?.stunAsFreeze === true) SpellFreezeStatus.mark(unit, seconds);
  }

  /**
   * Phase 5a.1 (after the active spells and the area waves of this tick):
   *  1. clears the slow / pull hold the zones set last tick (already used by
   *     this tick's movement and swings) and decays the freeze look;
   *  2. resolves the impacts that are due (zone drop, strike, unit drop);
   *  3. runs every zone (which sets the statuses again for the next tick).
   */
  update(currentTick: number): void {
    const dt = 1 / this.ctx.tickRate;
    for (const unit of this.ctx.units.values()) {
      const status = unit.spellStatus;
      if (!status) continue;
      status.slowed = false;
      status.pullHeld = false;
      SpellFreezeStatus.decay(unit, dt);
    }

    this.processImpacts();
    this.zones.update(currentTick);
  }

  // -------------------------------------------------------------------------

  private processImpacts(): void {
    if (this.pending.length === 0) return;
    // Split first, resolve after (in cast order): the queue is left alone
    // while the impacts change the world.
    const due: PendingImpact[] = [];
    let write = 0;
    for (let i = 0; i < this.pending.length; i++) {
      const impact = this.pending[i];
      if (this.ctx.elapsedSeconds >= impact.applyAtSeconds) {
        due.push(impact);
        continue;
      }
      this.pending[write++] = impact;
    }
    this.pending.length = write;
    for (const impact of due) this.resolve(impact);
  }

  private resolve(impact: PendingImpact): void {
    const { params, shape } = impact;
    const spell = params.spellConfig;
    switch (shape) {
      case "LingeringArea":
        this.zones.start(params, parseSpellZone(spell), resolveSpellRadius(params));
        break;
      case "StrikeStrongest":
        this.strike.strike(params, parseSpellStrike(spell), resolveSpellRadius(params));
        break;
      case "DeployUnits":
        this.deploy.land(params, parseSpellDeploy(spell));
        break;
    }
  }
}

/** spell.radius, else the card's splash radius, else its aggro range (same as castSpell). */
export function resolveSpellRadius(params: CastSpellParams): number {
  const spellRadius = params.spellConfig?.radius ?? 0;
  if (spellRadius > 0) return spellRadius;
  if (params.stats.splashRadiusCells > 0) return params.stats.splashRadiusCells;
  return Math.max(0, params.stats.aggroRangeCells);
}
