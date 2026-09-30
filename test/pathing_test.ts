import assert from "assert";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";

describe("GridNavMesh pathing", () => {
  it("finds a contiguous path on an empty grid", () => {
    const width = 5;
    const height = 5;
    const categories = new Uint8Array(width * height).fill(
      GridCellCategory.Neutral,
    );

    const nav = new GridNavMesh(width, height, categories);
    const path = nav.findPathAStar({ x: 0, y: 0 }, { x: 4, y: 4 });

    assert.ok(path.length >= 2, "path should contain start and goal");
    assert.deepStrictEqual(path[0], { x: 0, y: 0 });
    assert.deepStrictEqual(path[path.length - 1], { x: 4, y: 4 });

    for (let i = 1; i < path.length; i++) {
      const prev = path[i - 1];
      const cur = path[i];
      const dx = Math.abs(cur.x - prev.x);
      const dy = Math.abs(cur.y - prev.y);
      assert.ok(dx <= 1 && dy <= 1, "each step should be adjacent");
    }
  });
});
