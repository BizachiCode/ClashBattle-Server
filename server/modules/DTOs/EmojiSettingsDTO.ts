// src/modules/DTOs/EmojiSettingsDTO.ts

export interface EmojiEntryDTO {
  emojiId: string;
  displayName: string;
  allowInClanChat: boolean;
  allowInBattle: boolean;
  sortOrder: number;
  isAnimated: boolean;
  frameCount: number;
  animationFps: number;
}

export interface EmojiSettingsConfig {
  battleLoadoutSize: number;
  battleSendCooldownSeconds: number;
  emojis: EmojiEntryDTO[];
}
