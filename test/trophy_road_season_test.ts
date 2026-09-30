import assert from "assert";

import {
  applySeasonRollover,
  isSeasonalMilestone,
  parseTrophyRoadState,
  resolveMilestoneIds,
  seasonResetTrophies,
  unlockTrophiesFor,
} from "../server/modules/Services/TrophyRoadSeason.js";
import { normalizeTrophyRoadSettings } from "../server/modules/Store/TrophyRoadSettingsStore.js";

const settings = normalizeTrophyRoadSettings({
  resetWithSeason: true,
  seasonResetAboveTrophies: 4000,
  seasonResetKeepRatio: 0.5,
  milestones: [
    { milestoneId: "", trophiesRequired: 0, rewards: [] },
    { milestoneId: "first_chest", trophiesRequired: 200, rewards: [] },
    { milestoneId: "", trophiesRequired: 4200, rewards: [] },
    { milestoneId: "", trophiesRequired: 4200, rewards: [] },
  ],
});

describe("Trophy road season rules", () => {
  it("resolves stable ids (explicit, else tr_<trophies> with a suffix for repeats)", () => {
    assert.deepStrictEqual(resolveMilestoneIds(settings.milestones), ["tr_0", "first_chest", "tr_4200", "tr_4200_2"]);
  });

  it("only milestones above the reset threshold are seasonal", () => {
    assert.strictEqual(isSeasonalMilestone(settings.milestones[1], settings), false);
    assert.strictEqual(isSeasonalMilestone(settings.milestones[2], settings), true);
    assert.strictEqual(isSeasonalMilestone(settings.milestones[2], { ...settings, resetWithSeason: false }), false);
  });

  it("season trophy reset keeps the configured share above the threshold", () => {
    assert.strictEqual(seasonResetTrophies(5000, settings), 4500);
    assert.strictEqual(seasonResetTrophies(3900, settings), 3900);
    assert.strictEqual(seasonResetTrophies(5001, { seasonResetAboveTrophies: 0, seasonResetKeepRatio: 0.5 }), 5001);
    assert.strictEqual(seasonResetTrophies(5000, { seasonResetAboveTrophies: 4000, seasonResetKeepRatio: 0 }), 4000);
  });

  it("migrates legacy index claims to ids", () => {
    const state = parseTrophyRoadState(
      JSON.stringify({ seasonId: "S07", claimedMilestoneIndices: [1, 2, 99] }),
      resolveMilestoneIds(settings.milestones),
    );
    assert.deepStrictEqual(state.claimedMilestoneIds, ["first_chest", "tr_4200"]);
    assert.deepStrictEqual(state.claimedMilestoneIndices, [1, 2]);
  });

  it("season change: resets trophies, drops only seasonal claims, restarts the season best", () => {
    const progress = {
      trophies: 5000,
      trophyRoadStateJson: JSON.stringify({
        seasonId: "S07",
        claimedMilestoneIds: ["tr_0", "first_chest", "tr_4200"],
        seasonBestTrophies: 5100,
      }),
    };
    assert.strictEqual(applySeasonRollover(progress, "S08", settings), true);
    assert.strictEqual(progress.trophies, 4500);
    const state = parseTrophyRoadState(progress.trophyRoadStateJson, resolveMilestoneIds(settings.milestones));
    assert.strictEqual(state.seasonId, "S08");
    assert.deepStrictEqual(state.claimedMilestoneIds, ["tr_0", "first_chest"]);
    assert.strictEqual(state.seasonBestTrophies, 4500);
    // Same season again: nothing changes.
    assert.strictEqual(applySeasonRollover(progress, "S08", settings), false);
  });

  it("the first season a state is seen never resets trophies", () => {
    const progress = { trophies: 5000, trophyRoadStateJson: null as string | null };
    applySeasonRollover(progress, "S01", settings);
    assert.strictEqual(progress.trophies, 5000);
  });

  it("seasonal milestones unlock by this season's best, one-time ones by the best ever", () => {
    const state = parseTrophyRoadState(JSON.stringify({ seasonId: "S08", claimedMilestoneIds: [], seasonBestTrophies: 4300 }));
    const progress = { trophies: 4100, bestTrophies: 6000 };
    assert.strictEqual(unlockTrophiesFor(settings.milestones[2], settings, progress, state), 4300);
    assert.strictEqual(unlockTrophiesFor(settings.milestones[1], settings, progress, state), 6000);
  });

  it("season best follows the trophies within a season", () => {
    const progress = {
      trophies: 4400,
      trophyRoadStateJson: JSON.stringify({ seasonId: "S08", claimedMilestoneIds: [], seasonBestTrophies: 4300 }),
    };
    assert.strictEqual(applySeasonRollover(progress, "S08", settings), true);
    assert.strictEqual(parseTrophyRoadState(progress.trophyRoadStateJson).seasonBestTrophies, 4400);
  });
});
