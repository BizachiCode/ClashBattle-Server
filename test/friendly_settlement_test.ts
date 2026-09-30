import assert from "assert";
import { BattleMatchSettlementService } from "../server/modules/Services/BattleMatchSettlementService.js";
import { BattleMatch, BattleMatchStatus } from "../server/entities/BattleMatch.js";
import { BattleTeam } from "../server/modules/BattleSimulation/Session/BattleTypes.js";

/** Any call on a progression service fails the test. */
function forbidden(name: string): any {
  return new Proxy(
    {},
    {
      get: (_target, prop) => () => {
        throw new Error(`${name}.${String(prop)} must not run for a friendly battle`);
      },
    },
  );
}

function friendlyMatch(modeId = "friendly_1v1"): BattleMatch {
  return {
    id: 1,
    matchId: "M_friendly_test",
    arenaId: "arena_1",
    modeId,
    status: BattleMatchStatus.ACTIVE,
    isBotMatch: false,
    player1: { id: 11 },
    player2: { id: 22 },
    player1TrophiesStart: 1234,
    player2TrophiesStart: 987,
    player1TrophiesEnd: null,
    player2TrophiesEnd: null,
    winnerUserId: null,
    endedAt: null,
  } as unknown as BattleMatch;
}

function service(saved: BattleMatch[], ended: number[][]) {
  const matchRepo = { save: async (m: BattleMatch) => { saved.push({ ...m }); return m; } };
  const ticketRepo = { find: async () => [], save: async (t: unknown) => t };
  return new BattleMatchSettlementService(
    matchRepo as any,
    ticketRepo as any,
    forbidden("progressService"),
    forbidden("battlePassProgressService"),
    forbidden("chestSlotProgressService"),
    forbidden("victoryGoldProgressService"),
    (ids) => ended.push(ids),
  );
}

describe("Friendly battle settlement", () => {
  it("gives zero progression but still closes the match with a winner", async () => {
    const saved: BattleMatch[] = [];
    const ended: number[][] = [];
    const match = friendlyMatch();
    const session = forbidden("session"); // trophy outcome must not even be computed

    const summary = await service(saved, ended).finalizeFromSimulation(match, session, {
      winnerTeam: BattleTeam.Player2,
      reason: "king_destroyed",
    } as any);

    assert.strictEqual(match.status, BattleMatchStatus.FINISHED);
    assert.strictEqual(match.winnerUserId, 22);
    assert.strictEqual(match.player1TrophiesEnd, 1234, "history delta stays 0");
    assert.strictEqual(match.player2TrophiesEnd, 987);
    assert.strictEqual(saved.length, 1);
    assert.deepStrictEqual(
      summary.players.map((p) => [p.userId, p.battlePass, p.victoryGold, p.chestSlotAwardedChestId]),
      [
        [11, null, null, ""],
        [22, null, null, ""],
      ],
    );
    assert.deepStrictEqual(ended, [[11, 22]], "friends see both players leave the battle");
  });

  it("draws and cancellations of a friendly match touch nothing either", async () => {
    const saved: BattleMatch[] = [];
    const ended: number[][] = [];
    const draw = friendlyMatch();
    await service(saved, ended).finalizeAsDraw(draw);
    assert.strictEqual(draw.status, BattleMatchStatus.FINISHED);
    assert.strictEqual(draw.player1TrophiesEnd, 1234);

    const cancelled = friendlyMatch();
    await service(saved, ended).finalizeAsCancelled(cancelled);
    assert.strictEqual(cancelled.status, BattleMatchStatus.CANCELLED);
    assert.strictEqual(ended.length, 2);
  });
});
