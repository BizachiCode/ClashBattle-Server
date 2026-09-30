import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { UnitDto } from "../DTOs/UnitDTO.js";

/**
 * Converts a PlayerUnit entity to UnitDto.
 */
export function toUnitDTO(entry: PlayerUnit): UnitDto {
  return {
    unitId: entry.unitId,
    level: entry.level,
    copies: entry.copies,
  };
}

/**
 * Converts a list of PlayerUnit entities into an array of DTOs.
 */
export function toUnitsDTO(units: PlayerUnit[]): UnitDto[] {
  return units.map(toUnitDTO);
}
