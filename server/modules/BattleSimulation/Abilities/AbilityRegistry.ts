// src/modules/BattleSimulation/Abilities/AbilityRegistry.ts

import { UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityAreaQuery } from "./AbilityAreaQuery.js";
import { AbilityDeps, UnitStatsResolver } from "./AbilitySystem.js";
import { ChargeSystem } from "./ChargeSystem.js";
import { ChildUnitSpawner } from "./ChildUnitSpawner.js";
import { DashSystem } from "./DashSystem.js";
import { DeathBombSystem } from "./DeathBombSystem.js";
import { DeathSpawnSystem } from "./DeathSpawnSystem.js";
import { RageSystem } from "./RageSystem.js";
import { SpawnDamageSystem } from "./SpawnDamageSystem.js";
import { SpiritSystem } from "./SpiritSystem.js";
import { StatusEffectSystem } from "./StatusEffectSystem.js";
import { StealthSystem } from "./StealthSystem.js";
import { SummonSystem } from "./SummonSystem.js";

/**
 * @summary Owns every ability module and exposes ONE method per simulation
 * phase slot, so BattleSimulation only carries small hooks:
 *
 *   step():
 *     Phase 1   updateUnitLifecycle
 *               -> abilities.afterLifecycle(tick)      spawn zap, death-bomb fuses
 *     Phase 2   targeting
 *               -> abilities.beforeMovement(tick)      rage status, dash start + flight
 *     Phase 3   movement (charge ramp runs inside the movement sim)
 *     Phase 3.5 targeting
 *               -> abilities.beforeCombat(tick)        spirit leaps
 *     Phase 4   combat (charge bonus via ctx.resolveAttackHitDamage,
 *               rage hit speed via ctx.attackSpeedMultiplier)
 *               -> abilities.afterCombat(tick)         stealth hide / reveal
 *     Phase 5b  status effects (stun decay)
 *               -> abilities.afterStatusEffects(dt, tick)  burn/heal, i-frame + cooldown
 *                                                     decay, summons / spawner buildings
 *     Phase 6   cleanup dead units
 *               -> abilities.afterCleanup()            death bombs, death spawns, rage zones
 *
 * Seams used by the core layers:
 *  - onCrowdControl(unit): stun/knockback gate (i-frames refuse CC; a dash
 *    windup and the charge ramp are interrupted).
 *  - resolveAttackHitDamage(unit): melee hit damage incl. the charge bonus.
 *  - attackSpeedMultiplier(unit): rage hit speed (swing + gap shrink).
 *  - isInvulnerable / isUntargetable: damage + target-selection guards.
 */
export class AbilityRegistry {
  readonly area: AbilityAreaQuery;
  readonly status: StatusEffectSystem;
  readonly dash: DashSystem;
  readonly charge: ChargeSystem;
  readonly spirits: SpiritSystem;
  readonly deathSpawn: DeathSpawnSystem;
  readonly deathBomb: DeathBombSystem;
  readonly spawnDamage: SpawnDamageSystem;
  readonly summon: SummonSystem;
  readonly stealth: StealthSystem;
  readonly rage: RageSystem;

  /** Child unit seam (catalog stats), shared with the unit-drop spell (Spells/DeployUnitsSpell). */
  readonly children: ChildUnitSpawner;

