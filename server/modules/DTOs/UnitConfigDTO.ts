// src/modules/DTOs/UnitConfigDTO.ts

/**
 * Minimal unit economy info for server-side validation.
 * Mirrors UnitEconomyDTO exported by the Unity client.
 */
export interface UnitEconomyConfig {
  maxLevel: number;
  elixirCost: number;
}

/**
 * Building-specific configuration, exported only when
 * archetype == "Building". Null/undefined for other units.
 */
export interface UnitBuildingConfig {
  lifetimeSeconds: number;
  forceStaticMovement: boolean;
  isSpawner: boolean;
  spawnedUnitId: string | null;
  spawnInterval: number;

  // ---- Building rules (Buildings/*). All optional: older exports omit them
  // and the parser (Buildings/BuildingConfigParser) keeps the rule off. ----

  /** Footprint in cells (1..4). Odd sizes centered on the anchor, even sizes grow towards +x/+y. */
  footprintWidth?: number;
  footprintHeight?: number;
  /** HP drains linearly over lifetimeSeconds. */
  decayHpOverLifetime?: boolean;
  /** Mortar-style blind spot (cells, center to center). 0 = none. */
  minAttackRangeCells?: number;
  /** Tesla-style pop-up. Null = off. */
  hidden?: UnitHiddenBuildingConfig | null;
  /** Inferno damage ramp. Null = off. */
  inferno?: UnitInfernoConfig | null;
  /** Elixir Collector. Null = off. */
  elixirCollector?: UnitElixirCollectorConfig | null;
}

export interface UnitHiddenBuildingConfig {
  /** 0 = reuse the attack range. */
  revealRangeCells: number;
  popupSeconds: number;
  sinkSeconds: number;
  hideDelaySeconds: number;
}

export interface UnitInfernoStageConfig {
  afterSeconds: number;
  damageMultiplier: number;
}

export interface UnitInfernoConfig {
  stages: UnitInfernoStageConfig[];
  resetOnStun: boolean;
  resetGraceSeconds: number;
}

export interface UnitElixirCollectorConfig {
  intervalSeconds: number;
  firstIntervalSeconds: number;
  amount: number;
}

/**
 * Spell-specific configuration, exported only when
 * archetype == "Spell". Null/undefined for other units.
 */
/**
 * Spell target filter. Decides which kinds of entities take damage.
 */
export type SpellTargets =
  | "All"            // troops + buildings + flying (default for Arrows)
  | "GroundOnly"     // ground troops + buildings, NOT flying
  | "AirOnly"        // only flying units
  | "TroopsOnly"     // troops (ground + air), NOT buildings
  | "BuildingsOnly"; // only buildings

export interface UnitSpellConfig {
  castShape: string; // "AreaOnGround" | "DirectionalLine"
  radius: number;
  lineLength: number;
  lineWidth: number;
  duration: number;
  speed: number;
  knockbackCells: number;
  knockbackHpThreshold: number;
  stunSeconds: number;

  /**
   * Number of damage waves spread across the spell duration.
   *  - 1 (default): single-shot AoE (Fireball, Zap).
   *  - >1: ticks every (duration / (tickCount - 1)) seconds, each dealing
   *    (totalDamage / tickCount). Matches real Arrows in Clash Royale.
   */
  tickCount: number;

  /** Filter applied when scanning for targets each tick. */
  spellTargets: SpellTargets;

  /**
   * Distance-scaled impact delay (clash-royale-style cast time).
   * The server computes `delay = lerp(min, max, clamp01(distFromKing / delayMaxDistanceCells))`,
   * delays the damage application by that amount, and ships the resolved
   * delay in the `spell_cast` broadcast so the client telegraph matches.
   *
   * - Casts right next to your king tower land in ~minImpactDelaySeconds.
   * - Casts at delayMaxDistanceCells or further saturate at maxImpactDelaySeconds.
   * - Setting min == max == 0 disables the mechanic (instant damage on cast).
   */
  minImpactDelaySeconds: number;
  maxImpactDelaySeconds: number;
  delayMaxDistanceCells: number;
}

/**
 * Fully resolved gameplay stats of a unit for a specific level.
 * These values are computed on the Unity side using UnitStatsResolver,
 * so the backend simply consumes the final numbers.
 */
export interface UnitBattleStatsConfig {
  level: number;

  hp: number;
  damage: number;
  attackCooldown: number;

  moveSpeed: number;        // world units per second
  attackRange: number;      // world units
  projectileSpeed: number;  // world units per second
  splashRadius: number;     // world units
  aggroRange: number;       // world units

  spawnCount: number;
  deployDelay: number;

  elixirCost: number;       // deploy cost, same at every level (playCard reads economy.elixirCost)

  /**
   * Total duration (seconds) of the unit's attack animation.
   * The server uses this to time the windup/recover sub-states so the
   * damage instant matches the visual hit frame on the client.
   * 0 disables the windup logic (legacy "damage on cooldown" mode).
   */
  attackAnimationDuration: number;

