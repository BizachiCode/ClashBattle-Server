import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";

import {
  DEFAULT_MAX_DECKS,
  DEFAULT_PASSWORD_POLICY,
  PasswordErrors,
  getDeckRequiredCards,
  getMaxDecks,
  getNicknamePolicy,
  getPasswordPolicy,
  normalizePasswordPolicy,
  validatePassword,
} from "../server/modules/Auth/AccountPolicy.js";
import { GameConfigStore } from "../server/modules/Store/GameConfigStore.js";

function loadGameConfig(json: unknown | null): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-account-policy-"));
  if (json !== null) {
    fs.writeFileSync(path.join(dir, "game_config.json"), JSON.stringify(json), "utf-8");
  }
  GameConfigStore.load(dir);
}

describe("AccountPolicy (AccountSettings password rules and deck count)", () => {
  after(() => loadGameConfig(null));

  it("defaults match the AccountSettings script defaults", () => {
    loadGameConfig(null);
    assert.deepStrictEqual(getPasswordPolicy(), { ...DEFAULT_PASSWORD_POLICY });
    assert.strictEqual(getPasswordPolicy().minLength, 8);
    assert.strictEqual(getPasswordPolicy().maxLength, 25);
    assert.strictEqual(getMaxDecks(), DEFAULT_MAX_DECKS);
    assert.strictEqual(getMaxDecks(), 5);
    assert.strictEqual(getDeckRequiredCards(), 8);
    assert.deepStrictEqual(getNicknamePolicy(), {
      minLength: 3,
      maxLength: 26,
      canUseSpecial: true,
      chargeChangeNickname: false,
      changeNicknameCurrency: "GO",
      changeNicknamePrice: 10,
    });
  });

  it("partial nickname policy keeps the other defaults", () => {
    loadGameConfig({ nicknamePolicy: { chargeChangeNickname: true, changeNicknamePrice: 25 } });
    const policy = getNicknamePolicy();
    assert.strictEqual(policy.chargeChangeNickname, true);
    assert.strictEqual(policy.changeNicknamePrice, 25);
    assert.strictEqual(policy.maxLength, 26);
    assert.strictEqual(policy.changeNicknameCurrency, "GO");
  });

  it("reads the exported policy and falls back per key (never NaN)", () => {
    loadGameConfig({ passwordPolicy: { minLength: 6, requireNumbers: true }, maxDecks: 7 });
    const policy = getPasswordPolicy();
    assert.strictEqual(policy.minLength, 6);
    assert.strictEqual(policy.maxLength, 25);
    assert.strictEqual(policy.requireNumbers, true);
    assert.strictEqual(policy.requireUppercase, false);
    assert.strictEqual(getMaxDecks(), 7);

    loadGameConfig({ passwordPolicy: { minLength: "x", maxLength: null }, maxDecks: "oops" });
    assert.strictEqual(getPasswordPolicy().minLength, 8);
    assert.strictEqual(getPasswordPolicy().maxLength, 25);
    assert.strictEqual(getMaxDecks(), 5);
  });

  it("clamps broken values (max below min, zero, above the bcrypt limit)", () => {
    assert.strictEqual(normalizePasswordPolicy({ minLength: 0 }).minLength, 1);
    assert.strictEqual(normalizePasswordPolicy({ minLength: 10, maxLength: 4 }).maxLength, 10);
    assert.strictEqual(normalizePasswordPolicy({ maxLength: 500 }).maxLength, 72);
    loadGameConfig({ maxDecks: 0 });
    assert.strictEqual(getMaxDecks(), 1);
  });

  it("validates length first, then the character classes", () => {
    const policy = normalizePasswordPolicy({
      minLength: 6,
      maxLength: 10,
      requireUppercase: true,
      requireLowercase: true,
      requireNumbers: true,
      requireSpecial: true,
    });
    assert.strictEqual(validatePassword("", policy), PasswordErrors.TooShort);
    assert.strictEqual(validatePassword("Ab1!", policy), PasswordErrors.TooShort);
    assert.strictEqual(validatePassword("Abcdef1!xyz", policy), PasswordErrors.TooLong);
    assert.strictEqual(validatePassword("abcdef1!", policy), PasswordErrors.NeedsUppercase);
    assert.strictEqual(validatePassword("ABCDEF1!", policy), PasswordErrors.NeedsLowercase);
    assert.strictEqual(validatePassword("Abcdefg!", policy), PasswordErrors.NeedsNumber);
    assert.strictEqual(validatePassword("Abcdefg1", policy), PasswordErrors.NeedsSpecial);
    assert.strictEqual(validatePassword("Abcdef1!", policy), null);
    // Any non letter/digit counts as special (same rule as the Unity helper).
    assert.strictEqual(validatePassword("Abcdef1 ", policy), null);
  });

  it("a 6 character password passes with the shipped minimum of 6", () => {
    loadGameConfig({ passwordPolicy: { minLength: 6, maxLength: 25 } });
    assert.strictEqual(validatePassword("abc123"), null);
    assert.strictEqual(validatePassword("abc12"), PasswordErrors.TooShort);
  });
});
