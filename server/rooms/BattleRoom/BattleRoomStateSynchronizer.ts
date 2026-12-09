import {
  BattleRoomState,
  SpellViewState,
  TowerViewState,
  UnitViewState,
} from "../Schema/BattleRoomSchema.js";
import { BattleSession } from "../../modules/BattleSimulation/Session/BattleSession.js";
import { UnitState } from "../../modules/BattleSimulation/Session/BattleTypes.js";
import {
  chargePhaseOf,
  dashPhaseOf,
  ragePhaseOf,
  spiritLeapPhaseOf,
  stealthPhaseOf,
} from "../../modules/BattleSimulation/Abilities/AbilitySystem.js";
import {
  hiddenPhaseOf,
  infernoStageOf,
} from "../../modules/BattleSimulation/Buildings/BuildingSystems.js";
import { KingTowerRules } from "../../modules/BattleSimulation/Towers/KingTowerRules.js";
import { frozenPhaseOf } from "../../modules/BattleSimulation/Spells/SpellFreezeStatus.js";

export class BattleRoomStateSynchronizer {
  // Reusable sets to avoid GC pressure (allocated once)
  private readonly seenUnitKeys = new Set<string>();
  private readonly seenTowerKeys = new Set<string>();
  private readonly seenSpellKeys = new Set<string>();
  private readonly unitsToDelete: string[] = [];
  private readonly towersToDelete: string[] = [];
  private readonly spellsToDelete: string[] = [];

