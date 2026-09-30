// src/rooms/BattleRoom/BattleRoomBot.ts

import { BattleMatch } from "../../entities/BattleMatch.js";
import {
  BattleSession,
  PlayerUnitLevelSnapshot,
} from "../../modules/BattleSimulation/Session/BattleSession.js";
import { BattleTuning } from "../../modules/BattleSimulation/Session/BattleTuning.js";
import { BattleTeam, GridCoord } from "../../modules/BattleSimulation/Session/BattleTypes.js";

/**
 * Bot play style (`BattleBotDatabase` BotProfile.personality, exported in
 * bots.json and stored on the match). Offline mirror:
 * `Offline/Bots/OfflineBattleSimulator.Bot.cs` - keep both in sync.
 *  - Balanced   : plays on its think timer on the first legal random cell.
 *  - Aggressive : thinks faster (x botAggressiveThinkMultiplier) and drops
 *                 troops / buildings on the legal cell closest to the enemy king.
 *  - Defensive  : holds elixir until botDefensiveMinElixir unless an enemy troop
 *                 is on its half, and drops troops / buildings near its own king.
 * Spells always go to a random in-bounds cell.
 */
export type BotPersonality = "Balanced" | "Aggressive" | "Defensive";

export function parseBotPersonality(raw: unknown): BotPersonality {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "aggressive") return "Aggressive";
  if (value === "defensive") return "Defensive";
  return "Balanced";
}

/**
 * Card levels of the bot seat: the bot deck levels stored on the match (the
 * BotProfile deck of bots.json). Empty for a human opponent.
 */
export function botUnitLevels(match: BattleMatch): PlayerUnitLevelSnapshot[] {
  if (!match.isBotMatch) return [];
  return (match.botDeck ?? [])
    .filter((c) => !!c && typeof c.unitId === "string" && c.unitId.length > 0)
    .map((c) => ({ unitId: c.unitId, level: Math.max(1, Math.floor(Number(c.level) || 1)) }));
}

/**
 * One server-side bot seat: hand of the first 4 cards of a shuffled deck
 * (avoiding the card it just played), the played card rotates to the back.
 * Every card goes through BattleSession.playCard, so bots obey the exact
 * player rules (intro lock, elixir, placement).
 */
export class BattleRoomBot {
  private readonly deck: string[];
  private lastPlayedCardId: string | null = null;
  private thinkCooldownSeconds: number;

  constructor(
    private readonly session: BattleSession,
    private readonly team: BattleTeam,
    /** User id playCard receives (-1 = the bot seat of a bot match). */
    private readonly actingUserId: number,
    deckCardIds: string[] | null | undefined,
    readonly personality: BotPersonality,
    private readonly tuning: BattleTuning,
    private readonly random: () => number = Math.random,
  ) {
    this.deck = BattleRoomBot.shuffled(deckCardIds ?? [], random);
    this.thinkCooldownSeconds = this.nextThinkSeconds();
  }

  /** Advances the think timer; plays at most one card per think. */
  tick(deltaSeconds: number): void {
    this.thinkCooldownSeconds -= deltaSeconds;
    if (this.thinkCooldownSeconds > 0) return;
    this.thinkCooldownSeconds = this.nextThinkSeconds();

    if (this.deck.length === 0) return;
    if (this.session.sim.elapsedSeconds < this.tuning.initialCardPlayDelaySeconds) return;

    if (
      this.personality === "Defensive" &&
      this.session.getElixirForUser(this.actingUserId) < this.tuning.botDefensiveMinElixir &&
      !this.isEnemyTroopOnOwnHalf()
    ) {
      return;
    }

    for (const idx of this.handCandidates()) {
      const unitId = this.deck[idx];
      if (!unitId) continue;

      const cell = this.pickCell(unitId);
      if (!cell) continue;

      try {
        this.session.playCard(this.actingUserId, unitId, 0, cell.x, cell.y);
      } catch {
        continue; // not enough elixir yet (or a rule the sample missed): next card
      }

      this.deck.splice(idx, 1);
      this.deck.push(unitId);
      this.lastPlayedCardId = unitId;
      return;
    }
  }

  private nextThinkSeconds(): number {
    const { botThinkMinSeconds: min, botThinkMaxSeconds: max } = this.tuning;
    const seconds = min + this.random() * Math.max(0, max - min);
    return this.personality === "Aggressive"
      ? seconds * this.tuning.botAggressiveThinkMultiplier
      : seconds;
  }

  /** Hand indices in random order, the card just played last (only when there are others). */
  private handCandidates(): number[] {
    const handSize = Math.min(4, this.deck.length);
    const candidates: number[] = [];
    const fallback: number[] = [];
    for (let i = 0; i < handSize; i++) {
      if (this.deck[i] === this.lastPlayedCardId && this.deck.length > 1) fallback.push(i);
      else candidates.push(i);
    }
    const pool = candidates.length > 0 ? candidates : fallback;
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool;
  }

  /** Samples botMaxPlacementAttempts random cells and ranks the legal ones by personality. */
  private pickCell(unitId: string): GridCoord | null {
    const map = this.session.sim.map;
    const width = Math.max(1, map.width | 0);
    const height = Math.max(1, map.height | 0);
    const isSpell = this.session.isSpellCard(unitId);
    const target =
      isSpell || this.personality === "Balanced"
        ? null
        : this.kingCell(this.personality === "Aggressive" ? this.enemyTeam() : this.team);

    let best: GridCoord | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < this.tuning.botMaxPlacementAttempts; attempt++) {
      const cell = {
        x: Math.floor(this.random() * width),
        y: Math.floor(this.random() * height),
      };
      if (!this.session.isCardPlacementLegal(this.team, unitId, cell.x, cell.y)) continue;
      if (!target) return cell;
      const dist = (cell.x - target.x) ** 2 + (cell.y - target.y) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = cell;
      }
    }
    return best;
  }

  /** True when a live enemy troop stands closer to this bot's king than to its own. */
  private isEnemyTroopOnOwnHalf(): boolean {
    const own = this.kingCell(this.team);
    const enemy = this.kingCell(this.enemyTeam());
    if (!own || !enemy) return false;
    for (const unit of this.session.sim.units.values()) {
      if (unit.team === this.team || unit.hp <= 0 || unit.stats.isBuilding) continue;
      const p = unit.position;
      const toOwn = (p.x - own.x) ** 2 + (p.y - own.y) ** 2;
      const toEnemy = (p.x - enemy.x) ** 2 + (p.y - enemy.y) ** 2;
      if (toOwn < toEnemy) return true;
    }
    return false;
  }

  private kingCell(team: BattleTeam): GridCoord | null {
    for (const tower of this.session.sim.towers.values()) {
      if (tower.team === team && tower.config.isKing) return tower.config.cell;
    }
    return null;
  }

  private enemyTeam(): BattleTeam {
    return this.team === BattleTeam.Player1 ? BattleTeam.Player2 : BattleTeam.Player1;
  }

  private static shuffled(source: string[], random: () => number): string[] {
    const out = [...source];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
}
