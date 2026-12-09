// src/modules/BattleSimulation/Combat/ProjectileSystem.ts

import {
  GridCoord,
  ProjectileRuntime,
  TowerRuntime,
  UnitRuntime,
} from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "./BattleSimulationContext.js";
import { DamageResolver } from "./DamageResolver.js";
import { ResolvedTarget } from "./CombatTypes.js";
import { DamageSource } from "./CombatFeedback.js";
import { crownTowerDamagePercentOf } from "./CrownTowerDamage.js";
import { SplashResolver } from "./SplashDamage.js";

interface ImpactEnemy {
  cell: GridCoord;
  unit?: UnitRuntime;
  tower?: TowerRuntime;
}

/**
 * @summary Owns the lifecycle of in-flight projectiles spawned by ranged
 * units (and any system that needs delayed damage tied to travel time).
 *
 * Responsibilities:
 *  - Create a projectile from an attacker + target snapshot.
 *  - Advance remaining travel time per tick.
 *  - On impact, resolve splash and route damage through {@link DamageResolver}.
 *  - Emit `projectile_spawned` / `projectile_impact` events.
 *
 * Towers may also use {@link spawnFromTower} when their attack animation
 * fires the bolt at hit time.
 */
export class ProjectileSystem {
  private readonly removalBuffer: number[] = [];
  private readonly impactEnemies: ImpactEnemy[] = [];
  private readonly splash: SplashResolver;

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly damage: DamageResolver,
  ) {
    this.splash = new SplashResolver(ctx, damage);
  }

  /** Spawns a projectile launched by a unit at the resolved target. */
  spawnFromUnit(unit: UnitRuntime, target: ResolvedTarget): void {
    const targetCell = target.cell;
    const attackerPos = this.ctx.getUnitQueryPosition(unit);
    // Aim at the victim's CONTINUOUS position (a mid-segment body sits up to
    // ~0.7 cells from its cell center). The flight re-aims every tick anyway
    // (advanceHoming) - this only seeds the initial estimate.
    const aim = this.resolveAimPoint(target.unitId ?? null, targetCell);
    const dx = attackerPos.x - aim.x;
    const dy = attackerPos.y - aim.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    // projectileSpeed is authored in CELLS per second (units.json).
    const speed =
      unit.stats.projectileSpeedCellsPerSecond > 0
        ? unit.stats.projectileSpeedCellsPerSecond
        : 1.0;
    const travelTime = Math.max(0.01, dist / speed);

    const id = this.ctx.allocateProjectileId();
    const projectile: ProjectileRuntime = {
      id,
      team: unit.team,
      damage: unit.stats.damagePerHit,
      splashRadiusCells: unit.stats.splashRadiusCells,
      targetUnitId: target.unitId ?? null,
      targetTowerId: target.towerId ?? null,
      remainingTimeSeconds: travelTime,
      targetCell: { ...targetCell },
      // Kill credit + splash air/ground gate survive the shooter's death.
      sourceUnitId: unit.id,
      sourceTargeting: unit.stats.targeting,
      // Homing flight: the bolt travels through the arena and re-aims at the
      // live target every tick, so the damage lands when it ARRIVES (like the
      // client's homing visual) and a splash lands where the victim IS - a
      // travel time frozen at launch hit the target while the visual bolt was
      // still chasing it, and splashed around the cell it had left.
      originCell: { x: attackerPos.x, y: attackerPos.y },
      currentX: attackerPos.x,
      currentY: attackerPos.y,
      speedCellsPerSecond: speed,
      // Crown tower share of the shooter (Combat/CrownTowerDamage), kept past its death.
      crownTowerDamagePercent: crownTowerDamagePercentOf(unit.stats),
    };

    this.ctx.projectiles.set(id, projectile);
    this.ctx.emitEvent("projectile_spawned", {
      projectileId: projectile.id,
      team: projectile.team,
      sourceUnitRuntimeId: unit.id,
      targetUnitId: projectile.targetUnitId,
      targetTowerId: projectile.targetTowerId,
      targetCell: { ...projectile.targetCell },
      splashRadiusCells: projectile.splashRadiusCells,
    });
  }

  /**
   * @summary Advances all projectiles by deltaSeconds, resolving any that
   * reach impact this tick.
   */
  update(deltaSeconds: number): void {
    this.removalBuffer.length = 0;

    for (const [id, proj] of this.ctx.projectiles) {
      // Homing bolt: fly toward the live target and impact on ARRIVAL. The
      // timer path only serves hand-built projectiles without flight state.
      if (
        proj.currentX != null &&
        proj.currentY != null &&
        (proj.speedCellsPerSecond ?? 0) > 0
      ) {
        if (!this.advanceHoming(proj, deltaSeconds)) continue;
      } else {
        proj.remainingTimeSeconds -= deltaSeconds;
        if (proj.remainingTimeSeconds > 0) continue;
      }

      this.handleImpact(proj);
      this.removalBuffer.push(id);
    }

    for (const id of this.removalBuffer) {
      this.ctx.projectiles.delete(id);
    }
  }

  /**
   * @summary Where a homing bolt flies toward THIS tick: the live target
   * unit's continuous position, else the frozen target cell (tower shots, or
   * a victim that died mid-flight - the bolt still lands where it was and
   * splashes there, like Clash Royale).
   */
  private resolveAimPoint(
    targetUnitId: number | null,
    fallback: GridCoord,
  ): { x: number; y: number } {
    if (targetUnitId !== null) {
      const unit = this.ctx.getUnit(targetUnitId);
      if (unit && unit.hp > 0) {
        return this.ctx.getUnitQueryPosition(unit);
      }
    }
    return fallback;
  }

  /**
   * Advances a homing bolt by one tick. Returns true when it reached its aim
   * point (impact now). The live target's cell is mirrored into `targetCell`
   * so the impact center follows the victim; `remainingTimeSeconds` stays a
   * live estimate for anything that still reads it.
   */
  private advanceHoming(proj: ProjectileRuntime, deltaSeconds: number): boolean {
    const speed = proj.speedCellsPerSecond ?? 0;
    if (proj.targetUnitId !== null) {
      const unit = this.ctx.getUnit(proj.targetUnitId);
      if (unit && unit.hp > 0) {
        proj.targetCell = { x: unit.cell.x, y: unit.cell.y };
      }
    }

    const aim = this.resolveAimPoint(proj.targetUnitId, proj.targetCell);
    const fromX = proj.currentX ?? aim.x;
    const fromY = proj.currentY ?? aim.y;
    const dx = aim.x - fromX;
    const dy = aim.y - fromY;
    const dist = Math.hypot(dx, dy);
    const step = speed * deltaSeconds;

    if (dist <= step + 1e-6) {
      proj.currentX = aim.x;
      proj.currentY = aim.y;
      proj.remainingTimeSeconds = 0;
      return true;
    }

    proj.currentX = fromX + (dx / dist) * step;
    proj.currentY = fromY + (dy / dist) * step;
    proj.remainingTimeSeconds = (dist - step) / speed;
    return false;
  }

  /** Resolves a projectile impact: gathers victims (splash) and applies damage. */
  private handleImpact(projectile: ProjectileRuntime): void {
    const enemies = this.impactEnemies;
    enemies.length = 0;

    if (projectile.targetUnitId !== null) {
      const unit = this.ctx.getUnit(projectile.targetUnitId);
      if (unit && unit.hp > 0) {
        enemies.push({ cell: unit.cell, unit });
      }
    } else if (projectile.targetTowerId !== null) {
      const tower = this.ctx.getTower(projectile.targetTowerId);
      if (tower && tower.alive && tower.hp > 0) {
        enemies.push({
          cell: this.ctx.getTowerTargetCellForAttacker(projectile.targetCell, tower),
          tower,
        });
      }
    }

    if (projectile.splashRadiusCells > 0) {
      // Splash is centered where the bolt LANDED (the homing arrival point,
      // i.e. where the victim is), not on the cell the target stood on at
      // launch. The direct target is excluded: it is already in `enemies`,
      // and adding it again applied the hit TWICE.
      const center =
        projectile.currentX != null && projectile.currentY != null
          ? { x: projectile.currentX, y: projectile.currentY }
          : projectile.targetCell;

      this.splash.forEachProjectileVictim(
        projectile.team,
        center,
        projectile.splashRadiusCells,
        projectile.sourceTargeting,
        projectile.targetUnitId,
        projectile.targetTowerId,
        (unit) => enemies.push({ cell: unit.cell, unit }),
        (tower) =>
          enemies.push({
            cell: this.ctx.getTowerTargetCellForAttacker(center, tower),
            tower,
          }),
      );
    }

    this.ctx.emitEvent("projectile_impact", {
      projectileId: projectile.id,
      team: projectile.team,
      targetUnitId: projectile.targetUnitId,
      targetTowerId: projectile.targetTowerId,
      targetCell: { ...projectile.targetCell },
      impactedUnitIds: Array.from(
        new Set(enemies.flatMap((e) => (e.unit ? [e.unit.id] : []))),
      ),
      impactedTowerIds: Array.from(
        new Set(enemies.flatMap((e) => (e.tower ? [e.tower.id] : []))),
      ),
    });

    // Every victim of a projectile (splash included) is reported as a
    // "projectile" hit: the client's death hold then waits for the shooter's
    // visual bolt, even for a splash victim it was never aimed at.
    const shooter =
      projectile.sourceUnitId != null ? this.ctx.getUnit(projectile.sourceUnitId) ?? null : null;
    const source: DamageSource = {
      attacker: shooter,
      attackerRuntimeId: projectile.sourceUnitId ?? 0,
      kind: "projectile",
      crownTowerDamagePercent: projectile.crownTowerDamagePercent,
    };

    for (const e of enemies) {
      if (e.unit) {
        this.damage.applyToUnit(e.unit, projectile.damage, source);
      } else if (e.tower) {
        this.damage.applyToTower(e.tower, projectile.damage, source);
      }
    }
  }
}
