import { Repository } from "typeorm";
import { PlayerEmojiLoadout } from "../../entities/PlayerEmojiLoadout.js";
import { User } from "../../entities/User.js";
import { EmojiSettingsStore } from "../Store/EmojiSettingsStore.js";
import { EmojiLoadoutResultDto } from "../DTOs/EmojiLoadoutDTO.js";

/**
 * Server-authoritative battle emoji loadout. Persists per-user in
 * `player_emoji_loadouts` so the choice survives logouts and account
 * transfers across devices.
 */
export class EmojiLoadoutService {
  constructor(
    private readonly loadoutRepo: Repository<PlayerEmojiLoadout>,
    private readonly userRepo: Repository<User>,
  ) {}

  /**
   * Returns the user's current loadout, creating a default row from the
   * EmojiSettings catalog on first access.
   */
  async getLoadout(userId: number): Promise<EmojiLoadoutResultDto> {
    const row = await this.ensureRow(userId);
    return { emojiIds: row.emojiIds ?? [] };
  }

  /**
   * Replaces the loadout with a new list. The list is normalized:
   * - trimmed strings, deduplicated case-insensitively
   * - invalid ids (not in catalog or not allowInBattle) are dropped
   * - capped at the configured battleLoadoutSize
   */
  async setLoadout(userId: number, emojiIds: string[]): Promise<EmojiLoadoutResultDto> {
    const row = await this.ensureRow(userId);
    row.emojiIds = this.normalize(emojiIds);
    await this.loadoutRepo.save(row);
    return { emojiIds: row.emojiIds };
  }

  /**
   * Appends a single emoji to the loadout. Errors if the emoji is invalid,
   * already equipped, or the loadout is full.
   */
  async equip(userId: number, emojiId: string): Promise<EmojiLoadoutResultDto> {
    const id = (emojiId ?? "").trim();
    if (!id) throw new Error("EMOJI_ID_INVALID");

    if (!EmojiSettingsStore.isValidBattleEmoji(id)) {
      throw new Error("EMOJI_NOT_ALLOWED_IN_BATTLE");
    }

    const row = await this.ensureRow(userId);
    const current = row.emojiIds ?? [];
    const lower = current.map((e) => e.toLowerCase());

    if (lower.includes(id.toLowerCase())) {
      throw new Error("EMOJI_ALREADY_EQUIPPED");
    }

    const limit = this.getLimit();
    if (current.length >= limit) {
      throw new Error("EMOJI_LOADOUT_FULL");
    }

    row.emojiIds = [...current, id];
    await this.loadoutRepo.save(row);
    return { emojiIds: row.emojiIds };
  }

  /**
   * Removes a single emoji from the loadout. No-op if not present (still
   * returns current state instead of throwing - UI flow is "click to toggle").
   */
  async unequip(userId: number, emojiId: string): Promise<EmojiLoadoutResultDto> {
    const id = (emojiId ?? "").trim();
    if (!id) throw new Error("EMOJI_ID_INVALID");

    const row = await this.ensureRow(userId);
    const current = row.emojiIds ?? [];
    const next = current.filter(
      (e) => e.toLowerCase() !== id.toLowerCase(),
    );

    if (next.length !== current.length) {
      row.emojiIds = next;
      await this.loadoutRepo.save(row);
    }

    return { emojiIds: row.emojiIds };
  }

  // ----------------------------------------------------
  // Private
  // ----------------------------------------------------
  private async ensureRow(userId: number): Promise<PlayerEmojiLoadout> {
    let row = await this.loadoutRepo.findOne({
      where: { user: { id: userId } },
    });

    if (!row) {
      const user = await this.userRepo.findOne({ where: { id: userId } });
      if (!user) throw new Error("USER_NOT_FOUND");

      row = this.loadoutRepo.create({
        user,
        emojiIds: this.buildDefaultLoadout(),
      });
      await this.loadoutRepo.save(row);
    } else {
      // Heal legacy/broken rows in place so a single corrupt entry doesn't
      // perma-break the user's wheel.
      const normalized = this.normalize(row.emojiIds ?? []);
      if (normalized.length !== (row.emojiIds?.length ?? 0)) {
        row.emojiIds = normalized;
        await this.loadoutRepo.save(row);
      }
    }

    return row;
  }

  private normalize(input: string[] | null | undefined): string[] {
    const limit = this.getLimit();
    const seen = new Set<string>();
    const result: string[] = [];

    for (const raw of input ?? []) {
      const id = (raw ?? "").trim();
      if (!id) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      if (!EmojiSettingsStore.isValidBattleEmoji(id)) continue;

      seen.add(key);
      result.push(id);
      if (result.length >= limit) break;
    }

    if (result.length === 0) {
      return this.buildDefaultLoadout();
    }

    return result;
  }

  private buildDefaultLoadout(): string[] {
    const cfg = EmojiSettingsStore.get();
    const limit = this.getLimit();
    const sorted = [...(cfg.emojis ?? [])].sort(
      (a, b) => (a?.sortOrder ?? 0) - (b?.sortOrder ?? 0),
    );

    const result: string[] = [];
    for (const e of sorted) {
      if (!e || !e.allowInBattle) continue;
      const id = (e.emojiId ?? "").trim();
      if (!id) continue;
      result.push(id);
      if (result.length >= limit) break;
    }
    return result;
  }

  private getLimit(): number {
    const cfg = EmojiSettingsStore.tryGet();
    return Math.max(1, Math.floor(cfg?.battleLoadoutSize ?? 8));
  }
}
