// src/modules/BattleSimulation/Abilities/DeathBombSystem.ts

import { BattleTeam, GridCoord, UnitRuntime } from "../Session/BattleTypes.js";
import { BattleSimulationContext } from "../Combat/BattleSimulationContext.js";
import { AbilityAreaQuery } from "./AbilityAreaQuery.js";
import { AbilityDeps, AbilitySystem, secondsToTicks } from "./AbilitySystem.js";

/**
 * One bomb waiting on the ground. Fully detached from the dead carrier - the
 * corpse is removed by cleanup while the bomb keeps ticking. Damage is
 * precomputed at death so the blast scales with the carrier's per-level
 * damagePerHit even after its runtime is gone.
 */
interface PendingDeathBomb {
  explodeTick: number;
  cell: GridCoord;
  team: BattleTeam;
  damage: number;
  radiusCells: number;
  knockbackCells: number;
  /** Carrier identity, echoed into the explode event for the client prop lookup. */
  sourceRuntimeId: number;
  sourceUnitId: string;
}

/**
 * @summary Death bomb (Balloon / Giant Skeleton) - the unit drops a delayed
 * bomb when it dies: even a successfully defended unit punishes the defense.
 *
 * On the real death (`AbilityRegistry.afterCleanup`) a bomb is armed on the
 * death cell (`death_bomb_drop`, carries the fuse for the client telegraph);
 * after `delaySeconds` it explodes (`death_bomb_explode`) dealing
 * `damagePerHit × damageMultiplier` to enemy units + towers inside
 * `radiusCells`, with an optional knockback on surviving units.
 *
 * Deterministic: integer-tick fuses, insertion-ordered pending list, shared
 * blast queries ({@link AbilityAreaQuery}). Phase slot for the fuses:
 * `afterLifecycle` (start of the tick, before targeting). A 0 s delay explodes
 * on the next tick (instant death damage).
 */
export class DeathBombSystem implements AbilitySystem {
  private readonly pending: PendingDeathBomb[] = [];

  constructor(
    private readonly ctx: BattleSimulationContext,
    private readonly deps: AbilityDeps,
    private readonly area: AbilityAreaQuery,
  ) {}

  /** Arms the bomb the tick `unit` actually dies. */
  onUnitDied(unit: UnitRuntime): void {
    const bomb = unit.stats.abilities?.deathBomb;
    if (!bomb) return;

    const delaySeconds = Math.max(0, bomb.delaySeconds);
    const fuseTicks = secondsToTicks(delaySeconds, this.ctx.tickRate, 1);
    const cell = { x: unit.cell.x, y: unit.cell.y };
    const radiusCells = Math.max(0, bomb.radiusCells);

    this.pending.push({
      explodeTick: this.ctx.currentTick + fuseTicks,
      cell,
      team: unit.team,
      damage: Math.floor(Math.max(0, unit.stats.damagePerHit) * Math.max(0, bomb.damageMultiplier)),
      radiusCells,
      knockbackCells: Math.max(0, bomb.knockbackCells),
      sourceRuntimeId: unit.id,
      sourceUnitId: unit.unitId,
    });

    this.ctx.emitEvent("death_bomb_drop", {
      unitRuntimeId: unit.id,
      unitId: unit.unitId,
      team: unit.team,
      cellX: cell.x,
      cellY: cell.y,
      delaySeconds: fuseTicks / this.ctx.tickRate,
      radiusCells,
      tick: this.ctx.currentTick,
    });
  }

  /** Explodes every bomb whose fuse elapsed (in drop order). */
  update(currentTick: number): void {
    if (this.pending.length === 0) return;

    let write = 0;
    for (let i = 0; i < this.pending.length; i++) {
      const bomb = this.pending[i];
      if (currentTick >= bomb.explodeTick) {
        this.explode(bomb, currentTick);
        continue;
      }
      this.pending[write++] = bomb;
    }
    this.pending.length = write;
  }

  private explode(bomb: PendingDeathBomb, currentTick: number): void {
    const { cell: center, radiusCells } = bomb;

    // Transient VFX trigger - the damage/knockback below stay authoritative.
    this.ctx.emitEvent("death_bomb_explode", {
      unitRuntimeId: bomb.sourceRuntimeId,
      unitId: bomb.sourceUnitId,
      team: bomb.team,
      cellX: center.x,
      cellY: center.y,
      radiusCells,
      damage: bomb.damage,
      tick: currentTick,
    });

    if (radiusCells <= 0) return;
    if (bomb.damage <= 0 && bomb.knockbackCells <= 0) return;

    this.area.forEachEnemyUnitInBlast(bomb.team, center, radiusCells, (enemy) => {
      // The carrier is dead: no attacker to credit (cause "other").
      if (bomb.damage > 0) this.deps.damage.applyToUnit(enemy, bomb.damage, { kind: "other" });

      if (bomb.knockbackCells > 0 && enemy.hp > 0) {
        // Push AWAY from the blast; exact overlap falls back to +y (deterministic).
        const pos = this.ctx.getUnitQueryPosition(enemy);
        const dx = pos.x - center.x;
        const dy = pos.y - center.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-4) {
          this.deps.applyKnockback(enemy, dx / len, dy / len, bomb.knockbackCells);
        } else {
          this.deps.applyKnockback(enemy, 0, 1, bomb.knockbackCells);
        }
      }
    });

    if (bomb.damage > 0) {
      this.area.forEachEnemyTowerInBlast(bomb.team, center, radiusCells, (tower) => {
        this.deps.damage.applyToTower(tower, bomb.damage, { kind: "other" });
      });
    }
  }
}
