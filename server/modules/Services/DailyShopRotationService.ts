// src/modules/Services/DailyShopRotationService.ts

import { MoreThanOrEqual, Repository } from "typeorm";

import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerShopPurchaseLog } from "../../entities/PlayerShopPurchaseLog.js";

import { ArenaStore } from "../Store/ArenaStore.js";
import { DataStore } from "../Store/DataStore.js";
import {
  DAY_MS,
  cardOfferTotalPrice,
  dailyRotationSeed,
  isWeekendDay,
  pickRotation,
  rollSlotCopies,
  slotCopiesSeed,
  utcDayIndex,
} from "./DailyShopRotationMath.js";

import {
  ShopCardOfferConfig,
  ShopCardRotationConfig,
  ShopSectionConfig,
} from "../DTOs/ShopConfigDTO.js";
import {
  DailyShopLimitDTO,
  DailyShopSectionDTO,
  DailyShopStateDTO,
} from "../DTOs/DailyShopDTO.js";
import { ShopOfferKind } from "../DTOs/ShopPurchaseDTO.js";

const DAILY_SHOP_SAVE_VERSION = 1;

/** Shape of player_progress.dailyShopStateJson. */
interface DailyShopSaveState {
  version: number;
  /** UTC day index these rotations were rolled for. */
  dayIndex: number;
  /** sectionId -> the unit ids rolled for that section today, in draw order. */
  sections: Record<string, string[]>;
}

/** Everything the roll needs to know about the player, read once. */
interface RotationContext {
  /** PlayerProfile.level. */
  playerLevel: number;
  /** Arena index from BEST trophies - dropping trophies never shrinks the pool. */
  bestArenaIndex: number;
}

/** One rotation slot as it is sold today (before purchase counts). */
export interface ResolvedRotationSlot {
  offer: ShopCardOfferConfig;
  unitId: string;
  /** Copies granted per purchase. */
  copies: number;
  /** Total price per purchase (0 for the free slot). */
  price: number;
  currencyId: string;
  free: boolean;
  /** Purchases allowed per UTC day (0 = unlimited). */
  purchaseLimit: number;
}

/** Log columns a purchase limit is counted by. */
export interface PurchaseCountKey {
  unitId?: string;
  lootboxId?: string;
  currencyId?: string;
  packAmount?: number;
}

function countKey(sectionId: string, offerType: string, itemId: string): string {
  return `${sectionId}|${offerType}|${itemId}`;
}

/**
 * DailyShopRotationService:
 * Server-authoritative daily card shop - picks WHICH cards each player can buy
 * today out of the candidate pool authored in Unity (shop.json), with the
 * copies and price of each slot, and counts today's purchases for every
 * limited offer. All limits reset at 00:00 UTC.
 *
 * <p>The draw is seeded by (userId, utcDay, sectionId), so it is reproducible - 
 * but the picked unit ids are still PERSISTED on player_progress. The eligible
 * pool depends on the player's arena and level, so a live re-derivation would
 * let a player reroll the shop by winning one match. Persisted, the slots hold
 * until midnight UTC. Copies are drawn per slot from their own seed, so they
 * never depend on the draw order.</p>
 */
export class DailyShopRotationService {
  constructor(
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly profileRepo: Repository<PlayerProfile>,
    private readonly purchaseLogRepo: Repository<PlayerShopPurchaseLog>,
  ) {}

  // ════════════════════════════════════════════
  //  STATE
  // ════════════════════════════════════════════

