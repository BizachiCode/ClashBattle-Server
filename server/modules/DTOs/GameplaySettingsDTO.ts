// src/modules/DTOs/GameplaySettingsDTO.ts

/**
 * Mirror of gameplay_settings.json exported by Unity.
 * All times are in seconds and distances in world units.
 */
export interface TrophyRuleConfig {
  princessTowersDestroyed: number;
  kingTowerDestroyed: boolean;
  winnerDelta: number;
  loserDelta: number;
  note?: string;
}

export interface GameplayModeConfig {
  modeId: string;

  regularDurationSeconds: number;
  enableOvertime: boolean;
  overtimeDurationSeconds: number;
  suddenDeathInOvertime: boolean;
  tripleElixirDurationInOvertimeSeconds: number;

  instantWinOnKingTowerDestroyed: boolean;
  decideWinnerByCrownsAtTimeout: boolean;
  useTowerHpTieBreak: boolean;

  maxElixir: number;
  baseElixirPerSecond: number;
  startingElixir: number;
  normalElixirMultiplier: number;
  enableDoubleElixir: boolean;
  doubleElixirStartAt: number;
  doubleElixirMultiplier: number;
  enableTripleElixir: boolean;
  tripleElixirMultiplier: number;

  defaultWinnerTrophyDelta: number;
  defaultLoserTrophyDelta: number;
  drawTrophyDelta: number;
  trophyRules: TrophyRuleConfig[];
}

export interface GameplaySettingsConfig {
  defaultModeId?: string;
  selectedModeId?: string;
  modes?: GameplayModeConfig[];

  // Match duration & flow
  matchDurationSeconds: number;
  enableOvertime: boolean;
  overtimeDurationSeconds: number;
  instantWinOnKingTowerDestroyed: boolean;
  useTowerHpTieBreak: boolean;
  initialCardPlayDelaySeconds: number;
  postAttackRetargetLockSeconds: number;
  /** Fraction of the attack cooldown waited before a unit's first-ever swing (Session/BattleTuning). */
  firstAttackCooldownFraction?: number;

  // Elixir economy
  maxElixir: number;
  baseElixirPerSecond: number;
  startingElixir: number;

  // Elixir multipliers
  normalElixirMultiplier: number;
  enableDoubleElixir: boolean;
  doubleElixirStartAt: number;
  doubleElixirMultiplier: number;
  enableTripleElixir: boolean;
  tripleElixirStartAt: number;
  tripleElixirMultiplier: number;

  // Placement rules (navmeshMaxDistance: client drag ghost only)
  multiSpawnRadius: number;
  navmeshMaxDistance: number;

  // Multi-spawn animation timing (used by the server when staggering
  // multi-unit cards like Skeletons). Tuned by designers, not ops.
  multiSpawnDelayBase?: number;
  multiSpawnDelayVariance?: number;
  multiSpawnFallbackRings?: number;

  // Bot AI thinking cadence + placement search budget. Affect game feel
  // (how snappy / lazy bots are), so they live in the design export.
  botThinkMinSeconds?: number;
  botThinkMaxSeconds?: number;
  botMaxPlacementAttempts?: number;
  /** Aggressive bots multiply their think delay by this (BotPersonality, rooms/BattleRoom/BattleRoomBot.ts). */
  botAggressiveThinkMultiplier?: number;
  /** Defensive bots hold elixir until this amount unless an enemy troop is on their half. */
  botDefensiveMinElixir?: number;

  // Targeting bands (Session/BattleTuning; offline: Offline/Targeting/). Cells / seconds.
  attackRangeHysteresisCells?: number;
  swingCommitGraceCells?: number;
  meleeTowerLockExtraCells?: number;
  reactiveTroopAggroRangeCells?: number;
  chaseLeashSeconds?: number;
  meleeApproachDetourToleranceCells?: number;

  // Unit movement (UnitMovementSimulator; formerly BATTLE_* env variables). Cells.
  laneBiasWeight?: number;
  lanePenaltyCapCells?: number;
  moveCarryCapCells?: number;
  maxMoveCellsPerTick?: number;
  maxCellTransitionsPerTick?: number;
  walkableSearchRadiusCells?: number;

  // Princess towers
  princessTowerBaseHp: number;
  princessTowerDamagePerShot: number;
  princessTowerAttackCooldown: number;
  princessTowerRange: number;

  // King tower
  kingTowerBaseHp: number;
  kingTowerDamagePerShot: number;
  kingTowerAttackCooldown: number;
  kingTowerRange: number;

  activateKingTowerOnPrincessDamage: boolean;
  kingTowerActiveFromStart: boolean;

  /**
   * Master switch for the replay system. When false the server skips all
   * capture work AND ignores the ENABLE_REPLAY_CAPTURE env flag - useful
   * for stripped-down builds / sandbox modes. Defaults to true (replays
   * controlled by the env flag).
   */
  enableReplays?: boolean;

  /**
   * Replay retention in days. Set on the Unity-side gameplay settings
   * scriptable so the design team can adjust without redeploying the
   * server. 0 = disabled (no automatic cleanup; admin manages manually).
   *
   * The retention cron runs once per day and deletes replays older than
   * this value via {@link ReplayStorage#purgeOlderThan}.
   */
  replayRetentionDays?: number;
}
