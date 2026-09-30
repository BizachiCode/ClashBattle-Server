/* =========================================================
 * GridNavMesh.ts
 * @summary
 * Deterministic grid navigation:
 * - Walkability mask derived from Unity-exported categories
 * - Flow Fields (Dijkstra) for static objectives (Princess/King)
 * - A* pathfinding for dynamic chase targets
 * - 8-way movement with no corner cutting
 * ========================================================= */

import { GridCellCategory } from "../../DTOs/MapGridDTO.js";
import { BattleGridRules } from "./BattleGridRules.js";

/**
 * @summary Team identifier used by navigation.
 * @remarks Keep aligned with BattleTeam numeric values (1=Player1, 2=Player2).
 */
export type BattleTeamId = 1 | 2;

/**
 * @summary Navigation objective kinds.
 */
export type NavTowerKind = "PrincessLeft" | "PrincessRight" | "King";

/**
 * @summary Integer grid coordinate.
 */
export interface GridCoord {
  x: number;
  y: number;
}

const SQRT2 = Math.SQRT2;

function clampFinite(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

/**
 * @summary Minimal binary min-heap for Dijkstra/A*.
 */
class MinHeap {
  private keys: number[] = [];
  private values: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, value: number): void {
    this.keys.push(key);
    this.values.push(value);
    this.bubbleUp(this.keys.length - 1);
  }

  pop(): { key: number; value: number } | null {
    const n = this.keys.length;
    if (n === 0) return null;

    const key = this.keys[0];
    const value = this.values[0];

    const lastKey = this.keys.pop()!;
    const lastValue = this.values.pop()!;

    if (n > 1) {
      this.keys[0] = lastKey;
      this.values[0] = lastValue;
      this.bubbleDown(0);
    }

    return { key, value };
  }

  private bubbleUp(i: number): void {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;

      [this.keys[p], this.keys[i]] = [this.keys[i], this.keys[p]];
      [this.values[p], this.values[i]] = [this.values[i], this.values[p]];
      i = p;
    }
  }

  private bubbleDown(i: number): void {
    const n = this.keys.length;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let m = i;

      if (l < n && this.keys[l] < this.keys[m]) m = l;
      if (r < n && this.keys[r] < this.keys[m]) m = r;

      if (m === i) break;

      [this.keys[m], this.keys[i]] = [this.keys[i], this.keys[m]];
      [this.values[m], this.values[i]] = [this.values[i], this.values[m]];
      i = m;
    }
  }
}

interface FlowField {
  dist: Float32Array;
  next: Int16Array;
}

/**
 * @summary Grid navigation mesh with Flow Fields and A*.
 */
export class GridNavMesh {
  readonly columns: number;
  readonly rows: number;

  private readonly walkable: Uint8Array;
  private readonly towerAnchors = new Map<string, GridCoord>();
  private readonly flowFields = new Map<string, FlowField>();

  // -------------------------------------------------------------------------
  // Pathfinding scratch buffers (per-instance = per-room).
  //
  // A* and Dijkstra each need three Float/Int arrays sized columns*rows. With
  // an arena of 40x60 cells these are ~28 KB per call. Mass-spawning units
  // can fire several A* in the same tick, which used to allocate hundreds of
  // KB of throw-away buffers per second per room. By keeping them on the
  // GridNavMesh instance we reuse the same allocation for every search inside
  // the room. Multi-room safe because each match owns its own GridNavMesh.
  //
  // `findPathScratchInUse` guards against accidental re-entrancy: if a future
  // change makes A* call itself recursively we fall back to fresh arrays
  // instead of corrupting state.
  // -------------------------------------------------------------------------
  private readonly pathGScore: Float32Array;
  private readonly pathFScore: Float32Array;
  private readonly pathCameFrom: Int16Array;
  private findPathScratchInUse = false;