  /**
   * Today's rotation for every daily section plus the daily counters of every
   * limited non-rotation offer. Rolls the rotation on the first read of the day.
   */
  async getStateForUser(userId: number): Promise<DailyShopStateDTO> {
    const nowMs = Date.now();
    const dayIndex = utcDayIndex(nowMs);
    const rotationSections = this.getDailySections();

    const save = await this.ensureRotation(userId, rotationSections, dayIndex);
    const counts = await this.loadTodayCounts(userId, dayIndex);

    const sections: DailyShopSectionDTO[] = rotationSections.map((section) => ({
      sectionId: section.sectionId,
      slots: this.resolveSlots(
        userId,
        section,
        save.sections[section.sectionId] ?? [],
        dayIndex,
      ).map((slot) => {
        const purchasedToday =
          counts.get(countKey(section.sectionId, "Card", slot.unitId)) ?? 0;
        return {
          unitId: slot.unitId,
          copies: slot.copies,
          price: slot.price,
          currencyId: slot.currencyId,
          purchasedToday,
          purchaseLimit: slot.purchaseLimit,
          soldOut: slot.purchaseLimit > 0 && purchasedToday >= slot.purchaseLimit,
          free: slot.free,
        };
      }),
    }));

    return {
      dayIndex,
      nextResetUtcMs: (dayIndex + 1) * DAY_MS,
      nowUtcMs: nowMs,
      sections,
      limits: this.buildLimits(counts),
    };
  }

  /**
   * The slot `unitId` holds in today's rotation of `section`, or null when the
   * card is not on sale today. The purchase path charges and grants exactly
   * what this returns - the same numbers GET /player/shop/daily shows.
   */
  async getTodaySlot(
    userId: number,
    section: ShopSectionConfig,
    unitId: string,
  ): Promise<ResolvedRotationSlot | null> {
    if (!section?.isDailyCardRotationSection || !section.cardRotation) return null;

    const dayIndex = utcDayIndex(Date.now());
    const save = await this.ensureRotation(userId, [section], dayIndex);
    const slots = this.resolveSlots(
      userId,
      section,
      save.sections[section.sectionId] ?? [],
      dayIndex,
    );

    return slots.find((slot) => slot.unitId === unitId) ?? null;
  }

  /** Purchases of one offer since midnight UTC. Only the defined key columns filter. */
  async countPurchasesToday(
    userId: number,
    sectionId: string,
    offerType: ShopOfferKind,
    key: PurchaseCountKey,
    dayIndex = utcDayIndex(Date.now()),
  ): Promise<number> {
    const where: Record<string, unknown> = {
      user: { id: userId },
      sectionId,
      offerType,
      createdAt: MoreThanOrEqual(new Date(dayIndex * DAY_MS)),
    };
    if (key.unitId !== undefined) where.unitId = key.unitId;
    if (key.lootboxId !== undefined) where.lootboxId = key.lootboxId;
    if (key.currencyId !== undefined) where.currencyId = key.currencyId;
    if (key.packAmount !== undefined) where.packAmount = key.packAmount;

    return this.purchaseLogRepo.count({ where: where as any });
  }

  // ════════════════════════════════════════════
  //  SLOTS & LIMITS
  // ════════════════════════════════════════════

  /**
   * Turns the saved unit ids into sellable slots, dropping any id the config
   * no longer carries. A pool edited mid-day shrinks the shop rather than
   * rerolling it.
   */
  private resolveSlots(
    userId: number,
    section: ShopSectionConfig,
    unitIds: string[],
    dayIndex: number,
  ): ResolvedRotationSlot[] {
    const byUnitId = new Map<string, ShopCardOfferConfig>();
    for (const offer of section.cardRotation?.candidateOffers ?? []) {
      if (offer?.unitId && !byUnitId.has(offer.unitId)) byUnitId.set(offer.unitId, offer);
    }

    const freeUnitId = this.resolveFreeSlotUnitId(section, unitIds, byUnitId);
    const slots: ResolvedRotationSlot[] = [];

    for (const unitId of unitIds) {
      const offer = byUnitId.get(unitId);
      if (!offer || slots.some((s) => s.unitId === unitId)) continue;

      // Identity AND position: only the first shown slot can be the freebie.
      const free = freeUnitId !== null && unitId === freeUnitId && slots.length === 0;
      const copies = rollSlotCopies(
        offer,
        slotCopiesSeed(userId, dayIndex, section.sectionId, unitId),
      );

      slots.push({
        offer,
        unitId,
        copies,
        price: cardOfferTotalPrice(offer, copies, free),
        currencyId: offer.price?.currencyId ?? "",
        free,
        purchaseLimit: Math.max(0, Math.floor(Number(offer.purchaseLimit ?? 0))),
      });
    }

    return slots;
  }

