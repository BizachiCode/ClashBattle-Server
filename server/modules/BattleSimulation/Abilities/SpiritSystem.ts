// src/modules/BattleSimulation/Abilities/SpiritSystem.ts

import {
  AttackPhase,
  GridCoord,
  TowerRuntime,
  UnitRuntime,
  UnitSpiritRuntime,
  UnitState,
} from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityAreaQuery } from "./AbilityAreaQuery.js";
import {
  AbilityDeps,
  AbilitySystem,
  abilityStateOf,
  secondsToTicks,
} from "./AbilitySystem.js";
import { StatusEffectSystem } from "./StatusEffectSystem.js";

/**
 * @summary Spirits (Fire / Ice / Heal) - fast, fragile kamikaze units that
 * JUMP onto their target and explode.
 *
 * The instant a spirit gets within `triggerRangeCells` (or its real attack
 * range, whichever fires first) of its target it LOCKS a landing cell and
 * LEAPS:
 *  - INVULNERABLE + UNTARGETABLE for the whole hop (re-asserted every tick);
 *  - COMMITTED: `abilityMotionLock` makes targeting/movement skip it, and it
 *    never re-targets; stun cannot cancel the hop;
 *  - its position is lerped onto the landing cell over `leapSeconds`,
 *    re-aimed every tick at the triggering victim's current cell so the victim
 *    is always inside the blast (if the victim dies, the last cell stands);
 *  - on arrival it EXPLODES and self-destructs, target alive or not.
 *
 * Explosion: `damagePerHit × impactDamageMultiplier` to enemy units + towers
 * inside `aoeRadiusCells`, plus the per-type effect:
 *      Fire -> burn DoT on enemies (StatusEffectSystem).
 *      Ice  -> freeze on enemies (sim stun; an already stunned unit is not
 *             refreshed -> no permafreeze).
 *      Heal -> heal-over-time on ALLIES (still damages enemies, CR parity).
 *      None -> blast only. With `preferredTarget: BuildingOnly` this is the
 *             kamikaze troop that runs past troops and explodes on the first
 *             building / crown tower it reaches.
 *
 * The landing cell is the densest enemy cluster the blast can cover while the
 * triggering victim stays inside it. Against a tower the spirit lands on the
 * tower's nearest footprint cell (a blast centered on the spirit itself could
 * miss the tower when attackRange > aoeRadius).
 *
 * Phase slot: `beforeCombat` (after the post-movement targeting pass, BEFORE
 * combat), so a spirit in range leaps instead of starting a normal swing.
 * Replicated as `UnitViewState.spiritLeapPhase`; emits `spirit_explode`.
 */
