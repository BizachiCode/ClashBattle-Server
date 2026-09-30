import assert from "assert";
import { UnitMovementSimulator } from "../server/modules/BattleSimulation/UnitMovementSimulator.js";
import { GridNavMesh } from "../server/modules/BattleSimulation/Navigation/GridNavMesh.js";
import { GridCellCategory } from "../server/modules/DTOs/MapGridDTO.js";
import {
  BattleMapConfig,
  CellKind,
} from "../server/modules/BattleSimulation/Session/BattleTypes.js";

function createSimulator(width = 5, height = 5): UnitMovementSimulator {
  const categories = new Uint8Array(width * height).fill(
    GridCellCategory.Neutral,
  );

  const map: BattleMapConfig = {
    arenaId: "test_arena",
    width,
    height,
    cells: new Array(width * height).fill(CellKind.Path),
    categories: new Array(width * height).fill(GridCellCategory.Neutral),
    lanes: [],
  };

  return new UnitMovementSimulator(
    map,
    new GridNavMesh(width, height, categories),
    new Map(),
    20,
  );
}

describe("UnitMovementSimulator occupancy", () => {
  it("tracks multiple units in the same ground cell while keeping air in a separate layer", () => {
    const sim = createSimulator();

    sim.claimCellForSpawn({ x: 2, y: 2 }, 100, false);
    sim.claimCellForSpawn({ x: 2, y: 2 }, 101, false);

    assert.strictEqual(sim.isCellOccupiedByOther({ x: 2, y: 2 }, 100, false), true);
    assert.strictEqual(sim.isCellOccupiedByOther({ x: 2, y: 2 }, 101, false), true);

    const groundFree = sim.findNearestFreeCell({ x: 2, y: 2 }, -1, false);
    assert.notDeepStrictEqual(groundFree, { x: 2, y: 2 });

    const airFree = sim.findNearestFreeCell({ x: 2, y: 2 }, -1, true);
    assert.deepStrictEqual(airFree, { x: 2, y: 2 });
  });

  it("finds a deterministic adjacent escape cell for a shared ground cell", () => {
    const sim = createSimulator();

    sim.claimCellForSpawn({ x: 2, y: 2 }, 200, false);
    sim.claimCellForSpawn({ x: 2, y: 2 }, 201, false);
    sim.claimCellForSpawn({ x: 3, y: 2 }, 202, false);

    const escapeCell = (sim as any).findAdjacentFreeCellToward(
      { x: 2, y: 2 },
      { x: 4, y: 2 },
      201,
      false,
    );

    assert.ok(escapeCell, "expected an adjacent free escape cell");
    assert.notDeepStrictEqual(escapeCell, { x: 2, y: 2 });
    assert.notDeepStrictEqual(escapeCell, { x: 3, y: 2 });
  });
});
