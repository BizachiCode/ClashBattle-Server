// src/modules/BattleSimulation/Spells/StrikeStrongestSpell.ts

import { TowerRuntime, UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import type { DamageResolver } from "../Combat/DamageResolver.js";
import type { CastSpellParams } from "../BattleSimulation.js";
import { SpellTargetRules } from "../Combat/SpellTargetRules.js";
import { crownTowerDamagePercentOf } from "../Combat/CrownTowerDamage.js";
import { SpellStrikeRules } from "./SpellConfigParser.js";
import { SpellFreezeStatus } from "./SpellFreezeStatus.js";

/** What the strike needs from the simulation besides the shared context. */
export interface StrikeStrongestDeps {
  damage: DamageResolver;
  applyStun(unit: UnitRuntime, seconds: number): void;
  isInvulnerable(unit: UnitRuntime): boolean;
}

interface StrikeCandidate {
  unit: UnitRuntime | null;
  tower: TowerRuntime | null;
  hp: number;
  distSq: number;
  /** Scan order (units in Map order, then towers): the last tie-break. */
  order: number;
}

/**
 * @summary STRONGEST-TARGET STRIKE (castShape "StrikeStrongest"): at the
 * impact instant, the `strike.maxTargets` enemies with the highest CURRENT HP
 * inside `spell.radius` each take the full spell damage (stats.damagePerHit).
 *
 *  - Candidates follow `spellTargets`: troops, buildings and crown towers
 *    (towers by their nearest footprint cell, units by their position).
 *    Deploying units and units under ability i-frames are skipped (the hit
 *    would be wasted on them).
 *  - Order: HP high to low, then closer to the center, then scan order, so
 *    both backends strike the same bodies.
 *  - Crown towers take the card's `crownTowerDamagePercent`; units also get
 *    the spell stun (`stunSeconds`, drawn as a freeze with `stunAsFreeze`).
 *  - One `spell_strike` event per struck target (ability event channel), so
 *    the client draws one bolt per target, live and in replays.
 *
 * Offline mirror: Offline/Spells/OfflineStrikeStrongestSpell.cs.
 */
export class StrikeStrongestSpell {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: StrikeStrongestDeps,
  ) {}

  /** Strikes now. Returns how many targets were hit. */
  strike(params: CastSpellParams, rules: SpellStrikeRules, radius: number): number {
    const damage = params.stats.damagePerHit;
    if (!(radius > 0) || !(damage > 0)) return 0;

    const spell = params.spellConfig;
    const filter = spell?.spellTargets ?? "All";
    const center = params.centerCell;
    const radiusSq = radius * radius;
    const candidates: StrikeCandidate[] = [];

    for (const unit of this.ctx.units.values()) {
      if (unit.team === params.team || unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(unit) || this.deps.isInvulnerable(unit)) continue;
      if (!SpellTargetRules.unitMatches(unit, filter)) continue;
      const pos = this.ctx.getUnitQueryPosition(unit);
      const dx = pos.x - center.x;
      const dy = pos.y - center.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > radiusSq) continue;
      candidates.push({ unit, tower: null, hp: unit.hp, distSq, order: candidates.length });
    }

    if (SpellTargetRules.hitsTowers(filter)) {
      for (const tower of this.ctx.towers.values()) {
        if (tower.team === params.team || !tower.alive || tower.hp <= 0) continue;
        const distSq = this.ctx.distanceSquaredToTowerFootprint(center, tower);
        if (distSq > radiusSq) continue;
        candidates.push({ unit: null, tower, hp: tower.hp, distSq, order: candidates.length });
      }
    }

    if (candidates.length === 0) return 0;
    candidates.sort((a, b) => b.hp - a.hp || a.distSq - b.distSq || a.order - b.order);
    const struck = candidates.slice(0, Math.max(1, rules.maxTargets));

    const stunSeconds = spell?.stunSeconds ?? 0;
    const crownTowerDamagePercent = crownTowerDamagePercentOf(params.stats);

    struck.forEach((target, index) => {
      const unit = target.unit;
      const tower = target.tower;
      const cell = unit
        ? { x: Math.floor(unit.position.x + 0.5), y: Math.floor(unit.position.y + 0.5) }
        : { x: tower!.config.cell.x, y: tower!.config.cell.y };

      this.ctx.emitEvent("spell_strike", {
        unitRuntimeId: 0,
        unitId: params.unitId,
        team: params.team,
        cellX: cell.x,
        cellY: cell.y,
        targetUnitId: unit ? unit.id : -1,
        radiusCells: radius,
        damage,
        count: struck.length,
        waveIndex: index,
        tick: this.ctx.currentTick,
      });

      if (unit) {
        this.deps.damage.applyToUnit(unit, damage, { kind: "spell" });
        if (stunSeconds > 0 && unit.hp > 0) {
          this.deps.applyStun(unit, stunSeconds);
          if (spell?.stunAsFreeze === true) SpellFreezeStatus.mark(unit, stunSeconds);
        }
      } else if (tower) {
        this.deps.damage.applyToTower(tower, damage, { kind: "spell", crownTowerDamagePercent });
      }
    });

    return struck.length;
  }
}