  /**
   * Fraction of attackAnimationDuration where the hit lands (0..1).
   * Example: 0.5 = damage applied at half of the animation.
   */
  attackHitTime: number;

  /**
   * Optional override for the hit fraction on the very first attack against
   * a fresh target. 0 or negative means "inherit attackHitTime" (UnitStore
   * normalizes those to -1 at load).
   */
  firstAttackHitTime: number;
}

/**
 * Unit definition as exported by the Unity client into units.json.
 * This is the single source of truth for unit classification,
 * economy and per-level gameplay stats used by the match server.
 */
export interface UnitDefinition {
  // Identity / meta
  id: string;
  name: string;
  rarity: string;

  // Classification (string enums mirrored from C#)
  archetype: string;       // "Troop" | "Building" | "Spell"
  movement: string;        // "Ground" | "Flying" | "Static"
  targeting: string;       // "GroundOnly" | "AirOnly" | "GroundAndAir" | "BuildingsOnly" | "All"
  preferredTarget: string; // "Any" | "BuildingOnly" | "TowerOnly" | "TroopOnly"
  attackStyle: string;     // "MeleeInstant" | "Projectile" | "Beam"
  damagePattern: string;   // "SingleTarget" | "AreaSplash"

  /**
   * Melee AreaSplash centered on the attacker (Valkyrie-style spin) instead of
   * the struck target. Optional: older exports omit it (= false).
   */
  meleeSplashAroundSelf?: boolean;

  // Economy
  economy: UnitEconomyConfig;

  /**
   * Compact upgrade costs:
   * index 0 = cost for level 1 -> 2,
   * index 1 = cost for level 2 -> 3, etc.
   *
   * If maxLevel == 1, this array may be empty.
   */
  upgradeCostPerLevel: number[];

  /**
   * Currency used to pay the upgrade cost (usually a soft currency like "gold").
   */
  upgradeCurrencyId: string;

  /**
   * Optional building configuration when archetype == "Building".
   */
  building?: UnitBuildingConfig | null;

  /**
   * Optional spell configuration when archetype == "Spell".
   */
  spell?: UnitSpellConfig | null;

  /**
   * Optional ability blocks (dash, charge, death spawn, spirit, death bomb,
   * spawn damage, summon). Null/absent = no abilities; a null block inside =
   * that ability is off. Parsed by BattleSession.buildRuntimeStats.
   */
  abilities?: UnitAbilitiesConfig | null;

  /**
   * Fully resolved gameplay stats for each level (1..maxLevel).
   * Length should normally be equal to economy.maxLevel.
   */
  battleStats: UnitBattleStatsConfig[];
}

/**
 * Root payload of units.json.
 */
export interface UnitsConfig {
  units: UnitDefinition[];
}

// ============================================================================
// Ability config blocks (exported by the Unity UnitsExporter from
// UnitData.abilities). Every field may be missing in older exports; the
// parser in BattleSession applies the defaults.
// ============================================================================

export interface UnitDashConfig {
  minCells: number;
  maxCells: number;
  windupSeconds: number;
  durationSeconds: number;
  damageMultiplier: number;
  cooldownSeconds: number;
  invulnerableDuringDash: boolean;
  untargetableDuringDash: boolean;
}

export interface UnitChargeConfig {
  afterCells: number;
  speedMultiplier: number;
  damageMultiplier: number;
}

export interface UnitDeathSpawnConfig {
  spawnedUnitId: string | null;
  count: number;
  spawnedLevel: number;
  spawnProtectionSeconds: number;
}

export interface UnitSpiritConfig {
  effectType: string; // "Fire" | "Ice" | "Heal"
  triggerRangeCells: number;
  aoeRadiusCells: number;
  impactDamageMultiplier: number;
  leapSeconds: number;
  burnDps: number;
  burnDurationSeconds: number;
  freezeDurationSeconds: number;
  healPerSecond: number;
  healDurationSeconds: number;
}

export interface UnitDeathBombConfig {
  delaySeconds: number;
  radiusCells: number;
  damageMultiplier: number;
  knockbackCells: number;
}

export interface UnitSpawnDamageConfig {
  radiusCells: number;
  damageMultiplier: number;
  stunSeconds: number;
  towerDamagePercent: number;
}

export interface UnitSummonConfig {
  spawnedUnitId: string | null;
  count: number;
  intervalSeconds: number;
  firstIntervalSeconds: number;
  spawnedLevel: number;
  spawnProtectionSeconds: number;
}

export interface UnitAbilitiesConfig {
  dash?: UnitDashConfig | null;
  charge?: UnitChargeConfig | null;
  deathSpawn?: UnitDeathSpawnConfig | null;
  spirit?: UnitSpiritConfig | null;
  deathBomb?: UnitDeathBombConfig | null;
  spawnDamage?: UnitSpawnDamageConfig | null;
  summon?: UnitSummonConfig | null;
}
