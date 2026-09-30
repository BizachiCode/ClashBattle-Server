// src/modules/Matchmaking/PairingSelection.ts

import { isClanWarModeId } from "../ClanWar/ClanWarModes.js";

/** The ticket fields the pairing pass reads (kept DB-free so it can be unit tested). */
export interface PairableTicket {
  id: number;
  modeId: string;
  arenaId: string;
  trophies: number;
  createdAt: Date | string;
  /** Clan captured at clan war enqueue; null for ladder tickets. */
  clanWarClanId?: number | null;
}

export interface PairingSelectionOptions {
  nowMs: number;
  /** Base trophy window (matchmaking_settings.trophyTolerance). */
  baseTolerance: number;
  /** Window growth per queued second. */
  expansionPerSecond: number;
  /** SameArena matching: tickets only pair inside their arena. */
  sameArenaOnly: boolean;
  /** Upper bound on pairs returned. */
  maxPairs: number;
}

export function ticketAgeMs(ticket: PairableTicket, nowMs: number): number {
  const createdAt =
    ticket.createdAt instanceof Date
      ? ticket.createdAt.getTime()
      : new Date(ticket.createdAt).getTime();
  if (!Number.isFinite(createdAt)) return 0;
  return Math.max(0, nowMs - createdAt);
}

/** Trophy window of one ticket: base + expansion over queue time. */
export function ticketTolerance(
  ticket: PairableTicket,
  options: Pick<PairingSelectionOptions, "nowMs" | "baseTolerance" | "expansionPerSecond">,
): number {
  const seconds = ticketAgeMs(ticket, options.nowMs) / 1000;
  return Math.floor(options.baseTolerance + options.expansionPerSecond * seconds);
}

/**
 * Tickets that must never share a match even inside the same queue group:
 * two members of the same clan in a clan war battle would farm fame for
 * their own clan.
 */
export function canShareMatch(a: PairableTicket, b: PairableTicket): boolean {
  if (!isClanWarModeId(a.modeId)) return true;
  const clanA = a.clanWarClanId ?? null;
  const clanB = b.clanWarClanId ?? null;
  return clanA === null || clanB === null || clanA !== clanB;
}

/** Queue group key: exact modeId, plus arenaId in SameArena mode. */
export function pairingGroupKey(ticket: PairableTicket, sameArenaOnly: boolean): string {
  return sameArenaOnly ? `${ticket.modeId}|${ticket.arenaId}` : ticket.modeId;
}

/**
 * @summary Picks the pairs for one tick.
 *
 * `tickets` must be ordered by createdAt ASC. Grouping by exact modeId keeps
 * clan war tickets among themselves. Inside a group it is first come, first
 * served with the closest-trophy opponent whose gap fits `max(tolA, tolB)`
 * (either side's window is enough).
 */
export function selectPairs<T extends PairableTicket>(
  tickets: T[],
  options: PairingSelectionOptions,
): Array<[T, T]> {
  const tolerance = new Map<number, number>();
  for (const ticket of tickets) {
    tolerance.set(ticket.id, ticketTolerance(ticket, options));
  }

  const groups = new Map<string, T[]>();
  for (const ticket of tickets) {
    const key = pairingGroupKey(ticket, options.sameArenaOnly);
    const group = groups.get(key);
    if (group) group.push(ticket);
    else groups.set(key, [ticket]);
  }

  const maxPairs = Math.max(0, Math.floor(options.maxPairs));
  const pairs: Array<[T, T]> = [];
  const takenIds = new Set<number>();

  outer: for (const group of groups.values()) {
    for (let i = 0; i < group.length; i++) {
      if (pairs.length >= maxPairs) break outer;

      const a = group[i];
      if (takenIds.has(a.id)) continue;

      const tolA = tolerance.get(a.id) ?? 0;
      let best: T | null = null;
      let bestDiff = Number.POSITIVE_INFINITY;

      for (let j = i + 1; j < group.length; j++) {
        const b = group[j];
        if (takenIds.has(b.id)) continue;
        if (!canShareMatch(a, b)) continue;

        const diff = Math.abs(a.trophies - b.trophies);
        if (diff > Math.max(tolA, tolerance.get(b.id) ?? 0)) continue;
        if (diff >= bestDiff) continue;

        best = b;
        bestDiff = diff;
        if (diff === 0) break;
      }

      if (!best) continue;

      takenIds.add(a.id);
      takenIds.add(best.id);
      pairs.push([a, best]);
    }
  }

  return pairs;
}
