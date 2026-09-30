// src/modules/BattleSimulation/Towers/KingTowerRules.ts

import { BattleTeam, TowerConfig, TowerRuntime } from "../Session/BattleTypes.js";

/**
 * @summary Options of the king-tower rules. Read from the exported
 * GameplaySettings (`kingTowerActiveFromStart`,
 * `activateKingTowerOnPrincessDamage`); both default to false = Clash Royale.
 */
export interface KingTowerRulesOptions {
  /** The king starts the match already active (special modes). */
  activeFromStart?: boolean;
  /**
   * Non-CR variant: the king ALSO wakes when one of its princess towers takes
   * damage (not only when one is destroyed).
   */
  activateOnPrincessDamage?: boolean;
}

/**
 * @summary Clash Battle king-tower activation.
 *
 *  - The king tower starts DORMANT: it neither acquires targets nor fires.
 *  - It activates the instant it takes damage from ANY source (units, spells,
 *    projectiles, abilities: every tower hit goes through
 *    DamageResolver.applyToTower), or when one of its team's princess towers
 *    is destroyed.
 *  - Once active it stays active for the rest of the match.
 *
 * Princess towers are always active. State lives in `TowerRuntime.activated`
 * (false = dormant; undefined/true = active) and is replicated as
 * `TowerViewState.activated` (schema index 12). Offline mirror:
 * `Offline/Towers/OfflineBattleSimulator.KingTower.cs`. Deterministic: pure
 * flag writes driven by simulation events.
 */
export class KingTowerRules {
  private readonly activeFromStart: boolean;
  private readonly activateOnPrincessDamage: boolean;

  constructor(
    private readonly towers: ReadonlyMap<string, TowerRuntime>,
    options: KingTowerRulesOptions = {},
  ) {
    this.activeFromStart = options.activeFromStart === true;
    this.activateOnPrincessDamage = options.activateOnPrincessDamage === true;
  }

  /** True when the tower may target and fire (princess towers always). */
  static isActive(tower: TowerRuntime): boolean {
    return tower.activated !== false;
  }

  /** Initial `activated` value of a freshly created tower runtime. */
  initialActivated(cfg: TowerConfig): boolean {
    return !cfg.isKing || this.activeFromStart;
  }

  /** Hook: `tower` just lost HP (called by DamageResolver.applyToTower). */
  onTowerDamaged(tower: TowerRuntime, prevHp: number): void {
    if (tower.hp >= prevHp) return;
    if (tower.config.isKing) {
      tower.activated = true;
      return;
    }
    if (this.activateOnPrincessDamage) this.activateKingOf(tower.team);
  }

  /** Hook: `tower` was just destroyed. A fallen princess wakes its king. */
  onTowerDestroyed(tower: TowerRuntime): void {
    if (!tower.config.isKing) this.activateKingOf(tower.team);
  }

  /** Activates the king tower of `team` (idempotent). */
  activateKingOf(team: BattleTeam): void {
    for (const tower of this.towers.values()) {
      if (tower.config.isKing && tower.team === team) tower.activated = true;
    }
  }
}
