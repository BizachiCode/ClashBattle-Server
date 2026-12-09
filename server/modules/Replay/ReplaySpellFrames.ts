// src/modules/Replay/ReplaySpellFrames.ts

/**
 * @summary Replay recording of the room's persistent spells (`state.spells`,
 * the rolling Log), the same fields BattleRoomStateSynchronizer replicates as
 * SpellViewState. They travel in the snapshot frames under `sp`.
 *
 * `sp` is the COMPLETE list of active spells at that frame. It is written
 * while any spell is active, plus once as an empty list on the first frame
 * after the last one ended; no `sp` means "unchanged" (nothing active). The
 * capture also forces a frame on the tick the set of active spells changes,
 * so a log appears on its cast tick and leaves on its last tick instead of up
 * to one snapshot interval late.
 *
 * Keys (short, like the rest of the frame):
 *   i   : spell runtime id       sid : spellId (UnitData id of the card)
 *   m   : team                   x/y : position in cells x100
 *   dx/dy : direction x1000      e/du: elapsed / duration in ms
 *
 * Compatibility: replays recorded before this module have no `sp` and play
 * back without persistent spells; older clients ignore the key. Client
 * mirror: ReplaySpellFrames.cs (offline recording + playback).
 *
 * Cost: one size comparison per tick while no spell is active.
 */
export interface SpellFrame {
  i: number;
  sid: string;
  m: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  e: number;
  du: number;
}

/** The ActiveSpellRuntime fields the capture reads (duck-typed). */
export interface ReplaySpellSource {
  id: number;
  team: number;
  spellId: string;
  posX: number;
  posY: number;
  dirX: number;
  dirY: number;
  elapsed: number;
  duration: number;
}

export function toSpellFrame(spell: ReplaySpellSource): SpellFrame {
  return {
    i: spell.id | 0,
    sid: spell.spellId ?? "",
    m: spell.team | 0,
    x: Math.round(spell.posX * 100),
    y: Math.round(spell.posY * 100),
    dx: Math.round(spell.dirX * 1000),
    dy: Math.round(spell.dirY * 1000),
    e: Math.round(spell.elapsed * 1000),
    du: Math.round(spell.duration * 1000),
  };
}

/**
 * @summary Per-match spell state owned by ReplayCapture: the ids written in
 * the last `sp`, to detect a change and to know when one empty `sp` is owed.
 */
export class ReplaySpellTracker {
  private readonly lastIds = new Set<number>();

  /** True when the active spell ids differ from the last recorded `sp`. */
  changed(spells: ReadonlyMap<number, ReplaySpellSource>): boolean {
    if (spells.size !== this.lastIds.size) return true;
    if (spells.size === 0) return false;
    for (const id of spells.keys()) {
      if (!this.lastIds.has(id)) return true;
    }
    return false;
  }

  /** The `sp` of a frame written now, or undefined when nothing was or is active. */
  capture(spells: ReadonlyMap<number, ReplaySpellSource>): SpellFrame[] | undefined {
    if (spells.size === 0 && this.lastIds.size === 0) return undefined;

    this.lastIds.clear();
    const frames: SpellFrame[] = [];
    for (const spell of spells.values()) {
      this.lastIds.add(spell.id);
      frames.push(toSpellFrame(spell));
    }
    return frames;
  }
}
