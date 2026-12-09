// src/modules/BattleSimulation/Spells/LingeringZoneSystem.ts

import { BattleTeam, UnitRuntime, UnitState } from "../Session/BattleTypes.js";
import type { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import type { DamageResolver } from "../Combat/DamageResolver.js";
import type { ActiveSpellRuntime, CastSpellParams } from "../BattleSimulation.js";
import type { RageZone } from "../Abilities/RageSystem.js";
import { SpellTargetRules } from "../Combat/SpellTargetRules.js";
import { crownTowerDamagePercentOf } from "../Combat/CrownTowerDamage.js";
import { secondsToTicks } from "../Abilities/AbilitySystem.js";
import { SpellZoneRules } from "./SpellConfigParser.js";
import { SpellSlowStatus } from "./SpellSlowStatus.js";
import { SpellPull } from "./SpellPull.js";

/** What the zones need from the simulation besides the shared context. */
export interface LingeringZoneDeps {
  /** The sim's persistent spells (replicated as state.spells, recorded as `sp` in replays). */
  activeSpells: Map<number, ActiveSpellRuntime>;
  allocateSpellId(): number;
  damage: DamageResolver;
  /** Abilities/RageSystem.addZone (allied rage). */
  addRageZone(zone: RageZone): void;
  isInvulnerable(unit: UnitRuntime): boolean;
}

/** One zone on the ground. */
interface LingeringZone {
  /** The replicated entry (owned here: the generic active-spell loop skips it). */
  runtime: ActiveSpellRuntime;
  team: BattleTeam;
  x: number;
  y: number;
  radius: number;
  filter: string;
  crownTowerDamagePercent: number;
  rules: SpellZoneRules;
  /** First effect tick (the landing tick). */
  startTick: number;
  /** First tick WITHOUT effects: the zone works on [startTick, endTick). */
  endTick: number;
  nextPulseTick: number;
  pulseTicks: number;
  damagePerPulse: number;
}

/** castShape of the replicated entry. */
export const LINGERING_AREA_SHAPE = "LingeringArea";

/**
 * @summary LINGERING ZONE (castShape "LingeringArea"): a circle of
 * `spell.radius` that stays `spell.duration` seconds on the cast cell after the
 * impact delay. Every block of `spell.zone` is optional and they combine:
 *
 *  - damage: `damagePerSecond`, dealt in pulses every `damageIntervalSeconds`
 *    (the first pulse on the landing tick) to enemies passing `spellTargets`,
 *    crown towers included when the filter allows them, scaled by the card's
 *    `crownTowerDamagePercent`. Pulses keep the combat_hit stream small.
 *  - slow: `slowMoveSpeedMultiplier` / `slowAttackSpeedMultiplier` on enemies
 *    inside (SpellSlowStatus; buildings only get the attack part).
 *  - pull: `pullCellsPerSecond` toward the center (SpellPull; troops only).
 *  - rage: allied troops inside, through a RageSystem zone with the same
 *    window (strongest rage wins, troops only, `rageLingerSeconds` linger).
 *  - heal: `healPerSecond` on allied troops inside, every tick, up to max HP.
 *
 * Deploying units are ignored, enemies under ability i-frames too. The zone is an
 * ActiveSpellRuntime in `sim.activeSpells` for its whole life, so it reaches
 * the client as a SpellViewState (persistent VFX) and the replays through the
 * `sp` frames. Integer-tick timeline: exactly secondsToTicks(duration) effect
 * ticks. Offline mirror: Offline/Spells/OfflineLingeringZoneSpell.cs.
 */
export class LingeringZoneSystem {
  private readonly zones: LingeringZone[] = [];

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: LingeringZoneDeps,
    private readonly pull: SpellPull,
  ) {}

  /** Zones on the ground (tests / debug). */
  get activeCount(): number {
    return this.zones.length;
  }

  /** Drops a zone on the cast cell; its first effects run in the same tick ({@link update}). */
  start(params: CastSpellParams, rules: SpellZoneRules, radius: number): void {
    if (!(radius > 0)) return;

    const rate = this.ctx.tickRate;
    const spell = params.spellConfig;
    const durationTicks = secondsToTicks(spell?.duration ?? 0, rate, 1);
    const pulseTicks = secondsToTicks(rules.damageIntervalSeconds, rate, 1);
    const startTick = this.ctx.currentTick;
    const id = this.deps.allocateSpellId();

    const runtime: ActiveSpellRuntime = {
      id,
      team: params.team,
      spellId: params.unitId,
      castShape: LINGERING_AREA_SHAPE,
      posX: params.centerCell.x,
      posY: params.centerCell.y,
      dirX: 0,
      dirY: 0,
      speed: 0,
      duration: durationTicks / rate,
      elapsed: 0,
      damage: 0,
      radius,
      lineLength: 0,
      lineWidth: 0,
      knockbackCells: 0,
      knockbackHpThreshold: 0,
      spellTargets: spell?.spellTargets ?? "All",
      stunSeconds: 0,
      hitUnitIds: new Set(),
      hitTowerIds: new Set(),
      distanceTraveled: 0,
    };
    this.deps.activeSpells.set(id, runtime);

    const zone: LingeringZone = {
      runtime,
      team: params.team,
      x: params.centerCell.x,
      y: params.centerCell.y,
      radius,
      filter: spell?.spellTargets ?? "All",
      crownTowerDamagePercent: crownTowerDamagePercentOf(params.stats),
      rules,
      startTick,
      endTick: startTick + durationTicks,
      nextPulseTick: startTick,
      pulseTicks,
      damagePerPulse: (rules.damagePerSecond * pulseTicks) / rate,
    };
    this.zones.push(zone);

    // Allied rage: the zones of this tick act on the moves of the next one,
    // so the RageSystem zone (inclusive end) covers ticks startTick+1..endTick.
    if (rules.rageMoveSpeedMultiplier > 1 || rules.rageAttackSpeedMultiplier > 1) {
      this.deps.addRageZone({
        team: params.team,
        x: zone.x,
        y: zone.y,
        radiusCells: radius,
        endTick: zone.endTick,
        moveSpeedMultiplier: rules.rageMoveSpeedMultiplier,
        attackSpeedMultiplier: rules.rageAttackSpeedMultiplier,
        lingerSeconds: rules.rageLingerSeconds,
      });
    }
  }

  /** True when `spell` is a zone entry owned here. */
  owns(spell: ActiveSpellRuntime): boolean {
    return spell.castShape === LINGERING_AREA_SHAPE;
  }

  /** Expires finished zones, then runs one tick of every live zone (creation order). */
  update(currentTick: number): void {
    const rate = this.ctx.tickRate;
    let write = 0;
    for (let i = 0; i < this.zones.length; i++) {
      const zone = this.zones[i];
      if (currentTick >= zone.endTick) {
        this.deps.activeSpells.delete(zone.runtime.id);
        continue;
      }
      zone.runtime.elapsed = (currentTick - zone.startTick) / rate;
      this.tickZone(zone, currentTick);
      this.zones[write++] = zone;
    }
    this.zones.length = write;
  }

  // -------------------------------------------------------------------------

  private tickZone(zone: LingeringZone, currentTick: number): void {
    const rules = zone.rules;
    const dt = 1 / this.ctx.tickRate;
    const radiusSq = zone.radius * zone.radius;

    const pulse = zone.damagePerPulse > 0 && currentTick >= zone.nextPulseTick;
    if (pulse) zone.nextPulseTick += zone.pulseTicks;
    const slow = rules.slowMoveSpeedMultiplier < 1 || rules.slowAttackSpeedMultiplier < 1;
    const pullStep = rules.pullCellsPerSecond * dt;

    for (const unit of this.ctx.units.values()) {
      if (unit.hp <= 0 || unit.state === UnitState.Dead) continue;
      if (this.ctx.isUnitDeploying(unit)) continue;
      const pos = this.ctx.getUnitQueryPosition(unit);
      const dx = pos.x - zone.x;
      const dy = pos.y - zone.y;
      if (dx * dx + dy * dy > radiusSq) continue;

      if (unit.team === zone.team) {
        // Allies: heal troops (the rage runs through RageSystem).
        if (rules.healPerSecond > 0 && !unit.stats.isBuilding) {
          unit.hp = Math.min(unit.stats.maxHp, unit.hp + rules.healPerSecond * dt);
        }
        continue;
      }

      // Enemies: i-frames make a unit immune to the damage AND the statuses.
      if (this.deps.isInvulnerable(unit) || !SpellTargetRules.unitMatches(unit, zone.filter)) continue;
      if (pulse) {
        this.deps.damage.applyToUnit(unit, zone.damagePerPulse, { kind: "spell" });
        if (unit.hp <= 0) continue;
      }
      if (slow) {
        SpellSlowStatus.offer(unit, rules.slowMoveSpeedMultiplier, rules.slowAttackSpeedMultiplier);
      }
      if (pullStep > 0) {
        this.pull.pullToward(unit, zone.x, zone.y, pullStep);
      }
    }

    if (!pulse || !SpellTargetRules.hitsTowers(zone.filter)) return;
    for (const tower of this.ctx.towers.values()) {
      if (tower.team === zone.team || !tower.alive || tower.hp <= 0) continue;
      if (this.ctx.distanceSquaredToTowerFootprint(zone, tower) > radiusSq) continue;
      this.deps.damage.applyToTower(tower, zone.damagePerPulse, {
        kind: "spell",
        crownTowerDamagePercent: zone.crownTowerDamagePercent,
      });
    }
  }
}
