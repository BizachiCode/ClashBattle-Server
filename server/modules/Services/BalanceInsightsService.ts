import { MoreThanOrEqual, Repository } from "typeorm";
import { BattleMatch, BattleMatchStatus } from "../../entities/BattleMatch.js";

export interface CardBalanceInsight {
  cardId: string;
  appearances: number;
  matchesSeen: number;
  wins: number;
  losses: number;
  draws: number;
  pickRate: number;
  presenceRate: number;
  winRate: number | null;
}

export interface CardBalanceInsightsResult {
  generatedAt: string;
  filters: {
    days: number;
    minSamples: number;
    limit: number;
    modeId: string | null;
  };
  totals: {
    matches: number;
    deckSnapshots: number;
    deckSlots: number;
  };
  cards: CardBalanceInsight[];
}

interface CardCounter {
  appearances: number;
  matchesSeen: number;
  wins: number;
  losses: number;
  draws: number;
}

export class BalanceInsightsService {
  constructor(private readonly matchRepo: Repository<BattleMatch>) {}

  async getCardInsights(options?: {
    days?: unknown;
    minSamples?: unknown;
    limit?: unknown;
    modeId?: unknown;
  }): Promise<CardBalanceInsightsResult> {
    const days = this.clampInt(options?.days, 1, 365, 30);
    const minSamples = this.clampInt(options?.minSamples, 1, 1000, 20);
    const limit = this.clampInt(options?.limit, 1, 250, 100);
    const modeId = this.normalizeText(options?.modeId, 64);

    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const where = modeId
      ? {
          status: BattleMatchStatus.FINISHED,
          createdAt: MoreThanOrEqual(since),
          modeId,
        }
      : {
          status: BattleMatchStatus.FINISHED,
          createdAt: MoreThanOrEqual(since),
        };

    const matches = await this.matchRepo.find({
      where,
      relations: ["player1", "player2"],
      order: { createdAt: "DESC" },
    });

    const counters = new Map<string, CardCounter>();
    let deckSnapshots = 0;
    let deckSlots = 0;

    for (const match of matches) {
      const p1Deck = this.normalizeDeck(match.player1DeckCardIds);
      const p2Deck = this.normalizeDeck(match.player2DeckCardIds);

      const winnerUserId = match.winnerUserId;
      const p1Id = match.player1?.id ?? null;
      const p2Id = match.player2?.id ?? null;

      const p1Outcome = this.resolveOutcome(winnerUserId, p1Id);
      const p2Outcome = this.resolveOutcome(winnerUserId, p2Id);

      if (p1Deck.length > 0) {
        deckSnapshots += 1;
        deckSlots += p1Deck.length;
        this.consumeDeckCounters(counters, p1Deck, p1Outcome);
      }

      if (p2Deck.length > 0) {
        deckSnapshots += 1;
        deckSlots += p2Deck.length;
        this.consumeDeckCounters(counters, p2Deck, p2Outcome);
      }
    }

    const cards = Array.from(counters.entries())
      .map(([cardId, stats]): CardBalanceInsight => {
        const decisiveSamples = stats.wins + stats.losses;
        return {
          cardId,
          appearances: stats.appearances,
          matchesSeen: stats.matchesSeen,
          wins: stats.wins,
          losses: stats.losses,
          draws: stats.draws,
          pickRate: deckSlots > 0 ? stats.appearances / deckSlots : 0,
          presenceRate: deckSnapshots > 0 ? stats.matchesSeen / deckSnapshots : 0,
          winRate:
            decisiveSamples > 0 ? stats.wins / decisiveSamples : null,
        };
      })
      .filter((card) => card.matchesSeen >= minSamples)
      .sort((a, b) => {
        if (b.matchesSeen !== a.matchesSeen) return b.matchesSeen - a.matchesSeen;
        return b.pickRate - a.pickRate;
      })
      .slice(0, limit);

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
        minSamples,
        limit,
        modeId,
      },
      totals: {
        matches: matches.length,
        deckSnapshots,
        deckSlots,
      },
      cards,
    };
  }

  private consumeDeckCounters(
    counters: Map<string, CardCounter>,
    deck: string[],
    outcome: "win" | "loss" | "draw",
  ): void {
    const uniqueInDeck = new Set<string>();

    for (const cardId of deck) {
      let bucket = counters.get(cardId);
      if (!bucket) {
        bucket = {
          appearances: 0,
          matchesSeen: 0,
          wins: 0,
          losses: 0,
          draws: 0,
        };
        counters.set(cardId, bucket);
      }

      bucket.appearances += 1;
      uniqueInDeck.add(cardId);
    }

    for (const cardId of uniqueInDeck) {
      const bucket = counters.get(cardId);
      if (!bucket) continue;

      bucket.matchesSeen += 1;
      if (outcome === "win") bucket.wins += 1;
      else if (outcome === "loss") bucket.losses += 1;
      else bucket.draws += 1;
    }
  }

  private resolveOutcome(
    winnerUserId: number | null,
    sideUserId: number | null,
  ): "win" | "loss" | "draw" {
    if (!winnerUserId || !sideUserId) return "draw";
    return winnerUserId === sideUserId ? "win" : "loss";
  }

  private normalizeDeck(rawDeck: unknown): string[] {
    if (!Array.isArray(rawDeck)) return [];

    const out: string[] = [];
    for (const value of rawDeck) {
      if (typeof value !== "string") continue;
      const cardId = value.trim();
      if (!cardId) continue;
      if (cardId.length > 64) continue;
      out.push(cardId);
    }
    return out;
  }

  private normalizeText(value: unknown, maxLen: number): string | null {
    if (typeof value !== "string") return null;
    const normalized = value.trim();
    if (!normalized) return null;
    return normalized.slice(0, maxLen);
  }

  private clampInt(
    value: unknown,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  }
}
