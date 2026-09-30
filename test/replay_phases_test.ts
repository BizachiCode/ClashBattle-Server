import assert from "assert";
import type { UnitRuntime } from "../server/modules/BattleSimulation/Session/BattleTypes.js";
import { ReplayCapture, ReplayEvent } from "../server/modules/Replay/ReplayCapture.js";
import {
  REPLAY_UNIT_PHASES_EVENT,
  ReplayUnitPhaseTracker,
  diffUnitPhases,
  packUnitPhases,
} from "../server/modules/Replay/ReplayUnitPhases.js";

// Replay recording of the replicated phases (schema 30-34). The getters only
// read a few optional fields, so hand-made partial units are enough.

function troop(id: number): UnitRuntime {
  return { id, stats: {}, abilityState: {} } as unknown as UnitRuntime;
}

function tesla(id: number, hiddenPhase?: number): UnitRuntime {
  return {
    id,
    stats: { buildingRules: { hidden: {} } },
    buildingState: hiddenPhase === undefined ? undefined : { hiddenPhase },
  } as unknown as UnitRuntime;
}

function inferno(id: number, stage: number): UnitRuntime {
  return {
    id,
    stats: { buildingRules: { inferno: {} } },
    buildingState: { infernoStage: stage },
  } as unknown as UnitRuntime;
}

describe("Replay unit phases", () => {
  it("packs and diffs only the changed fields", () => {
    const unit = inferno(7, 3);
    const packed = packUnitPhases(unit);
    assert.deepStrictEqual(diffUnitPhases(7, 0, packed), { i: 7, is: 3 });
    assert.deepStrictEqual(diffUnitPhases(7, packed, packed), { i: 7 });
    assert.deepStrictEqual(diffUnitPhases(7, packed, 0), { i: 7, is: 0 });
  });

  it("emits one event per change at the exact tick", () => {
    const tracker = new ReplayUnitPhaseTracker();
    const out: ReplayEvent[] = [];
    const t = tesla(1); // spawns hidden (default phase 1)
    const k = troop(2);

    tracker.scan(10, [t, k], out);
    assert.strictEqual(out.length, 1);
    assert.deepStrictEqual(out[0], { t: 10, e: REPLAY_UNIT_PHASES_EVENT, p: { i: 1, hd: 1 } });

    tracker.scan(11, [t, k], out);
    assert.strictEqual(out.length, 1, "no change -> no event");

    (t as any).buildingState = { hiddenPhase: 2 };
    (k as any).abilityState = { dash: { phase: 1 }, isCharging: true };
    tracker.scan(12, [t, k], out);
    assert.strictEqual(out.length, 3);
    assert.deepStrictEqual(out[1].p, { i: 1, hd: 2 });
    assert.deepStrictEqual(out[2].p, { i: 2, dp: 1, cp: 1 });
    assert.strictEqual(out[2].t, 12);

    (k as any).abilityState = { dash: { phase: 2 }, isCharging: true };
    tracker.scan(13, [t, k], out);
    assert.deepStrictEqual(out[3].p, { i: 2, dp: 2 });

    tracker.forget(1);
    tracker.scan(14, [t], out);
    assert.deepStrictEqual(out[4].p, { i: 1, hd: 2 }, "a forgotten id restarts from all zeros");
  });

  it("ReplayCapture keeps ability events and phase events sorted by tick", () => {
    const capture = new ReplayCapture("m1", "seed", 20, null, [1, 2]);
    capture.recordEvents(
      [
        { type: "unit_dash_start", payload: { unitRuntimeId: 5, tick: 3 } },
        { type: "combat_hit", payload: {} },
      ],
      3,
    );
    capture.recordUnitPhases(3, [inferno(5, 1)]);
    const events = (capture as any).events as ReplayEvent[];
    assert.deepStrictEqual(
      events.map((e) => [e.t, e.e]),
      [
        [3, "unit_dash_start"],
        [3, REPLAY_UNIT_PHASES_EVENT],
      ],
    );
  });
});
