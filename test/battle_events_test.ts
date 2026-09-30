import assert from "assert";
import { BattleSession } from "../server/modules/BattleSimulation/Session/BattleSession.js";
import { BattleTeam } from "../server/modules/BattleSimulation/Session/BattleTypes.js";

describe("BattleSession event flow", () => {
  it("merges session and simulation events through the battle event layer", () => {
    const drainedSimulationEvents = [
      {
        time: 4,
        type: "unit_spawned" as const,
        payload: {
          unitRuntimeId: 7,
          team: BattleTeam.Player1,
        },
      },
    ];

    const sim = {
      elapsedSeconds: 5,
      drainEvents(): typeof drainedSimulationEvents {
        return drainedSimulationEvents.splice(0, drainedSimulationEvents.length);
      },
      getResult() {
        return {
          winnerTeam: null,
          reason: "none" as const,
        };
      },
    } as any;

    const session = new BattleSession({
      match: {
        matchId: "test-match",
        arenaId: "arena_1",
        modeId: "classic_1v1",
        isBotMatch: false,
        player1: { id: 1 },
        player2: { id: 2 },
        player1DeckCardIds: [],
        player2DeckCardIds: [],
      } as any,
      sim,
      gameplay: {
        defaultModeId: "classic_1v1",
        selectedModeId: "classic_1v1",
        matchDurationSeconds: 180,
        modes: [
          {
            modeId: "classic_1v1",
            regularDurationSeconds: 180,
            enableOvertime: true,
            overtimeDurationSeconds: 120,
          },
        ],
      } as any,
      player1Units: [],
      player2Units: [],
      unitCatalog: {
        findById() {
          return undefined;
        },
        getBattleStats() {
          return undefined;
        },
      },
    });

    (session as any).logEvent("card_played", {
      userId: 1,
      unitId: "knight",
    });

    const drainedEvents = session.drainEvents();

    assert.deepStrictEqual(
      drainedEvents.map((event) => event.type),
      ["unit_spawned", "card_played"],
    );
    assert.strictEqual(session.getEvents().length, 2);
    assert.deepStrictEqual(session.drainEvents(), []);
  });
});
