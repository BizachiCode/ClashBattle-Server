import { Schema, type, MapSchema } from "@colyseus/schema";

/**
 * A single currency balance entry synced to the client.
 */
export class CurrencyState extends Schema {
  @type("string") currencyId: string = "";
  @type("int32") amount: number = 0;
}

/**
 * Per-unit progression entry synced to the client. Used by the
 * collection / deck UI to refresh when the GM grants copies or sets a
 * level without forcing the player to re-login.
 */
export class UnitState extends Schema {
  @type("string") unitId: string = "";
  @type("int32") level: number = 1;
  @type("int32") copies: number = 0;
}

/**
 * Per-player state synced via the PresenceRoom.
 * Only the owning client receives their own PlayerPresenceState.
 */
export class PlayerPresenceState extends Schema {
  @type("int32") userId: number = 0;
  @type("string") displayName: string = "";
  @type("int32") level: number = 1;
  @type("int32") exp: number = 0;
  @type("int32") trophies: number = 0;
  @type({ map: CurrencyState }) currencies = new MapSchema<CurrencyState>();
  @type({ map: UnitState }) units = new MapSchema<UnitState>();

  /**
   * Monotonic counter that the server bumps every time it pushes a
   * fresh data slice (currency / units / profile). Clients can watch
   * this to know "something changed, refresh your bound UI" without
   * having to diff individual maps.
   */
  @type("int32") revision: number = 0;
}

/**
 * Root state for the PresenceRoom. Each connected client has their own
 * PlayerPresenceState keyed by sessionId.
 */
export class PresenceRoomState extends Schema {
  @type({ map: PlayerPresenceState })
  players = new MapSchema<PlayerPresenceState>();

  @type("int32") onlineCount: number = 0;
}
