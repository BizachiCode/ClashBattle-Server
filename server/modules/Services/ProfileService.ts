// src/modules/ProfileService.ts

import { Repository } from "typeorm";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerCurrency } from "../../entities/PlayerCurrency.js";
import { MonetizationService } from "./MonetizationService.js";
import { getNicknamePolicy } from "../Auth/AccountPolicy.js";
import { ChangeNicknameResultDTO } from "../DTOs/ProfileDTO.js";

/**
 * Handles player profile operations such as nickname changes,
 * enforcing nickname policies and optional currency costs.
 */
export class ProfileService {
  constructor(
    private readonly profileRepo: Repository<PlayerProfile>,
    private readonly monetization: MonetizationService
  ) {}

  /**
   * Changes the player's nickname, applying validation rules from GameConfig
   * and optionally charging currency via MonetizationService.
   * Nickname and displayName are always kept identical and must be unique.
   */
  async changeNickname(
    userId: number,
    rawNickname: string
  ): Promise<ChangeNicknameResultDTO> {
    return this.profileRepo.manager.transaction(async (txManager) => {
      const txProfileRepo = txManager.getRepository(PlayerProfile);
      const txCurrencyRepo = txManager.getRepository(PlayerCurrency);
      const txMonetization = new MonetizationService(txCurrencyRepo);
      const txService = new ProfileService(txProfileRepo, txMonetization);
      return txService.changeNicknameInternal(userId, rawNickname);
    });
  }

  private async changeNicknameInternal(
    userId: number,
    rawNickname: string
  ): Promise<ChangeNicknameResultDTO> {
    // Strip HTML/script tags to prevent XSS, then trim
    const sanitized = (rawNickname ?? "").replace(/<[^>]*>/g, "").trim();
    if (!sanitized) {
      throw new Error("NICKNAME_REQUIRED");
    }

    // AccountSettings nickname rules (missing file or key -> the SO defaults).
    const policy = getNicknamePolicy();

    const {
      minLength,
      maxLength,
      canUseSpecial,
      chargeChangeNickname,
      changeNicknameCurrency,
      changeNicknamePrice,
    } = policy;

    const newNickname = sanitized;

    // Length validation
    if (newNickname.length < minLength || newNickname.length > maxLength) {
      throw new Error("NICKNAME_LENGTH_INVALID");
    }

    // Character validation (only alphanumeric when canUseSpecial is false)
    if (!canUseSpecial) {
      const nicknameRegex = /^[A-Za-z0-9]+$/;
      if (!nicknameRegex.test(newNickname)) {
        throw new Error("NICKNAME_INVALID_CHARS");
      }
    }

    // Load current profile
    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
      relations: ["user"],
    });

    if (!profile) {
      throw new Error("PROFILE_NOT_FOUND");
    }

    // Reject if the nickname is exactly the same as current one
    if (profile.nickname === newNickname) {
      throw new Error("NICKNAME_SAME_AS_CURRENT");
    }

    // Uniqueness check (case-insensitive, ignores current profile)
    const conflict = await this.profileRepo
      .createQueryBuilder("profile")
      .where("LOWER(profile.nickname) = LOWER(:nick)", { nick: newNickname })
      .andWhere("profile.id <> :id", { id: profile.id })
      .getOne();

    if (conflict) {
      throw new Error("NICKNAME_TAKEN");
    }

    let charged = false;
    let currencyId: string | undefined;
    let remainingBalance: number | undefined;

    // Optional currency charge
    if (
      chargeChangeNickname &&
      changeNicknamePrice > 0 &&
      changeNicknameCurrency
    ) {
      const balance = await this.monetization.spendCurrency(
        userId,
        changeNicknameCurrency,
        changeNicknamePrice
      );

      charged = true;
      currencyId = balance.currencyId;
      remainingBalance = balance.amount;
    }

    // Apply nickname and displayName change (always identical)
    profile.nickname = newNickname;
    profile.displayName = newNickname;
    await this.profileRepo.save(profile);

    return {
      nickname: profile.nickname,
      displayName: profile.displayName,
      charged,
      currencyId,
      remainingBalance,
    };
  }
}