  /** Deaths already handled (a corpse stays in the sim for a few ticks). */
  private readonly processedDeaths = new WeakSet<UnitRuntime>();

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
  ) {
    this.area = new AbilityAreaQuery(ctx);
    this.children = new ChildUnitSpawner(deps);
    this.status = new StatusEffectSystem(ctx, deps);
    this.dash = new DashSystem(ctx, deps);
    this.charge = new ChargeSystem();
    this.spirits = new SpiritSystem(ctx, deps, this.area, this.status);
    this.deathSpawn = new DeathSpawnSystem(ctx, deps, this.children);
    this.deathBomb = new DeathBombSystem(ctx, deps, this.area);
    this.spawnDamage = new SpawnDamageSystem(ctx, deps, this.area);
    this.summon = new SummonSystem(ctx, deps, this.children);
    this.stealth = new StealthSystem(ctx);
    this.rage = new RageSystem(ctx);
  }

  /**
   * Injects the unit-catalog stats resolver (BattleSession owns the catalog).
   * Without it, death spawns and summons cannot create units (warned once).
   */
  setUnitStatsResolver(resolver: UnitStatsResolver | null): void {
    this.children.setStatsResolver(resolver);
  }

  // -------------------------------------------------------------------------
  // Phase slots
  // -------------------------------------------------------------------------

  /** Spawn hook (BattleSimulation.spawnUnit): a stealth body starts hidden. */
  onUnitSpawned(unit: UnitRuntime): void {
    if (!unit.stats.abilities) return;
    this.stealth.onSpawned(unit);
  }

  /** Phase 1 (after deploy/lifetime): deploy zaps + death-bomb fuses. */
  afterLifecycle(currentTick: number): void {
    this.spawnDamage.update(currentTick);
    this.deathBomb.update(currentTick);
  }

  /** Phase 2.9 (after targeting, before movement): rage status, then dash start + flight. */
  beforeMovement(currentTick: number): void {
    this.rage.update(currentTick);
    this.dash.update(currentTick);
  }

  /** Phase 3.6 (after the post-movement targeting, before combat): spirit leaps. */
  beforeCombat(currentTick: number): void {
    this.spirits.update(currentTick);
  }

  /** Phase 4.95 (after combat, swings of this tick started): stealth hide / reveal. */
  afterCombat(currentTick: number): void {
    this.stealth.update(currentTick);
  }

  /**
   * Phase 5b (after the sim's stun decay): DoT/HoT, i-frame + cooldown decay,
   * charge reset on stun, then the periodic summons.
   */
  afterStatusEffects(deltaSeconds: number, currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      if ((unit.invulnerableRemaining ?? 0) > 0) {
        unit.invulnerableRemaining = Math.max(0, (unit.invulnerableRemaining ?? 0) - deltaSeconds);
      }
      if ((unit.untargetableRemaining ?? 0) > 0) {
        unit.untargetableRemaining = Math.max(0, (unit.untargetableRemaining ?? 0) - deltaSeconds);
      }
      if (!unit.abilityState) continue;
      this.dash.decayTimers(unit, deltaSeconds);
      if ((unit.stunRemaining ?? 0) > 0) this.charge.reset(unit);
    }

    this.status.update(deltaSeconds);
    this.summon.update(currentTick);
  }

  /**
   * Phase 6 (after the dead-unit cleanup): every unit that died since the
   * last call drops its death bomb, death-spawns its children and drops its
   * rage zone, exactly once, in Map insertion order.
   */
  afterCleanup(): void {
    let dead: UnitRuntime[] | null = null;
    for (const unit of this.ctx.units.values()) {
      if (unit.hp > 0 && unit.state !== UnitState.Dead) continue;
      if (this.processedDeaths.has(unit)) continue;
      this.processedDeaths.add(unit);
      if (!unit.stats.abilities) continue;
      (dead ??= []).push(unit);
    }
    if (!dead) return;

    // Spawning inserts into ctx.units, so it runs after the scan above.
    for (const unit of dead) {
      unit.abilityMotionLock = false;
      this.deathBomb.onUnitDied(unit);
      this.deathSpawn.onUnitDied(unit);
      this.rage.onUnitDied(unit);
    }
  }

  // -------------------------------------------------------------------------
  // Seams for the core layers
  // -------------------------------------------------------------------------

  /**
   * Stun / knockback gate. Returns false when the unit is immune (ability
   * i-frames, or a committed spirit leap); otherwise interrupts what CC
   * interrupts (dash windup, charge ramp) and returns true.
   */
  onCrowdControl(unit: UnitRuntime): boolean {
    if (AbilityAreaQuery.isInvulnerable(unit)) return false;
    if (this.spirits.isLeaping(unit)) return false;
    this.dash.interrupt(unit);
    this.charge.reset(unit);
    return true;
  }

  /**
   * Damage of a melee hit landing now. Consumes the charge (any hit resets
   * the ramp) and returns the boosted damage when a charge was armed.
   */
  resolveAttackHitDamage(unit: UnitRuntime): number {
    return this.charge.consumeHitDamage(unit, (damage) => {
      this.ctx.emitEvent("unit_charge_hit", {
        unitRuntimeId: unit.id,
        unitId: unit.unitId,
        team: unit.team,
        targetUnitId: unit.attackLockedTargetUnitId ?? -1,
        cellX: unit.attackLockedTargetCell?.x ?? unit.cell.x,
        cellY: unit.attackLockedTargetCell?.y ?? unit.cell.y,
        damage,
        tick: this.ctx.currentTick,
      });
    });
  }

  /** Hit-speed multiplier of `unit` right now (rage; 1 = normal). */
  attackSpeedMultiplier(unit: UnitRuntime): number {
    return RageSystem.attackSpeedMultiplierOf(unit);
  }

  isInvulnerable(unit: UnitRuntime): boolean {
    return AbilityAreaQuery.isInvulnerable(unit);
  }

  isUntargetable(unit: UnitRuntime): boolean {
    return AbilityAreaQuery.isUntargetable(unit);
  }
}
