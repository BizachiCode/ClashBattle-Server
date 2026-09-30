// src/modules/BattleSimulation/Buildings/BuildingConfigParser.ts

import { UnitBuildingConfig } from "../../DTOs/UnitConfigDTO.js";
import {
  InfernoStageRuntime,
  UnitBuildingRules,
} from "../Session/BattleTypes.js";

/** Largest footprint side the engine accepts (cells). */
export const MAX_FOOTPRINT_SIDE = 4;

/**
 * @summary units.json `building` block -> runtime {@link UnitBuildingRules}.
 *
 * Called by BattleSession.buildRuntimeStats for buildings only. Tolerant by
 * design, like the ability parser: every field may be missing in an older
 * export and falls back to "rule off" (1×1 footprint, no decay, no dead zone,
 * null hidden / inferno / elixir blocks). Returns null when no rule is on, so
 * plain buildings carry no extra data at all.
 */
export function parseBuildingRules(
  raw: UnitBuildingConfig | null | undefined,
): UnitBuildingRules | null {
  if (!raw || typeof raw !== "object") return null;

  const num = (value: unknown, fallback: number, min = 0): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, n) : fallback;
  };
  const side = (value: unknown): number =>
    Math.min(MAX_FOOTPRINT_SIDE, Math.max(1, Math.round(num(value, 1, 1))));

  const out: UnitBuildingRules = {
    footprintWidth: side(raw.footprintWidth),
    footprintHeight: side(raw.footprintHeight),
    decayHpOverLifetime: raw.decayHpOverLifetime === true,
    minAttackRangeCells: num(raw.minAttackRangeCells, 0),
  };
  let any =
    out.footprintWidth > 1 ||
    out.footprintHeight > 1 ||
    out.decayHpOverLifetime ||
    out.minAttackRangeCells > 0;

  if (raw.hidden && typeof raw.hidden === "object") {
    const h = raw.hidden;
    out.hidden = {
      revealRangeCells: num(h.revealRangeCells, 0),
      popupSeconds: num(h.popupSeconds, 0.4),
      sinkSeconds: num(h.sinkSeconds, 0.4),
      hideDelaySeconds: num(h.hideDelaySeconds, 0.6),
    };
    any = true;
  }

  if (raw.inferno && typeof raw.inferno === "object") {
    const stages = normalizeInfernoStages(raw.inferno.stages);
    if (stages.length > 0) {
      out.inferno = {
        stages,
        resetOnStun: raw.inferno.resetOnStun !== false,
        resetGraceSeconds: num(raw.inferno.resetGraceSeconds, 0),
      };
      any = true;
    }
  }

  if (raw.elixirCollector && typeof raw.elixirCollector === "object") {
    const e = raw.elixirCollector;
    const amount = num(e.amount, 1);
    if (amount > 0) {
      out.elixirCollector = {
        intervalSeconds: num(e.intervalSeconds, 8.5, 0.1),
        firstIntervalSeconds: num(e.firstIntervalSeconds, 0),
        amount,
      };
      any = true;
    }
  }

  return any ? out : null;
}

/**
 * Sorts the stages by time, forces the first one to start at 0 s and floors
 * the multipliers at 0, so a hand-edited export can never produce a ramp that
 * skips its opening stage.
 */
function normalizeInfernoStages(raw: unknown): InfernoStageRuntime[] {
  if (!Array.isArray(raw)) return [];
  const stages: InfernoStageRuntime[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const s = entry as { afterSeconds?: unknown; damageMultiplier?: unknown };
    const after = Number(s.afterSeconds);
    const mult = Number(s.damageMultiplier);
    stages.push({
      afterSeconds: Number.isFinite(after) ? Math.max(0, after) : 0,
      damageMultiplier: Number.isFinite(mult) ? Math.max(0, mult) : 1,
    });
  }
  // Stable sort by time (insertion order breaks ties -> deterministic).
  stages.sort((a, b) => a.afterSeconds - b.afterSeconds);
  if (stages.length > 0) stages[0].afterSeconds = 0;
  return stages;
}
