import assert from "assert";

import {
  passwordVersion,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from "../server/modules/Auth/SessionTokens.js";
import { AuthService } from "../server/modules/Services/AuthService.js";

describe("Auth session tokens and bans", () => {
  it("access tokens verify as access tokens only", () => {
    const access = signAccessToken(42, "a@b.c");
    assert.deepStrictEqual(verifyAccessToken(access), { id: 42, email: "a@b.c" });
    assert.strictEqual(verifyRefreshToken(access), null);
  });

  it("refresh tokens are never accepted where an access token is expected", () => {
    const refresh = signRefreshToken(42, "hash");
    assert.strictEqual(verifyAccessToken(refresh), null);
    const payload = verifyRefreshToken(refresh);
    assert.ok(payload);
    assert.strictEqual(payload!.id, 42);
    assert.strictEqual(payload!.pwv, passwordVersion("hash"));
  });

  it("a password change (guest -> linked email) changes the refresh fingerprint", () => {
    assert.notStrictEqual(passwordVersion(""), passwordVersion("$2a$10$abc"));
    assert.strictEqual(passwordVersion(null), passwordVersion(""));
  });

  it("garbage and tampered tokens are rejected", () => {
    assert.strictEqual(verifyRefreshToken("not-a-jwt"), null);
    assert.strictEqual(verifyAccessToken(""), null);
    const refresh = signRefreshToken(7, "x");
    assert.strictEqual(verifyRefreshToken(refresh.slice(0, -3) + "abc"), null);
  });

  it("a ban with no end date is permanent", () => {
    const now = Date.parse("2026-09-29T12:00:00Z");
    assert.strictEqual(AuthService.isBanActive({ isBanned: true, bannedUntil: null }, now), true);
    assert.strictEqual(
      AuthService.isBanActive({ isBanned: true, bannedUntil: new Date(now + 60_000) }, now),
      true,
    );
    assert.strictEqual(
      AuthService.isBanActive({ isBanned: true, bannedUntil: new Date(now - 60_000) }, now),
      false,
    );
    assert.strictEqual(AuthService.isBanActive({ isBanned: false, bannedUntil: null }, now), false);
  });
});
