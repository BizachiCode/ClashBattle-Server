// src/modules/Services/PresencePushSubscriber.ts
//
// TypeORM entity-event subscriber that fires a PresenceRoom push whenever
// a player's currency, unit, profile or progress row is saved - regardless
// of which service wrote it.
//
// This is the single chokepoint that keeps the client's local cache in
// sync with the database without every individual service having to
// remember to call PresenceNotifyService. Lootbox openings, shop
// purchases, battle settlements, daily chests, donations - they all flow
// through TypeORM saves, so they all flow through here.

import {
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
  UpdateEvent,
} from "typeorm";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { getPresenceNotifyService } from "./PresenceNotifyService.js";

type SaveEvent<T> = InsertEvent<T> | UpdateEvent<T>;

function resolveUserId(entity: any): number | null {
  if (!entity) return null;

  // Saved with a fully-hydrated relation
  if (entity.user && typeof entity.user.id === "number") {
    return entity.user.id;
  }
  // Saved with TypeORM's shorthand `user: { id }`
  if (entity.user && typeof entity.user === "object" && entity.user.id) {
    const id = Number(entity.user.id);
    return Number.isFinite(id) && id > 0 ? id : null;
  }
  // Saved with the foreign-key column directly (e.g. `userId`)
  if (typeof entity.userId === "number" && entity.userId > 0) {
    return entity.userId;
  }
  return null;
}

@EventSubscriber()
export class PlayerCurrencySubscriber
  implements EntitySubscriberInterface<PlayerCurrency> {
  listenTo() { return PlayerCurrency; }

  async afterInsert(event: InsertEvent<PlayerCurrency>) {
    await this.publish(event);
  }
  async afterUpdate(event: UpdateEvent<PlayerCurrency>) {
    await this.publish(event);
  }

  private async publish(event: SaveEvent<PlayerCurrency>) {
    const entity = (event.entity ?? null) as PlayerCurrency | null;
    if (!entity || !entity.currencyId) return;

    const userId = resolveUserId(entity);
    if (!userId) return;

    const amount = Number(entity.amount ?? 0);
    if (!Number.isFinite(amount)) return;

    getPresenceNotifyService()
      .pushCurrency(userId, entity.currencyId, amount)
      .catch(() => undefined);
  }
}

@EventSubscriber()
export class PlayerUnitSubscriber implements EntitySubscriberInterface<PlayerUnit> {
  listenTo() { return PlayerUnit; }

  async afterInsert(event: InsertEvent<PlayerUnit>) {
    await this.publish(event);
  }
  async afterUpdate(event: UpdateEvent<PlayerUnit>) {
    await this.publish(event);
  }

  private async publish(event: SaveEvent<PlayerUnit>) {
    const entity = (event.entity ?? null) as PlayerUnit | null;
    if (!entity || !entity.unitId) return;

    const userId = resolveUserId(entity);
    if (!userId) return;

    getPresenceNotifyService()
      .pushUnit(userId, {
        unitId: entity.unitId,
        level: entity.level,
        copies: entity.copies,
      })
      .catch(() => undefined);
  }
}

@EventSubscriber()
export class PlayerProgressSubscriber
  implements EntitySubscriberInterface<PlayerProgress> {
  listenTo() { return PlayerProgress; }

  async afterInsert(event: InsertEvent<PlayerProgress>) {
    await this.publish(event);
  }
  async afterUpdate(event: UpdateEvent<PlayerProgress>) {
    await this.publish(event);
  }

  private async publish(event: SaveEvent<PlayerProgress>) {
    const entity = (event.entity ?? null) as PlayerProgress | null;
    if (!entity) return;

    const userId = resolveUserId(entity);
    if (!userId) return;

    getPresenceNotifyService()
      .pushProfile(userId, { trophies: entity.trophies })
      .catch(() => undefined);
  }
}

@EventSubscriber()
export class PlayerProfileSubscriber
  implements EntitySubscriberInterface<PlayerProfile> {
  listenTo() { return PlayerProfile; }

  async afterInsert(event: InsertEvent<PlayerProfile>) {
    await this.publish(event);
  }
  async afterUpdate(event: UpdateEvent<PlayerProfile>) {
    await this.publish(event);
  }

  private async publish(event: SaveEvent<PlayerProfile>) {
    const entity = (event.entity ?? null) as PlayerProfile | null;
    if (!entity) return;

    const userId = resolveUserId(entity);
    if (!userId) return;

    getPresenceNotifyService()
      .pushProfile(userId, {
        displayName: entity.displayName,
        level: entity.level,
        exp: entity.exp,
      })
      .catch(() => undefined);
  }
}
