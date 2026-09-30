import assert from "assert";
import { SeededRng } from "../server/utils/SeededRng.js";

describe("SeededRng determinism", () => {
  it("produces deterministic sequence for the same seed", () => {
    const a = new SeededRng("seed-123");
    const b = new SeededRng("seed-123");

    const aValues = [a.nextInt(1, 100), a.nextInt(1, 100), a.nextInt(1, 100)];
    const bValues = [b.nextInt(1, 100), b.nextInt(1, 100), b.nextInt(1, 100)];

    assert.deepStrictEqual(aValues, bValues);
  });

  it("always respects inclusive bounds", () => {
    const rng = new SeededRng("bounds-check");

    for (let i = 0; i < 100; i++) {
      const value = rng.nextInt(5, 9);
      assert.ok(value >= 5 && value <= 9, "value should be between 5 and 9");
    }
  });
});
