// src/modules/DTOs/ProfileDTO.ts

/** Result returned when a nickname change succeeds. */
export interface ChangeNicknameResultDTO {
  nickname: string;
  displayName: string;
  charged: boolean;
  currencyId?: string;
  remainingBalance?: number;
}