export class SpiritSystem implements AbilitySystem {
  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
    private readonly area: AbilityAreaQuery,
    private readonly status: StatusEffectSystem,
  ) {}

  update(currentTick: number): void {
    for (const unit of this.ctx.units.values()) {
      const spirit = unit.stats.abilities?.spirit;
      if (!spirit) continue;
      if (unit.state === UnitState.Dead || unit.hp <= 0) continue;

      if (unit.abilityState?.spiritLeap) {
        this.advanceLeap(unit, spirit, currentTick);
        continue;
      }

      if (this.ctx.isUnitDeploying(unit)) continue;
      // A frozen / stunned spirit holds its jump until it can act again. Once
      // it commits, nothing stops it.
      if ((unit.stunRemaining ?? 0) > 0) continue;
      if (unit.abilityMotionLock === true) continue;

      const aim = this.resolveDetonationCenter(unit, spirit);
      if (aim) this.startLeap(unit, spirit, aim.cell, aim.victimUnitId, currentTick);
    }
  }

  /** True while the spirit is in the air (committed). */
  isLeaping(unit: UnitRuntime): boolean {
    return !!unit.abilityState?.spiritLeap;
  }

  // -------------------------------------------------------------------------

  private startLeap(
    unit: UnitRuntime,
    spirit: UnitSpiritRuntime,
    center: GridCoord,
    victimUnitId: number | null,
    currentTick: number,
  ): void {
    const from = this.ctx.getUnitQueryPosition(unit);
    const leapTicks = secondsToTicks(Math.max(0.02, spirit.leapSeconds), this.ctx.tickRate, 1);

    abilityStateOf(unit).spiritLeap = {
      startTick: currentTick,
      endTick: currentTick + leapTicks,
      fromX: from.x,
      fromY: from.y,
      toCellX: center.x,
      toCellY: center.y,
      victimUnitId,
    };

    // Leave normal combat: the leap + explosion own the unit now.
    if (unit.attackPhase !== AttackPhase.Idle) {
      this.deps.attacks.cancelOngoingSwing(unit, "target_lost");
    }
    unit.state = UnitState.Walking;
    unit.abilityMotionLock = true;
    this.assertLeapState(unit, (leapTicks + 1) / this.ctx.tickRate);
    unit.position = { x: from.x, y: from.y };
  }

  private advanceLeap(unit: UnitRuntime, spirit: UnitSpiritRuntime, currentTick: number): void {
    const leap = unit.abilityState!.spiritLeap!;
    this.assertLeapState(unit, (Math.max(0, leap.endTick - currentTick) + 1) / this.ctx.tickRate);

    // Re-aim on the live victim every in-flight tick (arrival included) so it
    // is guaranteed to be inside the blast; re-anchor the lerp origin so the
    // hop bends smoothly instead of teleporting.
    if (leap.victimUnitId != null) {
      const victim = this.ctx.getUnit(leap.victimUnitId);
      if (victim && victim.hp > 0 && victim.team !== unit.team) {
        const aim = this.bestClusterCell(unit, victim, spirit);
        if (aim.x !== leap.toCellX || aim.y !== leap.toCellY) {
          const span = Math.max(1, leap.endTick - leap.startTick);
          const t = Math.min(1, (currentTick - leap.startTick) / span);
          leap.fromX = leap.fromX + (leap.toCellX - leap.fromX) * t;
          leap.fromY = leap.fromY + (leap.toCellY - leap.fromY) * t;
          leap.toCellX = aim.x;
          leap.toCellY = aim.y;
          leap.startTick = currentTick;
        }
      }
    }

    const span = Math.max(1, leap.endTick - leap.startTick);
    const t = Math.min(1, (currentTick - leap.startTick) / span);
    unit.position = {
      x: leap.fromX + (leap.toCellX - leap.fromX) * t,
      y: leap.fromY + (leap.toCellY - leap.fromY) * t,
    };

    if (currentTick < leap.endTick) return;

    const center = { x: leap.toCellX, y: leap.toCellY };
    unit.cell = { x: center.x, y: center.y };
    unit.position = { x: center.x, y: center.y };
    this.deps.invalidateUnitSpatialIndex();
    unit.abilityState!.spiritLeap = null;
    unit.abilityMotionLock = false;
    unit.invulnerableRemaining = 0;
    unit.untargetableRemaining = 0;

    this.explode(unit, spirit, center, currentTick);
  }

  /** Re-asserts the leap invariants: i-frames for the rest of the hop and no targets. */
  private assertLeapState(unit: UnitRuntime, secondsLeft: number): void {
    unit.invulnerableRemaining = Math.max(unit.invulnerableRemaining ?? 0, secondsLeft);
    unit.untargetableRemaining = Math.max(unit.untargetableRemaining ?? 0, secondsLeft);
    unit.abilityMotionLock = true;
    unit.targetUnitId = null;
    unit.targetTowerId = null;
    unit.engageTargetUnitId = null;
    unit.engageTargetTowerId = null;
  }

  /**
   * Cell to detonate on (+ the triggering victim for the in-flight re-aim) if
   * the spirit is close enough to its current target, else null.
   *
   * Leaps when EITHER within `triggerRangeCells` (Euclidean, lets a long-leap
   * spirit jump from far) OR within the real attack range measured exactly
   * like combat does - otherwise the spirit could slip into attack range and
   * fire a normal swing before its leap check ever passed. Range is always
   * tested against the target's CONTINUOUS position (a moving target's cell
   * lags up to a full cell behind).
   */
  private resolveDetonationCenter(
    unit: UnitRuntime,
    spirit: UnitSpiritRuntime,
  ): { cell: GridCoord; victimUnitId: number | null } | null {
    const triggerSq = Math.max(0, spirit.triggerRangeCells) ** 2;

    const targetUnitId = unit.targetUnitId ?? unit.engageTargetUnitId ?? null;
    if (targetUnitId != null) {
      const target = this.ctx.getUnit(targetUnitId);
      if (target && target.hp > 0 && target.team !== unit.team) {
        if (AbilityAreaQuery.isUntargetable(target)) return null;
        const targetPos = this.ctx.getUnitQueryPosition(target);
        const inTriggerRange = this.ctx.distanceSquaredUnitToCell(unit, targetPos) <= triggerSq;
        const inAttackRange = this.ctx.isWithinAttackRange(unit, targetPos);
        if (inTriggerRange || inAttackRange) {
          return { cell: this.bestClusterCell(unit, target, spirit), victimUnitId: target.id };
        }
        return null;
      }
    }

    const targetTowerId = unit.targetTowerId ?? unit.engageTargetTowerId ?? null;
    if (targetTowerId != null) {
      const tower = this.ctx.getTower(targetTowerId);
      if (tower && tower.alive && tower.hp > 0 && tower.team !== unit.team) {
        const inTriggerRange =
          this.ctx.distanceSquaredToTowerFootprint(this.ctx.getUnitQueryPosition(unit), tower) <=
          triggerSq;
        const inAttackRange = this.ctx.isWithinAttackRangeToTower(unit, tower);
        if (inTriggerRange || inAttackRange) {
          return { cell: this.nearestFootprintCell(unit, tower), victimUnitId: null };
        }
      }
    }

    return null;
  }

  /**
   * The detonation cell that catches the MOST enemies while the triggering
   * victim stays inside the blast: candidates are the integer cells within
   * `aoeRadiusCells` of the victim's cell. Scoring uses the same blast query
   * as {@link explode} (enemy towers count 1 each). Ties: higher score, then
   * closer to the victim, then row-major scan order - deterministic.
   */
  private bestClusterCell(unit: UnitRuntime, victim: UnitRuntime, spirit: UnitSpiritRuntime): GridCoord {
    const radiusCells = Math.max(0, spirit.aoeRadiusCells);
    const fallback = { x: victim.cell.x, y: victim.cell.y };
    const reach = Math.floor(radiusCells);
    if (reach <= 0) return fallback;

    const radiusSq = radiusCells * radiusCells;
    let best = fallback;
    let bestScore = -1;
    let bestDistSq = Number.POSITIVE_INFINITY;

    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const candDistSq = dx * dx + dy * dy;
        if (candDistSq > radiusSq) continue; // the victim must stay inside the blast
        const cx = fallback.x + dx;
        const cy = fallback.y + dy;
        if (cx < 0 || cy < 0 || cx >= this.deps.mapWidth || cy >= this.deps.mapHeight) continue;

        const score = this.area.countEnemiesInBlast(unit.team, { x: cx, y: cy }, radiusCells);
        if (score > bestScore || (score === bestScore && candDistSq < bestDistSq)) {
          bestScore = score;
          bestDistSq = candDistSq;
          best = { x: cx, y: cy };
        }
      }
    }
    return best;
  }

  /** Footprint cell of `tower` closest to the spirit (the blast/leap target). */
  private nearestFootprintCell(unit: UnitRuntime, tower: TowerRuntime): GridCoord {
    const pos = this.ctx.getUnitQueryPosition(unit);
    let best: GridCoord = { x: tower.config.cell.x, y: tower.config.cell.y };
    let bestSq = Number.POSITIVE_INFINITY;
    for (const cell of this.ctx.getTowerFootprintCells(tower)) {
      const dx = cell.x - pos.x;
      const dy = cell.y - pos.y;
      const d = dx * dx + dy * dy;
      if (d < bestSq) {
        bestSq = d;
        best = { x: cell.x, y: cell.y };
      }
    }
    return best;
  }

  private explode(
    unit: UnitRuntime,
    spirit: UnitSpiritRuntime,
    center: GridCoord,
    currentTick: number,
  ): void {
    const radiusCells = Math.max(0, spirit.aoeRadiusCells);
    const burst = Math.floor(
      Math.max(0, unit.stats.damagePerHit) * Math.max(0, spirit.impactDamageMultiplier),
    );

    // Transient VFX trigger; everything below stays server-authoritative.
    this.ctx.emitEvent("spirit_explode", {
      unitRuntimeId: unit.id,
      unitId: unit.unitId,
      team: unit.team,
      cellX: center.x,
      cellY: center.y,
      effectType: spirit.effectType,
      radiusCells,
      damage: burst,
      tick: currentTick,
    });

    if (radiusCells > 0) {
      this.area.forEachEnemyUnitInBlast(unit.team, center, radiusCells, (enemy) => {
        if (burst > 0) {
          this.deps.damage.applyToUnit(enemy, burst, { attacker: unit, kind: "splash" });
        }
        if (enemy.hp <= 0) return;

        if (spirit.effectType === "Fire") {
          this.status.applyBurn(enemy, spirit.burnDps, spirit.burnDurationSeconds);
        } else if (spirit.effectType === "Ice") {
          // Anti-permafreeze: never refresh an already frozen/stunned unit.
          if (spirit.freezeDurationSeconds > 0 && (enemy.stunRemaining ?? 0) <= 0) {
            this.deps.applyStun(enemy, spirit.freezeDurationSeconds);
          }
        }
      });

      if (burst > 0) {
        this.area.forEachEnemyTowerInBlast(unit.team, center, radiusCells, (tower) => {
          this.deps.damage.applyToTower(tower, burst, { attacker: unit, kind: "splash" });
        });
      }

      if (spirit.effectType === "Heal") {
        this.area.forEachAllyUnitInBlast(unit.team, center, radiusCells, (ally) => {
          if (ally.id === unit.id) return; // the spirit dies in its own blast
          this.status.applyHeal(ally, spirit.healPerSecond, spirit.healDurationSeconds);
        });
      }
    }

    // Self-destruct: the spirit dies in its own blast (direct write, like the
    // other suicide paths - no attacker is credited).
    unit.hp = 0;
    unit.state = UnitState.Dead;
    this.ctx.markOccupancyDirty();
  }
}
