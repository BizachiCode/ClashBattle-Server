// src/modules/BattleSimulation/Towers/ResultCrown.ts

import { BattleResult, BattleTeam } from "../Session/BattleTypes.js";
import { CrownSnapshot } from "./CrownRules.js";

/**
 * @summary Clash Battle result crown: a match WON without a crown - the
 * timeout tower-HP tiebreak (HP fraction / enemy tower closest to death), or
 * the opponent leaving - still hands the WINNER 1 crown (in Clash Royale the
 * loser's weakest tower falls at the buzzer). Without it such a win reads 0-0:
 * no star on the end screen, no crown in the settlement, and a result that
 * looks like a draw.
 *
 * Exactly the previous game's rule: only the winner is touched, only when it
 * has 0 crowns, and no tower is destroyed or marked (the raw princess / king
 * breakdown - trophy rules - is unchanged). While the match is running
 * (reason "none") or on a draw it returns the snapshot untouched, so the live
 * HUD, the result flow and sudden death never see a phantom crown.
 *
 * Mirrors: offline `Offline/Towers/OfflineBattleSimulator.ResultCrown.cs`,
 * client `CrownRules.WithResultCrown` (replay playback).
 */
export const ResultCrown = {
  apply(snapshot: CrownSnapshot, result: BattleResult): CrownSnapshot {
    if (result.winnerTeam === null || result.reason === "none") return snapshot;

    if (result.winnerTeam === BattleTeam.Player1 && snapshot.player1Crowns === 0) {
      return { ...snapshot, player1Crowns: 1 };
    }
    if (result.winnerTeam === BattleTeam.Player2 && snapshot.player2Crowns === 0) {
      return { ...snapshot, player2Crowns: 1 };
    }
    return snapshot;
  },
};
