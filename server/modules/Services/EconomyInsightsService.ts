import { MoreThanOrEqual, Repository } from "typeorm";
import { PlayerLootboxLog } from "../../entities/PlayerLootboxLog.js";
import { PlayerShopPurchaseLog } from "../../entities/PlayerShopPurchaseLog.js";

export interface EconomyOverviewResult {
  generatedAt: string;
  filters: {
    days: number;
  };
  totals: {
    purchases: number;
    uniqueBuyers: number;
    lootboxesOpened: number;
    totalSoftSpend: number;
  };
  spendByCurrency: Array<{
    currencyId: string;
    amount: number;
  }>;
  purchasesByOfferType: Array<{
    offerType: string;
    count: number;
    spend: number;
  }>;
  topSections: Array<{
    sectionId: string;
    count: number;
  }>;
  topCardPurchases: Array<{
    unitId: string;
    count: number;
  }>;
  topLootboxes: Array<{
    lootboxId: string;
    count: number;
    source: string | null;
  }>;
}

export class EconomyInsightsService {
  constructor(
    private readonly purchaseLogRepo: Repository<PlayerShopPurchaseLog>,
    private readonly lootboxLogRepo: Repository<PlayerLootboxLog>,
  ) {}

  async getOverview(options?: {
    days?: unknown;
  }): Promise<EconomyOverviewResult> {
    const days = this.clampInt(options?.days, 1, 365, 30);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const purchases = await this.purchaseLogRepo.find({
      where: { createdAt: MoreThanOrEqual(since) },
      relations: ["user"],
      order: { createdAt: "DESC" },
      take: 100000,
    });

    const lootboxes = await this.lootboxLogRepo.find({
      where: { createdAt: MoreThanOrEqual(since) },
      order: { createdAt: "DESC" },
      take: 100000,
    });

    const uniqueBuyers = new Set<number>();
    const spendByCurrency = new Map<string, number>();
    const offerTypeCount = new Map<string, { count: number; spend: number }>();
    const sectionCount = new Map<string, number>();
    const cardCount = new Map<string, number>();
    let totalSoftSpend = 0;

    for (const purchase of purchases) {
      if (purchase.user?.id) {
        uniqueBuyers.add(purchase.user.id);
      }

      if (purchase.priceAmount > 0) {
        totalSoftSpend += purchase.priceAmount;
      }

      const currencyId = purchase.priceCurrencyId ?? "unknown";
      spendByCurrency.set(
        currencyId,
        (spendByCurrency.get(currencyId) ?? 0) + Math.max(0, purchase.priceAmount),
      );

      const offerType = purchase.offerType ?? "unknown";
      const offerBucket = offerTypeCount.get(offerType) ?? { count: 0, spend: 0 };
      offerBucket.count += 1;
      offerBucket.spend += Math.max(0, purchase.priceAmount);
      offerTypeCount.set(offerType, offerBucket);

      const sectionId = purchase.sectionId ?? "unknown";
      sectionCount.set(sectionId, (sectionCount.get(sectionId) ?? 0) + 1);

      if (purchase.unitId) {
        cardCount.set(purchase.unitId, (cardCount.get(purchase.unitId) ?? 0) + 1);
      }
    }

    const lootboxCount = new Map<string, number>();
    for (const entry of lootboxes) {
      const key = `${entry.lootboxId}::${entry.source ?? ""}`;
      lootboxCount.set(key, (lootboxCount.get(key) ?? 0) + 1);
    }

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
      },
      totals: {
        purchases: purchases.length,
        uniqueBuyers: uniqueBuyers.size,
        lootboxesOpened: lootboxes.length,
        totalSoftSpend,
      },
      spendByCurrency: Array.from(spendByCurrency.entries())
        .map(([currencyId, amount]) => ({
          currencyId,
          amount,
        }))
        .sort((a, b) => b.amount - a.amount),
      purchasesByOfferType: Array.from(offerTypeCount.entries())
        .map(([offerType, value]) => ({
          offerType,
          count: value.count,
          spend: value.spend,
        }))
        .sort((a, b) => b.count - a.count),
      topSections: this.mapSectionRows(sectionCount).slice(0, 20),
      topCardPurchases: this.mapUnitRows(cardCount).slice(0, 20),
      topLootboxes: Array.from(lootboxCount.entries())
        .map(([key, count]) => {
          const [lootboxId, source] = key.split("::");
          return {
            lootboxId,
            count,
            source: source && source.length > 0 ? source : null,
          };
        })
        .sort((a, b) => b.count - a.count)
        .slice(0, 20),
    };
  }

  private mapSectionRows(
    input: Map<string, number>,
  ): Array<{ sectionId: string; count: number }> {
    return Array.from(input.entries())
      .map(([sectionId, count]) => ({ sectionId, count }))
      .sort((a, b) => Number(b.count) - Number(a.count));
  }

  private mapUnitRows(
    input: Map<string, number>,
  ): Array<{ unitId: string; count: number }> {
    return Array.from(input.entries())
      .map(([unitId, count]) => ({ unitId, count }))
      .sort((a, b) => Number(b.count) - Number(a.count));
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
