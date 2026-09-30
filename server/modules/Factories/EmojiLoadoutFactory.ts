import { AppDataSource } from "../../database.js";
import { PlayerEmojiLoadout } from "../../entities/PlayerEmojiLoadout.js";
import { User } from "../../entities/User.js";
import { EmojiLoadoutService } from "../Services/EmojiLoadoutService.js";

export function getEmojiLoadoutService(): EmojiLoadoutService {
  return new EmojiLoadoutService(
    AppDataSource.getRepository(PlayerEmojiLoadout),
    AppDataSource.getRepository(User),
  );
}
