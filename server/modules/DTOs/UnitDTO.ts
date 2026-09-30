// src/modules/DTOs/UnitDTO.ts

/**
 * Player-owned unit entry.
 * Used by inventory/progression systems (which cards the player owns,
 * their current level and remaining copies).
 */
export interface UnitDto {
  unitId: string;
  level: number;
  copies: number;
}

/**
 * Snapshot of the account-level progression returned alongside upgrade
 * responses so the client can sync the XP bar without an extra request.
 */
export interface ProfileProgressionSnapshotDto {
  level: number;
  exp: number;
}

/**
 * Response payload for `POST /player/units/upgrade`. Carries the new unit
 * state plus the post-upgrade account level/exp and how much XP was awarded.
 * `expAwarded` is 0 when the rarity has no curve configured or the player is
 * already at max account level.
 */
export interface UnitUpgradeResultDto {
  unit: UnitDto;
  profile: ProfileProgressionSnapshotDto | null;
  expAwarded: number;
}

// If other modules need access to config types, they should import them
// directly from "./UnitConfigDTO.js". We intentionally avoid duplicating
// the same interfaces here to keep the config schema in a single place.