  sync(state: BattleRoomState, session: BattleSession): void {
    const sim = session.sim;
    const simTick = sim.currentTick;

    // ---- Units ----
    const unitsView = state.units;
    this.seenUnitKeys.clear();

    for (const unit of sim.units.values()) {
      const key = String(unit.id);
      this.seenUnitKeys.add(key);

      let view = unitsView.get(key);
      if (!view) {
        view = new UnitViewState();
        unitsView.set(key, view);
      }

      const path = unit.path;
      const pathLength = path?.length ?? 0;
      const currentCell = unit.segmentStartCell ?? unit.cell;
      const currentX = currentCell?.x ?? 0;
      const currentY = currentCell?.y ?? 0;

      const hasNext = pathLength > 1 && unit.pathSegmentIndex < pathLength - 1;
      const speed = unit.stats.moveSpeedCellsPerSecond ?? 0;
      const moving = hasNext && speed > 0 && unit.state === UnitState.Walking;

      let nextX = currentX;
      let nextY = currentY;
      if (moving) {
        const rawNextCell =
          unit.segmentEndCell ??
          (hasNext
            ? path![Math.min(unit.pathSegmentIndex + 1, pathLength - 1)]
            : null);
        if (rawNextCell) {
          nextX = rawNextCell.x;
          nextY = rawNextCell.y;
        }
      }

      view.id = unit.id;
      view.team = unit.team;
      view.unitId = unit.unitId;
      view.laneId = unit.laneId;
      view.cellX = currentX | 0;
      view.cellY = currentY | 0;
      view.nextCellX = nextX | 0;
      view.nextCellY = nextY | 0;
      view.moveStartTick = (moving ? unit.segmentStartTick ?? simTick : simTick) | 0;
      view.moveEndTick = (moving ? unit.segmentEndTick ?? simTick : simTick) | 0;
      view.speedCellsPerSecond = speed;

      // ALWAYS replicate the authoritative `unit.position` regardless of
      // state. The previous code anchored attacking units to the cell
      // center to mask fractional drift, which then produced a one-cell
      // teleport at every Walking ↔ Attacking transition (the snapshot
      // jumped between the center and the real fractional position).
      // The client-side separation push was the real source of the
      // "shoving" effect - keep it off (enableSeparation = false) and
      // the server stream stays smooth.
      view.posXCells = Number.isFinite(unit.position?.x)
        ? unit.position.x
        : currentX;
      view.posYCells = Number.isFinite(unit.position?.y)
        ? unit.position.y
        : currentY;
      view.facingDir = this.resolveFacingDir(nextX - currentX, nextY - currentY);
      view.hp = unit.hp;
      view.maxHp = unit.stats.maxHp;
      view.attackTick = (unit.lastAttackTick ?? 0) | 0;
      view.attackCooldownEndTick = (unit.attackCooldownEndTick ?? view.attackTick) | 0;
      view.isAttacking = unit.state === UnitState.Attacking;
      view.state = unit.state;
      view.level = Math.max(1, unit.stats.level ?? 1);

      // Windup machine snapshot - client reads phase + ticks to align the
      // attack animation with the server's hit instant.
      view.attackPhase = (unit.attackPhase ?? 0) | 0;
      view.attackPhaseStartTick = (unit.attackPhaseStartTick ?? 0) | 0;
      view.attackPhaseHitTick = (unit.attackPhaseHitTick ?? 0) | 0;
      view.attackPhaseEndTick = (unit.attackPhaseEndTick ?? 0) | 0;

      // Building lifetime - only meaningful for buildings with a finite
      // life (e.g. Cannon, Furnace, Tombstone). -1 means "no lifetime"
      // and the client renders no countdown bar.
      const lifetimeTotal = unit.stats.buildingLifetimeSeconds;
      if (lifetimeTotal !== null && lifetimeTotal !== undefined && lifetimeTotal > 0) {
        view.lifetimeTotalSeconds = lifetimeTotal;
        view.lifetimeRemainingSeconds = Math.max(
          0,
          unit.lifetimeRemaining ?? lifetimeTotal,
        );
      } else {
        view.lifetimeTotalSeconds = -1;
        view.lifetimeRemainingSeconds = -1;
      }

      // Ability phases (Abilities/*). While dashing, facingDir points at the
      // landing cell so the windup (no movement delta) already turns the body.
      view.dashPhase = dashPhaseOf(unit);
      view.spiritLeapPhase = spiritLeapPhaseOf(unit);
      view.chargePhase = chargePhaseOf(unit);
      view.stealthPhase = stealthPhaseOf(unit);
      view.ragePhase = ragePhaseOf(unit);
      // Building phases (Buildings/*).
      view.infernoStage = infernoStageOf(unit);
      view.hiddenPhase = hiddenPhaseOf(unit);
      // Spell statuses (Spells/*).
      view.frozenPhase = frozenPhaseOf(unit);
      const dashFlight = unit.abilityState?.dash;
      if (dashFlight) {
        view.facingDir = this.resolveFacingDir(
          dashFlight.toCellX - unit.position.x,
          dashFlight.toCellY - unit.position.y,
        );
      }

      if (unit.targetUnitId !== null && unit.targetUnitId !== undefined) {
        const targetUnit = sim.units.get(unit.targetUnitId);
        view.attackTargetUnitId = unit.targetUnitId;
        view.attackTargetCellX = targetUnit ? (targetUnit.cell.x | 0) : 0;
        view.attackTargetCellY = targetUnit ? (targetUnit.cell.y | 0) : 0;
      } else if (unit.targetTowerId) {
        const targetTower = sim.towers.get(unit.targetTowerId);
        view.attackTargetUnitId = -1;
        view.attackTargetCellX = targetTower ? (targetTower.config.cell.x | 0) : 0;
        view.attackTargetCellY = targetTower ? (targetTower.config.cell.y | 0) : 0;
      } else {
        view.attackTargetUnitId = -1;
        view.attackTargetCellX = 0;
        view.attackTargetCellY = 0;
      }
    }

    this.unitsToDelete.length = 0;
    for (const key of unitsView.keys()) {
      if (!this.seenUnitKeys.has(key)) {
        this.unitsToDelete.push(key);
      }
    }
    for (const key of this.unitsToDelete) {
      unitsView.delete(key);
    }

    // ---- Towers ----
    const towersView = state.towers;
    this.seenTowerKeys.clear();

    for (const tower of sim.towers.values()) {
      const key = tower.id;
      this.seenTowerKeys.add(key);

      let view = towersView.get(key);
      if (!view) {
        view = new TowerViewState();
        towersView.set(key, view);
      }

      const cfg = tower.config;
      const cellX = cfg.cell.x;
      const cellY = cfg.cell.y;

      view.id = tower.id;
      view.team = tower.team;
      view.cellX = cellX;
      view.cellY = cellY;
      view.hp = tower.hp;
      view.maxHp = cfg.maxHp;
      view.alive = tower.alive && tower.hp > 0;
      view.isKing = cfg.isKing;
      view.laneId = typeof cfg.laneId === "number" ? cfg.laneId : -1;
      view.attackTick = tower.lastAttackTick ?? 0;
      view.attackTargetCellX = tower.lastTargetCell?.x ?? cellX;
      view.attackTargetCellY = tower.lastTargetCell?.y ?? cellY;
      view.activated = KingTowerRules.isActive(tower);
    }

    this.towersToDelete.length = 0;
    for (const key of towersView.keys()) {
      if (!this.seenTowerKeys.has(key)) {
        this.towersToDelete.push(key);
      }
    }
    for (const key of this.towersToDelete) {
      towersView.delete(key);
    }

    // ---- Active Spells ----
    const spellsView = state.spells;
    this.seenSpellKeys.clear();

    for (const spell of sim.activeSpells.values()) {
      const key = String(spell.id);
      this.seenSpellKeys.add(key);

      let view = spellsView.get(key);
      if (!view) {
        view = new SpellViewState();
        spellsView.set(key, view);
      }

      view.id = spell.id;
      view.team = spell.team;
      view.spellId = spell.spellId;
      view.posX = spell.posX;
      view.posY = spell.posY;
      view.dirX = spell.dirX;
      view.dirY = spell.dirY;
      view.elapsed = spell.elapsed;
      view.duration = spell.duration;
    }

    this.spellsToDelete.length = 0;
    for (const key of spellsView.keys()) {
      if (!this.seenSpellKeys.has(key)) {
        this.spellsToDelete.push(key);
      }
    }
    for (const key of this.spellsToDelete) {
      spellsView.delete(key);
    }
  }

  private resolveFacingDir(dx: number, dy: number): number {
    const nx = Math.sign(dx);
    const ny = Math.sign(dy);

    if (nx === 0 && ny === 0) return 0;
    if (nx === 0 && ny > 0) return 1;
    if (nx === 0 && ny < 0) return 2;
    if (nx > 0 && ny === 0) return 3;
    if (nx < 0 && ny === 0) return 4;
    if (nx > 0 && ny > 0) return 5;
    if (nx > 0 && ny < 0) return 6;
    if (nx < 0 && ny < 0) return 7;
    if (nx < 0 && ny > 0) return 8;
    return 0;
  }
}
