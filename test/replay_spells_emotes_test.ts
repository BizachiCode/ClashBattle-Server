import assert from "assert";
import { ReplayCapture, SnapshotFrame } from "../server/modules/Replay/ReplayCapture.js";
import type { ReplaySpellSource } from "../server/modules/Replay/ReplaySpellFrames.js";

// Replay recording of the persistent spells (`sp` in the snapshot frames) and
// of battle emotes (emote inputs).

function log(id: number, posX: number): ReplaySpellSource {
  return { id, team: 1, spellId: "unit_log", posX, posY: 4, dirX: 0, dirY: 1, elapsed: 0.25, duration: 1.6 };
}

function frames(capture: ReplayCapture): SnapshotFrame[] {
  return (capture as any).snapshots as SnapshotFrame[];
}

describe("Replay persistent spells", () => {
  it("forces a frame on the cast and end ticks and writes the full list while active", () => {
    // 4 snapshots per second at 20 TPS: one every 5 ticks.
    const capture = new ReplayCapture("m", "s", 20, null, [], 4);
    const spells = new Map<number, ReplaySpellSource>();

    capture.recordSnapshotIfDue(5, [], [], spells);
    assert.strictEqual(frames(capture).length, 1);
    assert.strictEqual(frames(capture)[0].sp, undefined, "no spell, no sp");

    spells.set(3, log(3, 2.5));
    capture.recordSnapshotIfDue(7, [], [], spells);
    assert.strictEqual(frames(capture).length, 2, "the cast forces a frame off cadence");
    assert.deepStrictEqual(frames(capture)[1].sp, [
      { i: 3, sid: "unit_log", m: 1, x: 250, y: 400, dx: 0, dy: 1000, e: 250, du: 1600 },
    ]);

    capture.recordSnapshotIfDue(8, [], [], spells);
    assert.strictEqual(frames(capture).length, 2, "same spells, cadence not due");

    spells.get(3)!.posX = 3;
    capture.recordSnapshotIfDue(12, [], [], spells);
    assert.strictEqual(frames(capture)[2].sp![0].x, 300, "active spells are written every frame");

    spells.delete(3);
    capture.recordSnapshotIfDue(13, [], [], spells);
    assert.deepStrictEqual(frames(capture)[3].sp, [], "the end is one empty sp on its own tick");

    capture.recordSnapshotIfDue(18, [], [], spells);
    assert.strictEqual(frames(capture)[4].sp, undefined, "then nothing until the next spell");
  });

  it("keeps the old frame shape when no spell map is passed", () => {
    const capture = new ReplayCapture("m", "s", 20, null, [], 4);
    capture.recordSnapshotIfDue(5, [], []);
    assert.strictEqual(frames(capture)[0].sp, undefined);
  });
});

describe("Replay battle emotes", () => {
  it("records who sent which emote at which tick", () => {
    const capture = new ReplayCapture("m", "s", 20, null, [7, 9]);
    capture.recordEmote(42, 9, "laugh");
    assert.deepStrictEqual((capture as any).inputs, [{ t: 42, u: 9, k: "emote", emote: "laugh" }]);
  });
});