  /**
   * @summary Creates navmesh from Unity-exported grid categories.
   * @param columns Grid width.
   * @param rows Grid height.
   * @param categories Row-major categories buffer (length=columns*rows).
   */
  constructor(columns: number, rows: number, categories: Uint8Array) {
    this.columns = columns;
    this.rows = rows;

    const total = columns * rows;
    this.walkable = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
      const cat = (categories[i] ?? 0) as GridCellCategory;
      this.walkable[i] = BattleGridRules.isWalkableCategory(cat) ? 1 : 0;
    }

    this.pathGScore = new Float32Array(total);
    this.pathFScore = new Float32Array(total);
    this.pathCameFrom = new Int16Array(total);
  }

  /**
   * @internal Acquires the shared A* scratch buffers. Returns either the
   * pooled per-instance arrays or freshly allocated ones if the pool is
   * already in use (defensive fallback for re-entrant calls).
   */
  private acquirePathScratch(total: number): {
    gScore: Float32Array;
    fScore: Float32Array;
    cameFrom: Int16Array;
    pooled: boolean;
  } {
    if (this.findPathScratchInUse) {
      return {
        gScore: new Float32Array(total),
        fScore: new Float32Array(total),
        cameFrom: new Int16Array(total),
        pooled: false,
      };
    }
    this.findPathScratchInUse = true;
    return {
      gScore: this.pathGScore,
      fScore: this.pathFScore,
      cameFrom: this.pathCameFrom,
      pooled: true,
    };
  }

  private releasePathScratch(pooled: boolean): void {
    if (pooled) this.findPathScratchInUse = false;
  }

  /**
   * @summary Registers a tower approach cell as a Flow Field goal.
   */
  registerTowerAnchor(team: BattleTeamId, kind: NavTowerKind, cell: GridCoord): void {
    this.towerAnchors.set(this.anchorKey(team, kind), { x: cell.x | 0, y: cell.y | 0 });
  }

  /**
   * @summary Builds Flow Fields for all registered anchors.
   */
  buildTowerFlowFields(): void {
    for (const [key, goal] of this.towerAnchors.entries()) {
      this.flowFields.set(key, this.buildFlowField(goal));
    }
  }

  /**
   * @summary Returns the Flow Field distance buffer for a given team/kind.
   */
  getFlowFieldDistance(team: BattleTeamId, kind: NavTowerKind): Float32Array | null {
    const f = this.flowFields.get(this.anchorKey(team, kind));
    return f ? f.dist : null;
  }

  /**
   * @summary Returns the next cell step toward a Flow Field goal.
   */
  getNextCellToward(team: BattleTeamId, kind: NavTowerKind, from: GridCoord): GridCoord | null {
    const f = this.flowFields.get(this.anchorKey(team, kind));
    if (!f) return null;

    const idx = this.toIndex(from.x, from.y);
    if (idx < 0) return null;

    const n = f.next[idx] ?? -1;
    if (n < 0) return null;

    return this.toCoord(n);
  }

  /**
   * @summary Finds a path using A* for dynamic targets.
   * @remarks
   * Returned path includes start and goal when successful.
   */
  findPathAStar(start: GridCoord, goal: GridCoord): GridCoord[] {
    const startIdx = this.toIndex(start.x, start.y);
    const goalIdx = this.toIndex(goal.x, goal.y);
    if (startIdx < 0 || goalIdx < 0) return [];
    if (!this.isWalkableIndex(startIdx) || !this.isWalkableIndex(goalIdx)) return [];
    if (startIdx === goalIdx) return [{ x: start.x, y: start.y }];

    const total = this.columns * this.rows;
    const scratch = this.acquirePathScratch(total);
    const { gScore, fScore, cameFrom } = scratch;

    try {
      for (let i = 0; i < total; i++) {
        gScore[i] = Number.POSITIVE_INFINITY;
        fScore[i] = Number.POSITIVE_INFINITY;
        cameFrom[i] = -1;
      }

      gScore[startIdx] = 0;
      fScore[startIdx] = this.heuristicCost(startIdx, goalIdx);

      const open = new MinHeap();
      open.push(
        this.keyFromScores(fScore[startIdx], fScore[startIdx], startIdx),
        startIdx,
      );

      const inOpen = new Uint8Array(total);
      inOpen[startIdx] = 1;

      let iterations = 0;
      const maxIterations = total * 8;

      while (open.size > 0 && iterations++ < maxIterations) {
        const popped = open.pop();
        if (!popped) break;

        const current = popped.value;
        if (current === goalIdx) {
          return this.reconstructPath(cameFrom, current);
        }

        inOpen[current] = 0;

        for (const nb of this.neighbors(current)) {
          const nIdx = nb.index;
          const cost = nb.cost;

          const tentative = gScore[current] + cost;
          if (tentative >= gScore[nIdx]) continue;

          cameFrom[nIdx] = current;
          gScore[nIdx] = tentative;
          fScore[nIdx] = tentative + this.heuristicCost(nIdx, goalIdx);

          if (!inOpen[nIdx]) {
            inOpen[nIdx] = 1;
            open.push(
              this.keyFromScores(
                fScore[nIdx],
                this.heuristicCost(nIdx, goalIdx),
                nIdx,
              ),
              nIdx,
            );
          }
        }
      }

      return [];
    } finally {
      this.releasePathScratch(scratch.pooled);
    }
  }

  /**
   * @summary Finds a path using A* with optional bias/avoid costs.
   * @remarks
   * Use extraCost to nudge paths toward lane guidance without forcing them.
   */
  findPathAStarWithBias(
    start: GridCoord,
    goal: GridCoord,
    opts?: {
      extraCost?: (x: number, y: number) => number;
      avoidCells?: { x: number; y: number; penalty: number }[];
      useHeuristic?: boolean;
      /**
       * Optional row-major mask (length = columns * rows) of cells the path
       * is allowed to traverse. Cells where mask[idx] === false are treated
       * as non-walkable - useful to lock a unit inside its committed lane
       * corridor instead of letting A* re-route through neighboring lanes.
       * Start/goal indices are always allowed (they may legitimately sit on
       * a tower footprint approach that lives outside the corridor mask).
       */
      allowedMask?: boolean[] | null;
    },
  ): GridCoord[] {
    const startIdx = this.toIndex(start.x, start.y);
    const goalIdx = this.toIndex(goal.x, goal.y);
    if (startIdx < 0 || goalIdx < 0) return [];
    if (!this.isWalkableIndex(startIdx) || !this.isWalkableIndex(goalIdx)) return [];
    if (startIdx === goalIdx) return [{ x: start.x, y: start.y }];

    const total = this.columns * this.rows;
    const scratch = this.acquirePathScratch(total);
    const { gScore, fScore, cameFrom } = scratch;

    try {
      for (let i = 0; i < total; i++) {
        gScore[i] = Number.POSITIVE_INFINITY;
        fScore[i] = Number.POSITIVE_INFINITY;
        cameFrom[i] = -1;
      }

      const avoidPenalty = new Map<number, number>();
      for (const cell of opts?.avoidCells ?? []) {
        const idx = this.toIndex(cell.x, cell.y);
        if (idx >= 0) {
          avoidPenalty.set(idx, Math.max(0, cell.penalty));
        }
      }

      const allowedMask = opts?.allowedMask ?? null;

      const open = new MinHeap();
      gScore[startIdx] = 0;
      fScore[startIdx] = this.heuristicCost(startIdx, goalIdx);
      open.push(
        this.keyFromScores(fScore[startIdx], fScore[startIdx], startIdx),
        startIdx,
      );

      while (open.size > 0) {
        const current = open.pop()!;
        if (current.value === goalIdx) {
          return this.reconstructPath(cameFrom, current.value);
        }

        for (const nb of this.neighbors(current.value)) {
          const nIdx = nb.index;
          if (!this.isWalkableIndex(nIdx)) continue;

          // Lane corridor hard-restriction: keep the unit inside its committed
          // lane unless the cell is the goal itself (tower approach).
          if (allowedMask !== null && nIdx !== goalIdx && allowedMask[nIdx] === false) {
            continue;
          }

          const penalty = avoidPenalty.get(nIdx) ?? 0;
          // Hard block: treat Infinity penalty as impassable.
          if (!Number.isFinite(penalty)) continue;

          const coord = this.toCoord(nIdx);
          const extra =
            (opts?.extraCost ? opts.extraCost(coord.x, coord.y) : 0) + penalty;
          const tentative = gScore[current.value] + nb.cost + Math.max(0, extra);

          if (tentative + 1e-4 < gScore[nIdx]) {
            cameFrom[nIdx] = current.value;
            gScore[nIdx] = tentative;
            const h = opts?.useHeuristic === false ? 0 : this.heuristicCost(nIdx, goalIdx);
            fScore[nIdx] = tentative + h;
            open.push(this.keyFromScores(fScore[nIdx], h, nIdx), nIdx);
          }
        }
      }

      return [];
    } finally {
      this.releasePathScratch(scratch.pooled);
    }
  }

  /**
   * @summary Builds a distance field from multiple goal cells (Dijkstra).
   */
  buildDistanceField(goals: GridCoord[]): Float32Array {
    const dist = new Float32Array(this.columns * this.rows);
    dist.fill(Number.POSITIVE_INFINITY);

    type Node = { idx: number; dist: number };
    const queue = new MinHeap();

    for (const g of goals) {
      const idx = this.toIndex(g.x, g.y);
      if (idx < 0 || !this.isWalkableIndex(idx)) continue;
      dist[idx] = 0;
      queue.push(this.keyFromScores(0, 0, idx), idx);
    }

    while (queue.size > 0) {
      const current = queue.pop()!;
      if (current.key > dist[current.value] + 1e-4) continue;

      for (const nb of this.neighbors(current.value)) {
        const nIdx = nb.index;
        if (!this.isWalkableIndex(nIdx)) continue;
        const candidate = dist[current.value] + nb.cost;
        if (candidate + 1e-4 < dist[nIdx]) {
          dist[nIdx] = candidate;
          queue.push(this.keyFromScores(candidate, 0, nIdx), nIdx);
        }
      }
    }

    return dist;
  }

  /**
   * @summary Returns true when the cell is inside the grid and walkable.
   */
  isWalkableCell(cell: GridCoord): boolean {
    const idx = this.toIndex(cell.x, cell.y);
    if (idx < 0) return false;
    return this.isWalkableIndex(idx);
  }

  /* =========================
   * Internals
   * ========================= */

  private anchorKey(team: BattleTeamId, kind: NavTowerKind): string {
    return `${team}:${kind}`;
  }

  private toIndex(x: number, y: number): number {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || ix >= this.columns || iy < 0 || iy >= this.rows) return -1;
    return iy * this.columns + ix;
  }

  private toCoord(index: number): GridCoord {
    const i = index | 0;
    const y = Math.floor(i / this.columns);
    const x = i - y * this.columns;
    return { x, y };
  }

  private isWalkableIndex(index: number): boolean {
    return (this.walkable[index] ?? 0) === 1;
  }

  private heuristicCost(fromIdx: number, goalIdx: number): number {
    const a = this.toCoord(fromIdx);
    const b = this.toCoord(goalIdx);
    const dx = Math.abs(a.x - b.x);
    const dy = Math.abs(a.y - b.y);
    return Math.sqrt(dx * dx + dy * dy);
  }

  private keyFromScores(f: number, h: number, tiebreak: number): number {
    const fKey = clampFinite(f, 0, 1e6);
    const hKey = clampFinite(h, 0, 1e6);
    const tb = tiebreak & 0xffff;
    return fKey * 1e8 + hKey * 1e4 + tb;
  }

  private reconstructPath(cameFrom: Int16Array, current: number): GridCoord[] {
    const out: GridCoord[] = [];
    let cur = current;

    let guard = 0;
    const guardMax = this.columns * this.rows + 8;

    while (cur >= 0 && guard++ < guardMax) {
      out.push(this.toCoord(cur));
      const prev = cameFrom[cur];
      if (prev < 0) break;
      cur = prev;
    }

    out.reverse();
    return this.normalizePath(out);
  }

  private neighbors(index: number): Array<{ index: number; cost: number }> {
    const c = this.toCoord(index);
    const result: Array<{ index: number; cost: number }> = [];

    const dirs = [
      { dx: 0, dy: -1, cost: 1 },
      { dx: 1, dy: 0, cost: 1 },
      { dx: 0, dy: 1, cost: 1 },
      { dx: -1, dy: 0, cost: 1 },
      { dx: 1, dy: -1, cost: SQRT2 },
      { dx: 1, dy: 1, cost: SQRT2 },
      { dx: -1, dy: 1, cost: SQRT2 },
      { dx: -1, dy: -1, cost: SQRT2 },
    ];

    for (const d of dirs) {
      const nx = c.x + d.dx;
      const ny = c.y + d.dy;

      const nIdx = this.toIndex(nx, ny);
      if (nIdx < 0) continue;
      if (!this.isWalkableIndex(nIdx)) continue;

      const isDiag = d.dx !== 0 && d.dy !== 0;
      if (isDiag) {
        const o1 = this.toIndex(c.x + d.dx, c.y);
        const o2 = this.toIndex(c.x, c.y + d.dy);
        if (o1 < 0 || o2 < 0) continue;
        if (!this.isWalkableIndex(o1) || !this.isWalkableIndex(o2)) continue;
      }

      result.push({ index: nIdx, cost: d.cost });
    }

    return result;
  }

  /**
   * @summary Builds a Flow Field via Dijkstra from a given goal.
   */
  private buildFlowField(goal: GridCoord): FlowField {
    const total = this.columns * this.rows;
    const dist = new Float32Array(total);
    const parent = new Int16Array(total);
    const next = new Int16Array(total);

    for (let i = 0; i < total; i++) {
      dist[i] = Number.POSITIVE_INFINITY;
      parent[i] = -1;
      next[i] = -1;
    }

    const goalIdx = this.toIndex(goal.x, goal.y);
    if (goalIdx < 0 || !this.isWalkableIndex(goalIdx)) {
      return { dist, next };
    }

    dist[goalIdx] = 0;

    const heap = new MinHeap();
    heap.push(this.keyFromScores(0, 0, goalIdx), goalIdx);

    let iterations = 0;
    const maxIterations = total * 8;

    while (heap.size > 0 && iterations++ < maxIterations) {
      const popped = heap.pop();
      if (!popped) break;

      const curIdx = popped.value;
      const curDist = dist[curIdx];

      for (const nb of this.neighbors(curIdx)) {
        const nIdx = nb.index;
        const nd = curDist + nb.cost;

        if (nd >= dist[nIdx]) continue;

        dist[nIdx] = nd;
        parent[nIdx] = curIdx;
        heap.push(this.keyFromScores(nd, 0, nIdx), nIdx);
      }
    }

    for (let i = 0; i < total; i++) {
      if (!Number.isFinite(dist[i])) continue;
      if (i === goalIdx) continue;

      const p = parent[i];
      if (p >= 0) next[i] = p;
    }

    return { dist, next };
  }

  private normalizePath(path: GridCoord[]): GridCoord[] {
    if (path.length <= 1) return path;
    const out: GridCoord[] = [];
    for (const cell of path) {
      const last = out[out.length - 1];
      if (last && this.sameCell(last, cell)) {
        continue;
      }
      out.push(cell);
      if (out.length >= 3) {
        const a = out[out.length - 3];
        const c = out[out.length - 1];
        if (this.sameCell(a, c)) {
          out.splice(out.length - 2, 1);
        }
      }
    }
    return out;
  }

  private sameCell(a: GridCoord, b: GridCoord): boolean {
    return a.x === b.x && a.y === b.y;
  }

    /**
     * @summary Returns a registered tower anchor cell (approach cell) for a given team/kind.
     */
    getTowerAnchor(team: BattleTeamId, kind: NavTowerKind): GridCoord | null {
    const c = this.towerAnchors.get(this.anchorKey(team, kind));
    return c ? { x: c.x, y: c.y } : null;
    }
}
