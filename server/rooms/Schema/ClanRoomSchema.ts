// src/rooms/Schema/ClanRoomSchema.ts

import { Schema, type, MapSchema } from "@colyseus/schema";

/**
 * Represents a connected clan member inside the ClanRoom.
 */
export class ClanRoomMember extends Schema {
  @type("int32") userId: number = 0;
  @type("string") displayName: string = "";
  @type("uint8") role: number = 0;
}

/**
 * Minimal state for the ClanRoom.
 * Tracks which clan members are currently connected (online).
 */
export class ClanRoomState extends Schema {
  @type({ map: ClanRoomMember }) connectedMembers = new MapSchema<ClanRoomMember>();
}
