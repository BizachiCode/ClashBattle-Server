// src/modules/BattleSimulation/Towers/CrownRules.ts

import { BattleTeam } from "../Session/BattleTypes.js";

/** Minimal tower shape the crown count needs. */
export interface CrownTower {
  team: BattleTeam;
  hp: number;
  alive: boolean;
  config: { isKing?: boolean };
}

/**
 * Crowns per team, plus the RAW destroyed-tower breakdown. The raw fields feed
 * the trophy rules (princessTowersDestroyed / kingTowerDestroyed), the crown
 * values feed the HUD, the result flow and the settlement.
 */
export interface CrownSnapshot {
  player1Crowns: number;
  player2Crowns: number;
  player1EnemyPrincessDestroyed: number;
  player2EnemyPrincessDestroyed: number;
  player1EnemyKingDestroyed: boolean;
  player2EnemyKingDestroyed: boolean;
}

/**
 * @summary Clash Battle crown rule: every destroyed princess tower is 1 crown;
 * destroying the KING tower is the maximum result, 3 crowns, no matter how
 * many princess towers fell before (king alone = 3, princess + king = 3).
 *
 * Single source for BattleSession (result flow, sudden death, timeout
 * tiebreak, trophies) and BattleRoom (replicated `player.crowns`). Mirrors:
 * offline `OfflineBattleSimulator.KingTower.cs` and client `CrownRules.cs`.
 */
export const CrownRules = {
  /** Crowns awarded for destroying the enemy king tower. */
  KING_TOWER_CROWNS: 3,

  /** Crowns for a destroyed-tower breakdown. */
  crownsFor(princessDestroyed: number, kingDestroyed: boolean): number {
    return kingDestroyed ? CrownRules.KING_TOWER_CROWNS : Math.max(0, princessDestroyed | 0);
  },

  /** Crown snapshot of the current tower registry. */
  snapshot(towers: Iterable<CrownTower>): CrownSnapshot {
    const s: CrownSnapshot = {
      player1Crowns: 0,
      player2Crowns: 0,
      player1EnemyPrincessDestroyed: 0,
      player2EnemyPrincessDestroyed: 0,
      player1EnemyKingDestroyed: false,
      player2EnemyKingDestroyed: false,
    };

    for (const tower of towers) {
      const destroyed = !tower.alive || tower.hp <= 0;
      if (!destroyed) continue;
      const isKing = tower.config.isKing === true;

      if (tower.team === BattleTeam.Player1) {
        if (isKing) s.player2EnemyKingDestroyed = true;
        else s.player2EnemyPrincessDestroyed += 1;
      } else if (tower.team === BattleTeam.Player2) {
        if (isKing) s.player1EnemyKingDestroyed = true;
        else s.player1EnemyPrincessDestroyed += 1;
      }
    }

    s.player1Crowns = CrownRules.crownsFor(s.player1EnemyPrincessDestroyed, s.player1EnemyKingDestroyed);
    s.player2Crowns = CrownRules.crownsFor(s.player2EnemyPrincessDestroyed, s.player2EnemyKingDestroyed);
    return s;
  },
};
