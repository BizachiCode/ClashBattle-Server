import crypto from "crypto";
import jwt from "jsonwebtoken";

import { env } from "../../config.js";

/**
 * Session tokens.
 *
 * - Access token: short lived (JWT_ACCESS_TOKEN_TTL_SECONDS, default 48 h),
 *   sent as "Authorization: Bearer" on HTTP calls and on room joins.
 * - Refresh token: long lived (JWT_REFRESH_TOKEN_TTL_DAYS, default 60 days),
 *   stored on the device and exchanged at POST /auth/refresh for a new pair.
 *   It is never accepted where an access token is expected.
 *
 * A refresh token carries a fingerprint of the account's password hash, so
 * linking an email to a guest (or any future password change) invalidates the
 * refresh tokens issued before it. Bans are checked on every refresh.
 */

export interface AccessTokenPayload {
  id: number;
  email: string;
}

export interface RefreshTokenPayload {
  id: number;
  /** Password hash fingerprint at issue time. */
  pwv: string;
}

const REFRESH_TOKEN_TYPE = "refresh";

function accessTtlSeconds(): number {
  return Math.max(60, Math.floor(env.JWT_ACCESS_TOKEN_TTL_SECONDS));
}

function refreshTtlSeconds(): number {
  return Math.max(1, Math.floor(env.JWT_REFRESH_TOKEN_TTL_DAYS)) * 24 * 60 * 60;
}

/** Short fingerprint of a password hash ("" for guests). */
export function passwordVersion(passwordHash: string | null | undefined): string {
  return crypto
    .createHash("sha256")
    .update(String(passwordHash ?? ""))
    .digest("hex")
    .slice(0, 16);
}

export function signAccessToken(userId: number, email: string): string {
  return jwt.sign({ id: userId, email }, env.JWT_SECRET, { expiresIn: accessTtlSeconds() });
}

export function signRefreshToken(userId: number, passwordHash: string | null | undefined): string {
  return jwt.sign(
    { id: userId, typ: REFRESH_TOKEN_TYPE, pwv: passwordVersion(passwordHash) },
    env.JWT_SECRET,
    { expiresIn: refreshTtlSeconds() },
  );
}

/** Verifies an ACCESS token. Refresh tokens are rejected. */
export function verifyAccessToken(token: string | undefined | null): AccessTokenPayload | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as Record<string, unknown>;
    if (!payload || payload.typ === REFRESH_TOKEN_TYPE) return null;
    const id = Number(payload.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    return { id, email: String(payload.email ?? "") };
  } catch {
    return null;
  }
}

/** Verifies a REFRESH token (signature, expiry and type). */
export function verifyRefreshToken(token: string | undefined | null): RefreshTokenPayload | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as Record<string, unknown>;
    if (!payload || payload.typ !== REFRESH_TOKEN_TYPE) return null;
    const id = Number(payload.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    return { id, pwv: String(payload.pwv ?? "") };
  } catch {
    return null;
  }
}
