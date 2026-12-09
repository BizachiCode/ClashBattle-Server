// src/modules/Replay/ReplayCapture.ts

import { gzipSync } from "zlib";
import { makeLogger } from "../Logger/index.js";
import { getReplayStorage } from "./MySqlReplayStorage.js";
import type { ReplayCompression } from "./ReplayStorage.js";
import { ReplayUnitPhaseTracker } from "./ReplayUnitPhases.js";
import { ReplaySpellTracker } from "./ReplaySpellFrames.js";
import type { ReplaySpellSource, SpellFrame } from "./ReplaySpellFrames.js";
import type { UnitRuntime } from "../BattleSimulation/Session/BattleTypes.js";

const log = makeLogger("ReplayCapture");

// =============================================================================
// Input timeline
// =============================================================================

/** Player input. Discriminated on `k` so the format can grow. */
export type ReplayInput =
  | { t: number; u: number; k: "card"; unit: string; x: number; y: number }
  | { t: number; u: number; k: "emote"; emote: string }
  | { t: number; u: number; k: "surrender" };

// =============================================================================
// Event stream (1:1 with BattleSimulationEvent / BattleSessionEvent)
// =============================================================================

export interface ReplayEvent {
  t: number;
  /**
   * Event type (unit_spawned, unit_died, tower_destroyed, ability events, ...).
   * Replay-only type: `unit_phases` (replicated phase changes, ReplayUnitPhases.ts).
   */
  e: string;
  /** Event payload (kept opaque - playback reads what it needs). */
  p?: unknown;
}

// =============================================================================
// Snapshot frames
// =============================================================================

/**
 * @summary A minimal view of a unit at a given tick. Field names are
 * one-letter to keep the JSON small - the playback engine decodes them
 * back into the schema-shaped view.
 *
 * Always-present fields:
 *  - i: id, x/y: position cells (×100), h: hp, s: state(uint8)
 *
 * Facing direction is intentionally NOT captured - the client derives
 * it from the position delta between consecutive snapshots using the
 * same 8-direction encoding the live state synchronizer uses. Saves a
 * byte per frame + zero CPU on the server.
 *
 * First-frame-only identity fields (omitted on delta updates to save
 * bytes - the client copies them into the accumulator on first sight):
 *  - m: team (1=Player1, 2=Player2)
 *  - mh: maxHp
 *  - lv: level
 *  - ln: laneId
 *
 * Attack-related fields (included whenever they change so the client can
 * fire projectile VFX at the right tick + at the right target cell):
 *  - ap: attackPhase, aps: attackPhaseStartTick,
 *    aph: attackPhaseHitTick, ape: attackPhaseEndTick
 *  - atx/aty: attackTargetCellX/Y, atu: attackTargetUnitId
 *  - ia: isAttacking (0/1, omitted when same as before)
 */
export interface UnitFrame {
  i: number;
  x: number;
  y: number;
  h: number;
  s: number;
  m?: number;
  mh?: number;
  lv?: number;
  ln?: number;
  ap?: number;
  aps?: number;
  aph?: number;
  ape?: number;
  atx?: number;
  aty?: number;
  atu?: number;
  ia?: number;
}

/**
 * Tower frame. The full identity (team, cell, isKing, maxHp) is included
 * on the FIRST frame the tower appears in. Subsequent delta frames carry
 * only id + hp since towers don't move.
 */
export interface TowerFrame {
  i: string;
  h: number;
  t?: number;     // team (first-frame only)
  cx?: number;    // cellX (first-frame only)
  cy?: number;    // cellY (first-frame only)
  mh?: number;    // maxHp (first-frame only)
  k?: number;     // isKing 0/1 (first-frame only)
  ln?: number;    // laneId (first-frame only; -1 for king)
  ac?: number;    // activated 0/1 (king dormancy): first frame + every change
}