  /**
   * The one unit id that is free today, or null: the first saved id the pool
   * still carries, and only when its rarity is allowed in the free slot.
   * Without the rarity check, a failed restricted draw (no Common/Rare in the
   * pool) would hand out a free legendary.
   */
  private resolveFreeSlotUnitId(
    section: ShopSectionConfig,
    unitIds: string[],
    pool: Map<string, ShopCardOfferConfig>,
  ): string | null {
    const rotation = section.cardRotation;
    if (!rotation?.firstSlotFree) return null;

    const allowed = rotation.firstSlotRarities ?? [];
    for (const unitId of unitIds) {
      const offer = pool.get(unitId);
      if (!offer) continue;
      if (allowed.length > 0 && !allowed.includes(offer.rarity ?? "")) return null;
      return unitId;
    }

    return null;
  }

  /** Every fixed card / lootbox offer with a daily purchase limit. */
  private buildLimits(counts: Map<string, number>): DailyShopLimitDTO[] {
    const limits: DailyShopLimitDTO[] = [];
    const seen = new Set<string>();

    const push = (sectionId: string, offerType: ShopOfferKind, itemId: string, rawLimit: unknown) => {
      const purchaseLimit = Math.max(0, Math.floor(Number(rawLimit ?? 0)));
      if (!itemId || purchaseLimit <= 0) return;

      const key = countKey(sectionId, offerType, itemId);
      if (seen.has(key)) return;
      seen.add(key);

      const purchasedToday = counts.get(key) ?? 0;
      limits.push({
        sectionId,
        offerType,
        itemId,
        purchasedToday,
        purchaseLimit,
        soldOut: purchasedToday >= purchaseLimit,
      });
    };

    for (const section of DataStore.getShopSections()) {
      if (!section?.sectionId) continue;
      for (const offer of section.fixedCardOffers ?? []) {
        push(section.sectionId, "Card", offer?.unitId, offer?.purchaseLimit);
      }
      for (const offer of section.lootboxOffers ?? []) {
        push(section.sectionId, "Lootbox", offer?.lootboxId, offer?.purchaseLimit);
      }
    }

    return limits;
  }

