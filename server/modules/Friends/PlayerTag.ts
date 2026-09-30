/**
 * Public player tag ("#K7Q2MZP") <-> user id. Same algorithm as the Unity
 * client's PlayerTagFormatter: the id is scrambled with a multiply by an odd
 * constant (bijective modulo 2^32) and written in a 32-letter alphabet without
 * 0/O/1/I, left-padded to 6 characters.
 */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const SCRAMBLE = 2654435761;
/** Modular inverse of SCRAMBLE modulo 2^32. */
const UNSCRAMBLE = 244002641;
const MIN_LENGTH = 6;
/** 32^7 > 2^32, so no valid tag is longer than 7 characters. */
const MAX_LENGTH = 7;

export function playerTagFromUserId(userId: number): string {
  if (!Number.isInteger(userId) || userId <= 0) return "#-";

  let value = Math.imul(userId, SCRAMBLE) >>> 0;
  let out = "";
  do {
    out = ALPHABET[value % ALPHABET.length] + out;
    value = Math.floor(value / ALPHABET.length);
  } while (value > 0);

  while (out.length < MIN_LENGTH) out = ALPHABET[0] + out;
  return "#" + out;
}

/**
 * Decodes a tag (with or without '#', any case) back to the user id.
 * Returns null for anything that is not a canonical tag of a positive id.
 */
export function userIdFromPlayerTag(tag: string): number | null {
  const clean = String(tag ?? "").trim().replace(/^#/, "").toUpperCase();
  if (clean.length < MIN_LENGTH || clean.length > MAX_LENGTH) return null;

  let value = 0;
  for (const ch of clean) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) return null;
    value = value * ALPHABET.length + digit;
  }
  if (value > 0xffffffff) return null;

  const userId = Math.imul(value >>> 0, UNSCRAMBLE) >>> 0;
  if (userId <= 0 || userId > 0x7fffffff) return null;

  // Only the canonical spelling (same padding) maps back.
  return playerTagFromUserId(userId) === "#" + clean ? userId : null;
}

/** True when the text can only be meant as a tag ('#' prefix). */
export function looksLikePlayerTag(query: string): boolean {
  return String(query ?? "").trim().startsWith("#");
}