/**
 * @summary One position/state snapshot. The encoder writes one full frame
 * at the start, then *delta frames* - only units that changed since the
 * previous frame appear in `u`. Same for towers.
 */
export interface SnapshotFrame {
  t: number;
  /** When true, this frame is a full key-frame (all units present). */
  k?: 1;
  u: UnitFrame[];
  w: TowerFrame[];
  /** Ids of units that despawned since the previous frame. */
  d?: number[];
  /** Active persistent spells (complete list), see ReplaySpellFrames.ts. */
  sp?: SpellFrame[];
}

// =============================================================================
// Capture
// =============================================================================

const POSITION_SCALE = 100; // 0.01-cell precision in fixed-point.

/**
 * @summary In-memory recorder for a single match. The four streams (inputs,
 * events, snapshots, initial state) accumulate during the match and are
 * flushed in a single transaction at end-of-match.
 *
 * Performance:
 *  - `recordPlayCard` / `recordEvent`: one push to an array. ~30 ns.
 *  - `recordSnapshotIfDue`: only fires every `snapshotIntervalTicks` (4 Hz
 *    by default at 20 TPS = 5 ticks). Iterates units once, ~30 entries
 *    typical, builds delta against the previous frame.
 *  - `persist`: gzip + JSON.stringify happen ONCE at match end on a
 *    `setImmediate` so they don't block the tick loop. Net storage is
 *    typically 30-60 KB compressed.
 */
export class ReplayCapture {
  private readonly inputs: ReplayInput[] = [];
  private readonly events: ReplayEvent[] = [];
  private readonly snapshots: SnapshotFrame[] = [];

  /** When was the last snapshot taken, in simulation ticks. */
  private lastSnapshotTick = -1;
  /** Snapshot interval in ticks. Computed from rate + snapshotsPerSecond. */
  private readonly snapshotIntervalTicks: number;

  /** Last-known frame per unit/tower, used to compute deltas. */
  private readonly lastUnit = new Map<number, UnitFrame>();
  private readonly lastTower = new Map<string, TowerFrame>();

  /** Set of unit ids that existed in the previous frame (for despawn detection). */
  private prevUnitIds = new Set<number>();

  /** Replicated phase changes (dash/spirit/charge/inferno/hidden/stealth/rage), see ReplayUnitPhases.ts. */
  private readonly phaseTracker = new ReplayUnitPhaseTracker();

  /** Persistent spells (`sp` in the frames), see ReplaySpellFrames.ts. */
  private readonly spellTracker = new ReplaySpellTracker();

  /** Initial state JSON, set once before the first snapshot. */
  private initialStateJson: string = "{}";

  constructor(
    private readonly matchId: string,
    private readonly seed: string,
    private readonly tickRate: number,
    private readonly metadata: Record<string, unknown> | null,
    private readonly participantUserIds: number[],
    snapshotsPerSecond: number = 4,
  ) {
    const interval = Math.max(
      1,
      Math.round(tickRate / Math.max(1, snapshotsPerSecond)),
    );
    this.snapshotIntervalTicks = interval;
  }

  // ---------- Setup ----------

  setInitialState(state: Record<string, unknown>): void {
    this.initialStateJson = JSON.stringify(state);
  }

  // ---------- Recording ----------

  recordPlayCard(
    tick: number,
    userId: number,
    unitId: string,
    cellX: number,
    cellY: number,
  ): void {
    this.inputs.push({
      t: tick | 0,
      u: userId | 0,
      k: "card",
      unit: unitId,
      x: cellX | 0,
      y: cellY | 0,
    });
  }

  recordEmote(tick: number, userId: number, emoteId: string): void {
    this.inputs.push({ t: tick | 0, u: userId | 0, k: "emote", emote: emoteId });
  }

  recordSurrender(tick: number, userId: number): void {
    this.inputs.push({ t: tick | 0, u: userId | 0, k: "surrender" });
  }

