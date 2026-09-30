import { GameConfigStore } from "../Store/GameConfigStore.js";
import { NicknamePolicyConfig, PasswordPolicyConfig } from "../DTOs/GameConfigDTO.js";

/**
 * Account rules exported from the Unity AccountSettings asset
 * (game_config.json: passwordPolicy, maxDecks).
 *
 * Defaults are the AccountSettings script defaults, so a missing file or a
 * missing key behaves like a freshly created asset (never undefined/NaN).
 */
export const DEFAULT_PASSWORD_POLICY: Readonly<PasswordPolicyConfig> = Object.freeze({
  minLength: 8,
  maxLength: 25,
  requireUppercase: false,
  requireLowercase: false,
  requireNumbers: false,
  requireSpecial: false,
});

/** AccountSettings.maxDecks script default. */
export const DEFAULT_MAX_DECKS = 5;

/** AccountSettings.deckRequiredCards script default. */
export const DEFAULT_DECK_REQUIRED_CARDS = 8;

/**
 * Hard ceiling for the password length. bcrypt only hashes the first 72 bytes,
 * so longer limits would silently ignore the tail of the password.
 */
export const PASSWORD_HARD_MAX_LENGTH = 72;

/** Error codes returned by {@link validatePassword}; the Unity client maps each one to a localized text. */
export const PasswordErrors = {
  TooShort: "PASSWORD_TOO_SHORT",
  TooLong: "PASSWORD_TOO_LONG",
  NeedsUppercase: "PASSWORD_NEEDS_UPPERCASE",
  NeedsLowercase: "PASSWORD_NEEDS_LOWERCASE",
  NeedsNumber: "PASSWORD_NEEDS_NUMBER",
  NeedsSpecial: "PASSWORD_NEEDS_SPECIAL",
} as const;

function intOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Merges a (possibly partial) exported policy over the defaults and clamps it. */
export function normalizePasswordPolicy(raw: Partial<PasswordPolicyConfig> | null | undefined): PasswordPolicyConfig {
  const src = raw ?? {};
  const minLength = Math.min(
    PASSWORD_HARD_MAX_LENGTH,
    Math.max(1, intOr(src.minLength, DEFAULT_PASSWORD_POLICY.minLength)),
  );
  const maxLength = Math.min(
    PASSWORD_HARD_MAX_LENGTH,
    Math.max(minLength, intOr(src.maxLength, DEFAULT_PASSWORD_POLICY.maxLength)),
  );
  return {
    minLength,
    maxLength,
    requireUppercase: boolOr(src.requireUppercase, DEFAULT_PASSWORD_POLICY.requireUppercase),
    requireLowercase: boolOr(src.requireLowercase, DEFAULT_PASSWORD_POLICY.requireLowercase),
    requireNumbers: boolOr(src.requireNumbers, DEFAULT_PASSWORD_POLICY.requireNumbers),
    requireSpecial: boolOr(src.requireSpecial, DEFAULT_PASSWORD_POLICY.requireSpecial),
  };
}

/** Current password policy (game_config.json passwordPolicy merged over the defaults). */
export function getPasswordPolicy(): PasswordPolicyConfig {
  return normalizePasswordPolicy(GameConfigStore.tryGet()?.passwordPolicy);
}

/**
 * Validates a NEW password (register, link email). Returns null when valid,
 * otherwise the first failing rule's error code. Same rules and order as the
 * Unity PasswordPolicy.Validate helper: length first, then the character classes.
 * "Special" means any character that is not an ASCII letter or digit.
 */
export function validatePassword(
  password: string,
  policy: PasswordPolicyConfig = getPasswordPolicy(),
): string | null {
  const pw = typeof password === "string" ? password : "";
  if (pw.length < policy.minLength) return PasswordErrors.TooShort;
  if (pw.length > policy.maxLength) return PasswordErrors.TooLong;
  if (policy.requireUppercase && !/[A-Z]/.test(pw)) return PasswordErrors.NeedsUppercase;
  if (policy.requireLowercase && !/[a-z]/.test(pw)) return PasswordErrors.NeedsLowercase;
  if (policy.requireNumbers && !/[0-9]/.test(pw)) return PasswordErrors.NeedsNumber;
  if (policy.requireSpecial && !/[^A-Za-z0-9]/.test(pw)) return PasswordErrors.NeedsSpecial;
  return null;
}

/** AccountSettings nickname rule script defaults. */
export const DEFAULT_NICKNAME_POLICY: Readonly<NicknamePolicyConfig> = Object.freeze({
  minLength: 3,
  maxLength: 26,
  canUseSpecial: true,
  chargeChangeNickname: false,
  changeNicknameCurrency: "GO",
  changeNicknamePrice: 10,
});

/** Nickname rules (game_config.json nicknamePolicy merged over the AccountSettings defaults). */
export function getNicknamePolicy(): NicknamePolicyConfig {
  const src = (GameConfigStore.tryGet()?.nicknamePolicy ?? {}) as Partial<NicknamePolicyConfig>;
  const d = DEFAULT_NICKNAME_POLICY;
  const minLength = Math.max(1, intOr(src.minLength, d.minLength));
  return {
    minLength,
    maxLength: Math.max(minLength, intOr(src.maxLength, d.maxLength)),
    canUseSpecial: boolOr(src.canUseSpecial, d.canUseSpecial),
    chargeChangeNickname: boolOr(src.chargeChangeNickname, d.chargeChangeNickname),
    changeNicknameCurrency:
      typeof src.changeNicknameCurrency === "string" && src.changeNicknameCurrency.trim()
        ? src.changeNicknameCurrency.trim()
        : d.changeNicknameCurrency,
    changeNicknamePrice: Math.max(0, intOr(src.changeNicknamePrice, d.changeNicknamePrice)),
  };
}

/** Cards in a complete deck (AccountSettings.deckRequiredCards, at least 1, default 8). */
export function getDeckRequiredCards(): number {
  return Math.max(1, intOr(GameConfigStore.tryGet()?.deckRequiredCards, DEFAULT_DECK_REQUIRED_CARDS));
}

/** Number of deck slots every account has (AccountSettings.maxDecks, at least 1). */
export function getMaxDecks(): number {
  const raw = intOr(GameConfigStore.tryGet()?.maxDecks, DEFAULT_MAX_DECKS);
  return Math.max(1, raw);
}
