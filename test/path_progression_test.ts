import assert from "assert";
import { BattleSession } from "../server/modules/BattleSimulation/Session/BattleSession.js";

describe("BattleSession mode resolution", () => {
  it("resolves requested mode and computes hard limit", () => {
    const gameplay = {
      defaultModeId: "classic_1v1",
      selectedModeId: "classic_1v1",
      modes: [
        {
          modeId: "classic_1v1",
          regularDurationSeconds: 180,
          enableOvertime: true,
          overtimeDurationSeconds: 120,
        },
        {
          modeId: "challenge_1v1",
          regularDurationSeconds: 150,
          enableOvertime: false,
          overtimeDurationSeconds: 0,
        },
      ],
    } as any;

    const rules = BattleSession.resolveModeRules(gameplay, "challenge_1v1");
    assert.strictEqual(rules.modeId, "challenge_1v1");
    assert.strictEqual(rules.regularDurationSeconds, 150);
    assert.strictEqual(rules.enableOvertime, false);

    const hardLimit = BattleSession.getHardLimitSeconds(
      gameplay,
      "challenge_1v1",
    );
    assert.strictEqual(hardLimit, 150);
  });
});