  /**
   * @summary Pushes a batch of simulation events for replay. Called from
   * `BattleRoom.update` right after `session.drainEvents()`.
   */
  recordEvents(events: ReadonlyArray<{ time?: number; type: string; payload?: unknown }>, tick: number): void {
    for (const event of events) {
      // combat_hit is a realtime-feel channel only: replays get HP from the
      // periodic snapshots, and the per-hit stream would dominate the size.
      if (event.type === "combat_hit") continue;
      this.events.push({ t: tick | 0, e: event.type, p: event.payload });
    }
  }

  /**
   * @summary Records every replicated phase change (schema 30-36) at the tick
   * it happened, as `unit_phases` events (ReplayUnitPhases.ts). Called on
   * every advanced tick from `BattleRoom.update`, right after
   * {@link recordEvents}, so the event stream stays sorted by tick.
   */
  recordUnitPhases(currentTick: number, units: Iterable<UnitRuntime>): void {
    this.phaseTracker.scan(currentTick, units, this.events);
  }

  /**
   * @summary Captures a delta snapshot if the snapshot cadence is due.
   * Otherwise no-op (cost: 1 comparison).
   *
   * Inputs are duck-typed against {@link UnitRuntime} / {@link TowerRuntime}
   * so the simulator owns the canonical types; replay capture only reads.
   * Identity fields (team, maxHp, level, lane, isKing, cell for towers)
   * are recorded once per entity in their first-appearance frame and
   * dropped on subsequent deltas to keep payloads small.
   *
   * `spells` (the simulation's active persistent spells) adds `sp` to the
   * frame and forces a frame on the tick their set changes
   * (ReplaySpellFrames.ts).
   */
  recordSnapshotIfDue(
    currentTick: number,
    units: Iterable<{
      id: number;
      team?: number;
      cell: { x: number; y: number };
      position?: { x: number; y: number };
      hp: number;
      state: string | number;
      laneId?: number;
      stats?: { maxHp?: number; level?: number };
      attackPhase?: number;
      attackPhaseStartTick?: number;
      attackPhaseHitTick?: number;
      attackPhaseEndTick?: number;
      attackLockedTargetCell?: { x: number; y: number } | null;
      attackLockedTargetUnitId?: number | null;
    }>,
    towers: Iterable<{
      id: string;
      team?: number;
      hp: number;
      cell?: { x: number; y: number };
      activated?: boolean;
      config?: { cell?: { x: number; y: number }; isKing?: boolean; laneId?: number | null; maxHp?: number };
    }>,
    spells?: ReadonlyMap<number, ReplaySpellSource>,
  ): void {
    const spellsChanged = spells !== undefined && this.spellTracker.changed(spells);
    if (!spellsChanged && currentTick - this.lastSnapshotTick < this.snapshotIntervalTicks) {
      return;
    }
    this.lastSnapshotTick = currentTick;

    const isKeyframe = this.snapshots.length === 0;

    const unitFrames: UnitFrame[] = [];
    const nextIds = new Set<number>();

    for (const u of units) {
      nextIds.add(u.id);

      const pos = u.position ?? u.cell;
      const x = Math.round(pos.x * POSITION_SCALE);
      const y = Math.round(pos.y * POSITION_SCALE);
      const h = Math.round(u.hp);
      const s = encodeState(u.state);

      // NOTE: facingDir intentionally NOT computed here. The client
      // derives it from the position delta between consecutive frames
      // when playing the replay back - moves the trig off the server
      // hot path and shaves one byte per unit-frame off the payload.

      const last = this.lastUnit.get(u.id);
      const ap = u.attackPhase ?? 0;
      const aps = (u.attackPhaseStartTick ?? 0) | 0;
      const aph = (u.attackPhaseHitTick ?? 0) | 0;
      const ape = (u.attackPhaseEndTick ?? 0) | 0;
      const targetCell = u.attackLockedTargetCell ?? null;
      const atx = targetCell ? targetCell.x | 0 : 0;
      const aty = targetCell ? targetCell.y | 0 : 0;
      const atu = (u.attackLockedTargetUnitId ?? -1) | 0;
      const ia = ap > 0 ? 1 : 0;

      // Skip delta frames where nothing changed.
      if (
        !isKeyframe &&
        last &&
        last.x === x &&
        last.y === y &&
        last.h === h &&
        last.s === s &&
        last.ap === ap &&
        last.aps === aps &&
        last.aph === aph &&
        last.ape === ape &&
        last.atx === atx &&
        last.aty === aty &&
        last.atu === atu
      ) {
        continue;
      }

      const frame: UnitFrame = { i: u.id, x, y, h, s };

      // Identity fields: included only on the FIRST frame for the unit
      // (i.e., no previous snapshot recorded for this id yet). The
      // playback engine accumulates these across deltas.
      if (!last) {
        if (u.team !== undefined) frame.m = u.team | 0;
        if (u.stats?.maxHp !== undefined) frame.mh = Math.round(u.stats.maxHp);
        if (u.stats?.level !== undefined) frame.lv = u.stats.level | 0;
        if (u.laneId !== undefined) frame.ln = u.laneId | 0;
      }

      // Attack-phase block - only included when *something* changed since
      // last frame. Saves a lot of bytes for walking units.
      if (!last || last.ap !== ap) frame.ap = ap;
      if (!last || last.aps !== aps) frame.aps = aps;
      if (!last || last.aph !== aph) frame.aph = aph;
      if (!last || last.ape !== ape) frame.ape = ape;
      if (!last || last.atx !== atx) frame.atx = atx;
      if (!last || last.aty !== aty) frame.aty = aty;
      if (!last || last.atu !== atu) frame.atu = atu;
      if (!last || (last.ia ?? 0) !== ia) frame.ia = ia;

      // Persist a normalized "previous" frame for delta comparison next
      // tick. We store the resolved scalar values so the next frame's
      // comparison is cheap (no optional-chaining at every field).
      this.lastUnit.set(u.id, {
        i: u.id,
        x, y, h, s,
        ap, aps, aph, ape, atx, aty, atu, ia,
      });
      unitFrames.push(frame);
    }

    // Detect despawns: units present in prev frame but missing now.
    let despawned: number[] | undefined;
    if (!isKeyframe) {
      for (const id of this.prevUnitIds) {
        if (!nextIds.has(id)) {
          if (!despawned) despawned = [];
          despawned.push(id);
          this.lastUnit.delete(id);
          this.phaseTracker.forget(id);
        }
      }
    }
    this.prevUnitIds = nextIds;

    const towerFrames: TowerFrame[] = [];
    for (const tw of towers) {
      const h = Math.round(tw.hp);
      const ac = tw.activated === false ? 0 : 1;
      const last = this.lastTower.get(tw.id);
      // Identity fields included only on first appearance.
      const isFirst = !last;
      if (!isFirst && last!.h === h && (last!.ac ?? 1) === ac) continue;

      const frame: TowerFrame = { i: tw.id, h };
      // King dormancy: written on first sight and whenever it flips.
      if (isFirst || (last!.ac ?? 1) !== ac) frame.ac = ac;

      if (isFirst) {
        const cfgCell = tw.config?.cell ?? tw.cell;
        if (tw.team !== undefined) frame.t = tw.team | 0;
        if (cfgCell) {
          frame.cx = cfgCell.x | 0;
          frame.cy = cfgCell.y | 0;
        }
        if (tw.config?.maxHp !== undefined) frame.mh = Math.round(tw.config.maxHp);
        if (tw.config?.isKing !== undefined) frame.k = tw.config.isKing ? 1 : 0;
        if (tw.config?.laneId !== undefined && tw.config.laneId !== null) {
          frame.ln = tw.config.laneId | 0;
        }
      }

      this.lastTower.set(tw.id, { i: tw.id, h, ac });
      towerFrames.push(frame);
    }

    const frame: SnapshotFrame = {
      t: currentTick | 0,
      u: unitFrames,
      w: towerFrames,
    };
    if (isKeyframe) frame.k = 1;
    if (despawned && despawned.length > 0) frame.d = despawned;
    if (spells) {
      const sp = this.spellTracker.capture(spells);
      if (sp) frame.sp = sp;
    }

    this.snapshots.push(frame);
  }