  /** Today's card/lootbox purchase counts, keyed by section|offerType|itemId. One query. */
  private async loadTodayCounts(
    userId: number,
    dayIndex: number,
  ): Promise<Map<string, number>> {
    const rows = await this.purchaseLogRepo.find({
      select: { id: true, sectionId: true, offerType: true, unitId: true, lootboxId: true },
      where: {
        user: { id: userId },
        createdAt: MoreThanOrEqual(new Date(dayIndex * DAY_MS)),
      } as any,
    });

    const counts = new Map<string, number>();
    for (const row of rows) {
      const itemId =
        row.offerType === "Card" ? row.unitId :
        row.offerType === "Lootbox" ? row.lootboxId :
        null;
      if (!itemId) continue;

      const key = countKey(row.sectionId, row.offerType, itemId);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    return counts;
  }

  // ════════════════════════════════════════════
  //  ROLL
  // ════════════════════════════════════════════

  /**
   * Returns the saved rotation for `dayIndex`, rolling and persisting the
   * sections it lacks. Runs under a row lock so two shop opens racing on app
   * start cannot roll two different rotations.
   */
  private async ensureRotation(
    userId: number,
    sections: ShopSectionConfig[],
    dayIndex: number,
  ): Promise<DailyShopSaveState> {
    if (sections.length === 0) {
      return { version: DAILY_SHOP_SAVE_VERSION, dayIndex, sections: {} };
    }

    return this.progressRepo.manager.transaction(async (manager) => {
      const progressRepo = manager.getRepository(PlayerProgress);
      const progress = await progressRepo.findOne({
        where: { user: { id: userId } } as any,
        lock: { mode: "pessimistic_write" },
      });

      const save = this.deserialize(progress?.dailyShopStateJson, dayIndex);

      const missing = sections.filter(
        (s) => !Array.isArray(save.sections[s.sectionId]),
      );
      if (missing.length === 0) return save;

      const ctx = await this.resolveContext(
        userId,
        progress,
        manager.getRepository(PlayerProfile),
      );
      for (const section of missing) {
        save.sections[section.sectionId] = this.rollSection(userId, section, dayIndex, ctx);
      }

      // No progress row yet: roll for the response but do not create a row
      // just to hold a shop rotation.
      if (progress) {
        progress.dailyShopStateJson = JSON.stringify(save);
        await progressRepo.save(progress);
      }

      return save;
    });
  }

  /**
   * Filters the pool down to what this player may be offered, then draws
   * `maxDailyCardSlots` of them without replacement.
   */
  private rollSection(
    userId: number,
    section: ShopSectionConfig,
    dayIndex: number,
    ctx: RotationContext,
  ): string[] {
    const rotation = section.cardRotation;
    const slots = Math.max(0, Math.floor(Number(rotation?.maxDailyCardSlots ?? 0)));
    if (slots === 0) return [];

    const rarityWeights = this.resolveRarityWeights(rotation, dayIndex, ctx);

    // A card sold as a fixed offer in the same section is never drawn: the
    // purchase path resolves fixed offers first and would charge its price.
    const fixedIds = new Set(
      (section.fixedCardOffers ?? []).map((o) => o?.unitId).filter((id) => !!id),
    );

    const pool: ShopCardOfferConfig[] = [];
    const seenIds = new Set<string>();
    for (const offer of rotation?.candidateOffers ?? []) {
      if (!offer?.unitId || seenIds.has(offer.unitId)) continue;
      seenIds.add(offer.unitId);

      if (fixedIds.has(offer.unitId)) continue;
      if (!this.isOfferEligible(offer, ctx)) continue;
      pool.push(offer);
    }
    if (pool.length === 0) return [];

    const picked = pickRotation(
      pool,
      slots,
      dailyRotationSeed(userId, dayIndex, section.sectionId),
      {
        rarityWeights,
        useRarityDistribution: !!rotation?.useRarityDistribution,
        firstSlotRarities: rotation?.firstSlotFree ? rotation?.firstSlotRarities ?? [] : null,
      },
    );

    return picked.map((offer) => offer.unitId);
  }

  /**
   * Today's per-rarity slot odds: the weekend column on Sat/Sun (falling back
   * to the weekday value when 0), minus rarities whose arena gate the player
   * has not reached. Null when nothing is authored (or everything is gated),
   * which falls back to the per-card weights.
   */
  private resolveRarityWeights(
    rotation: ShopCardRotationConfig | null | undefined,
    dayIndex: number,
    ctx: RotationContext,
  ): Record<string, number> | null {
    const rows = rotation?.rarityWeights;
    if (!rows || rows.length === 0) return null;

    const weekend = isWeekendDay(dayIndex);
    const weights: Record<string, number> = {};

    for (const row of rows) {
      if (!row?.rarity) continue;
      if (!this.isArenaWithinRange(ctx.bestArenaIndex, row.minArenaId, null)) continue;

      const weekday = Math.max(0, Math.floor(Number(row.weight ?? 0)));
      const weekendWeight = Math.max(0, Math.floor(Number(row.weekendWeight ?? 0)));
      const weight = weekend && weekendWeight > 0 ? weekendWeight : weekday;

      if (weight > 0) weights[row.rarity] = weight;
    }

    return Object.keys(weights).length > 0 ? weights : null;
  }

  // ════════════════════════════════════════════
  //  ELIGIBILITY
  // ════════════════════════════════════════════

  /** Whether an offer may be DRAWN for this player (level + arena range). */
  private isOfferEligible(offer: ShopCardOfferConfig, ctx: RotationContext): boolean {
    if (!offer?.unitId) return false;

    if (offer.minPlayerLevel > 0 && ctx.playerLevel < offer.minPlayerLevel) return false;
    if (offer.maxPlayerLevel > 0 && ctx.playerLevel > offer.maxPlayerLevel) return false;

    return this.isArenaWithinRange(ctx.bestArenaIndex, offer.minArenaId, offer.maxArenaId);
  }

  /** Arena gate by index in arenas.json order. Empty ids = no gate. */
  private isArenaWithinRange(
    arenaIndex: number,
    minArenaId?: string | null,
    maxArenaId?: string | null,
  ): boolean {
    if (!minArenaId && !maxArenaId) return true;

    const arenas = ArenaStore.getAll();
    if (!arenas.length) return false;

    const indexById = new Map<string, number>();
    arenas.forEach((a, idx) => {
      if (a.arenaId) indexById.set(a.arenaId, idx);
    });

    let minIndex = 0;
    let maxIndex = arenas.length - 1;

    if (minArenaId) {
      const idx = indexById.get(minArenaId);
      if (idx !== undefined) minIndex = idx;
    }
    if (maxArenaId) {
      const idx = indexById.get(maxArenaId);
      if (idx !== undefined) maxIndex = idx;
    }

    return arenaIndex >= minIndex && arenaIndex <= maxIndex;
  }

  private async resolveContext(
    userId: number,
    progress: PlayerProgress | null | undefined,
    profileRepo: Repository<PlayerProfile>,
  ): Promise<RotationContext> {
    // The level lives on PlayerProfile, not PlayerProgress.
    const profile = await profileRepo.findOne({ where: { user: { id: userId } } as any });
    const playerLevel = Math.max(1, Math.floor(Number(profile?.level ?? 1)));

    const bestTrophies = Math.max(0, progress?.bestTrophies ?? 0, progress?.trophies ?? 0);

    return {
      playerLevel,
      bestArenaIndex: ArenaStore.resolveArenaIndexForTrophies(bestTrophies),
    };
  }

  // ════════════════════════════════════════════
  //  HELPERS
  // ════════════════════════════════════════════

  /** Every section the export flagged as a daily card rotation. */
  private getDailySections(): ShopSectionConfig[] {
    return DataStore.getShopSections().filter(
      (s) => s?.isDailyCardRotationSection && !!s.cardRotation,
    );
  }

  private deserialize(raw: string | null | undefined, dayIndex: number): DailyShopSaveState {
    const fresh: DailyShopSaveState = {
      version: DAILY_SHOP_SAVE_VERSION,
      dayIndex,
      sections: {},
    };

    if (!raw || !raw.trim()) return fresh;

    try {
      const parsed = JSON.parse(raw) as Partial<DailyShopSaveState> | null;
      if (!parsed || typeof parsed !== "object") return fresh;

      // Yesterday's rotation (or an older save format) is dropped and re-rolled.
      if (Math.floor(Number(parsed.dayIndex ?? -1)) !== dayIndex) return fresh;
      if (Math.floor(Number(parsed.version ?? 0)) !== DAILY_SHOP_SAVE_VERSION) return fresh;

      const sections: Record<string, string[]> = {};
      for (const [sectionId, ids] of Object.entries(parsed.sections ?? {})) {
        if (!Array.isArray(ids)) continue;
        sections[sectionId] = ids.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        );
      }

      return { version: DAILY_SHOP_SAVE_VERSION, dayIndex, sections };
    } catch {
      return fresh;
    }
  }
}
