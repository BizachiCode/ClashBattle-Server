import assert from "assert";
import {
  PairableTicket,
  PairingSelectionOptions,
  canShareMatch,
  selectPairs,
  ticketTolerance,
} from "../server/modules/Matchmaking/PairingSelection.js";

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

function ticket(
  id: number,
  trophies: number,
  ageSeconds: number,
  extra: Partial<PairableTicket> = {},
): PairableTicket {
  return {
    id,
    modeId: "classic_1v1",
    arenaId: "arena_1",
    trophies,
    createdAt: new Date(NOW - ageSeconds * 1000),
    clanWarClanId: null,
    ...extra,
  };
}

function options(extra: Partial<PairingSelectionOptions> = {}): PairingSelectionOptions {
  return {
    nowMs: NOW,
    baseTolerance: 100,
    expansionPerSecond: 10,
    sameArenaOnly: true,
    maxPairs: 40,
    ...extra,
  };
}

const pairIds = (pairs: Array<[PairableTicket, PairableTicket]>) =>
  pairs.map(([a, b]) => [a.id, b.id]);

describe("Matchmaking pairing selection", () => {
  it("expands the trophy window with queue time", () => {
    assert.strictEqual(ticketTolerance(ticket(1, 0, 0), options()), 100);
    assert.strictEqual(ticketTolerance(ticket(1, 0, 5), options()), 150);
    assert.strictEqual(ticketTolerance(ticket(1, 0, 2.5), options()), 125);
  });

  it("pairs the oldest ticket with the closest opponent in its window", () => {
    const tickets = [
      ticket(1, 1000, 3),
      ticket(2, 1090, 2),
      ticket(3, 1010, 1),
    ];
    assert.deepStrictEqual(pairIds(selectPairs(tickets, options())), [[1, 3]]);
  });

  it("uses the wider of the two windows", () => {
    // Gap 200: ticket 1 alone covers 100, ticket 2 has waited 12s (220).
    const tickets = [ticket(1, 1000, 0), ticket(2, 1200, 12)];
    assert.deepStrictEqual(pairIds(selectPairs(tickets, options())), [[1, 2]]);

    const fresh = [ticket(1, 1000, 0), ticket(2, 1200, 0)];
    assert.deepStrictEqual(selectPairs(fresh, options()), []);
  });

  it("never mixes mode ids and splits by arena in SameArena mode", () => {
    const tickets = [
      ticket(1, 1000, 5),
      ticket(2, 1000, 4, { modeId: "clan_war_1v1", clanWarClanId: 7 }),
      ticket(3, 1000, 3, { arenaId: "arena_2" }),
      ticket(4, 1000, 2, { modeId: "clan_war_1v1", clanWarClanId: 8 }),
    ];
    assert.deepStrictEqual(pairIds(selectPairs(tickets, options())), [[2, 4]]);
    assert.deepStrictEqual(
      pairIds(selectPairs(tickets, options({ sameArenaOnly: false }))),
      [[1, 3], [2, 4]],
    );
  });

  it("never pairs two members of the same clan in clan war", () => {
    const a = ticket(1, 1000, 5, { modeId: "clan_war_1v1", clanWarClanId: 7 });
    const b = ticket(2, 1000, 4, { modeId: "clan_war_1v1", clanWarClanId: 7 });
    const c = ticket(3, 1050, 3, { modeId: "clan_war_1v1", clanWarClanId: 9 });

    assert.strictEqual(canShareMatch(a, b), false);
    assert.strictEqual(canShareMatch(a, c), true);
    assert.deepStrictEqual(pairIds(selectPairs([a, b, c], options())), [[1, 3]]);
  });

  it("ignores clan ids outside clan war modes", () => {
    const a = ticket(1, 1000, 5, { clanWarClanId: 7 });
    const b = ticket(2, 1000, 4, { clanWarClanId: 7 });
    assert.deepStrictEqual(pairIds(selectPairs([a, b], options())), [[1, 2]]);
  });

  it("respects the per-tick pair cap", () => {
    const tickets = [
      ticket(1, 1000, 6),
      ticket(2, 1000, 5),
      ticket(3, 1000, 4),
      ticket(4, 1000, 3),
    ];
    assert.deepStrictEqual(pairIds(selectPairs(tickets, options({ maxPairs: 1 }))), [[1, 2]]);
  });
});
