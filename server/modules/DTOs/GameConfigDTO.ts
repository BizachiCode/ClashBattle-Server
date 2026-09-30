// src/modules/Store/DTOs/GameConfigDTO.ts

/** Shared password policy config. */
export interface PasswordPolicyConfig {
  minLength: number;
  maxLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumbers: boolean;
  requireSpecial: boolean;
}

/** Nickname change policy rules. */
export interface NicknamePolicyConfig {
  minLength: number;
  maxLength: number;
  canUseSpecial: boolean;
  chargeChangeNickname: boolean;
  changeNicknameCurrency: string;
  changeNicknamePrice: number;
}

/** Initial card entry from game_config.json. */
export interface InitialCardConfig {
  unitId: string;
  level: number;
  ownedCopies: number;
}

/** Initial currency entry from game_config.json. */
export interface CurrencyInitialConfig {
  currencyId: string;
  initialAmount: number;
}

/** Copy curves per card rarity. */
export interface CopiesPerRarityConfig {
  common: number[];
  rare: number[];
  epic: number[];
  legendary: number[];
}

/**
 * Account XP rewards granted when a card of a given rarity is upgraded
 * INTO each subsequent level. Index 0 = L1->L2, index 1 = L2->L3, etc.
 *
 * Exported by the Unity client from ProgressSettings; consumed by
 * UnitService.upgradeByCopies to add XP to the player profile after a
 * successful upgrade.
 */
export interface AccountExpPerRarityConfig {
  common: number[];
  rare: number[];
  epic: number[];
  legendary: number[];
}

/** Main game configuration exported by client. */
export interface GameConfig {
  deckRequiredCards: number;
  /** AccountSettings.maxDecks: deck slots per account (read through AccountPolicy.getMaxDecks, default 5). */
  maxDecks?: number;
  playerMaxLevel: number;
  expPerLevel: number[];
  initialDeckUnitIds: string[];
  initialCards: InitialCardConfig[];
  /** Read through AccountPolicy.getPasswordPolicy (merged over the AccountSettings defaults). */
  passwordPolicy?: Partial<PasswordPolicyConfig>;
  /** Read through AccountPolicy.getNicknamePolicy (merged over the AccountSettings defaults). */
  nicknamePolicy?: Partial<NicknamePolicyConfig>;
  copiesPerRarity: CopiesPerRarityConfig;
  accountExpPerRarity: AccountExpPerRarityConfig;
  currenciesInitial: CurrencyInitialConfig[];
}