  // ---------- Diagnostics ----------

  inputCount(): number {
    return this.inputs.length;
  }

  eventCount(): number {
    return this.events.length;
  }

  snapshotCount(): number {
    return this.snapshots.length;
  }

  // ---------- Persist ----------

  async persist(totalTicks: number, durationMs: number): Promise<void> {
    const storage = getReplayStorage();
    // Gzip is the safe choice on the Unity client: the bundled Mono
    // runtime ships System.IO.Compression.GZipStream but BrotliStream is
    // either absent or passes the input through uncompressed on older
    // IL2CPP builds. Server-side brotli would be ~20% smaller; the bigger
    // ratio win comes from the delta-schema (identity-once, attack-only-
    // on-change) - those still apply here, so payloads are roughly
    // 30-40% smaller than the original capture format.
    const compression: ReplayCompression = "gzip";

    // We pay the CPU cost on a `setImmediate` so the last few ticks of
    // the room don't see a hiccup.
    await new Promise<void>((resolve) => setImmediate(resolve));

    let inputsPayload: Buffer;
    let eventsPayload: Buffer;
    let snapshotsPayload: Buffer;
    try {
      // Level 9 is the max gzip ratio. Match-end is a non-hot-path so the
      // ~5% extra CPU vs default level 6 is fine for the storage savings.
      const gzOpts = { level: 9 } as const;
      inputsPayload = gzipSync(
        Buffer.from(JSON.stringify(this.inputs), "utf8"),
        gzOpts,
      );
      eventsPayload = gzipSync(
        Buffer.from(JSON.stringify(this.events), "utf8"),
        gzOpts,
      );
      snapshotsPayload = gzipSync(
        Buffer.from(JSON.stringify(this.snapshots), "utf8"),
        gzOpts,
      );
    } catch (err) {
      log.warn(
        { matchId: this.matchId, err: (err as Error)?.message },
        "replay encode failed",
      );
      return;
    }

    try {
      await storage.save({
        matchId: this.matchId,
        seed: this.seed,
        tickRate: this.tickRate,
        totalTicks,
        durationMs,
        compression,
        initialStateJson: this.initialStateJson,
        inputsPayload,
        eventsPayload,
        snapshotsPayload,
        metadata: this.metadata,
        participantUserIds: this.participantUserIds.filter(
          (uid) => Number.isFinite(uid) && uid > 0,
        ),
      });
      log.info(
        {
          matchId: this.matchId,
          inputs: this.inputs.length,
          events: this.events.length,
          snapshots: this.snapshots.length,
          inputBytes: inputsPayload.length,
          eventBytes: eventsPayload.length,
          snapshotBytes: snapshotsPayload.length,
          totalKB: Math.round(
            (inputsPayload.length +
              eventsPayload.length +
              snapshotsPayload.length) /
              1024,
          ),
        },
        "replay persisted",
      );
    } catch (err) {
      log.warn(
        { matchId: this.matchId, err: (err as Error)?.message },
        "replay save failed (non-fatal)",
      );
    }
  }
}

/** Maps the string/numeric UnitState to a uint8 used in the frames. */
function encodeState(state: string | number): number {
  if (typeof state === "number") return state & 0xff;
  switch (state) {
    case "deploying":
      return 1;
    case "walking":
      return 2;
    case "attacking":
      return 3;
    case "dead":
      return 4;
    case "idle":
    default:
      return 0;
  }
}

