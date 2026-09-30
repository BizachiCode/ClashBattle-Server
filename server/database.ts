import "reflect-metadata";
import { DataSource } from "typeorm";
import { env, isProduction, dbConfig } from "./config.js";
import { User } from "./entities/User.js";
import { PlayerProfile } from "./entities/PlayerProfile.js";
import { PlayerCurrency } from "./entities/PlayerCurrency.js";
import { PlayerUnit } from "./entities/PlayerUnit.js";
import { PlayerDeck } from "./entities/PlayerDeck.js";
import { PlayerProgress } from "./entities/PlayerProgress.js";
import { BattleMatch } from "./entities/BattleMatch.js";
import { BattleReplay } from "./entities/BattleReplay.js";
import { MatchmakingTicket } from "./entities/MatchmakingTicket.js";
import { PlayerLootboxLog } from "./entities/PlayerLootboxLog.js";
import { PlayerShopPurchaseLog } from "./entities/PlayerShopPurchaseLog.js";
import { Clan } from "./entities/Clan.js";
import { ClanMember } from "./entities/ClanMember.js";
import { ClanJoinRequest } from "./entities/ClanJoinRequest.js";
import { ClanChatMessage } from "./entities/ClanChatMessage.js";
import { ClanDonationRequest } from "./entities/ClanDonationRequest.js";
import { TelemetryEvent } from "./entities/TelemetryEvent.js";
import { PlayerIAPPurchase } from "./entities/PlayerIAPPurchase.js";
import { PlayerEmojiLoadout } from "./entities/PlayerEmojiLoadout.js";
import { ClanWarRace } from "./entities/ClanWarRace.js";
import { ClanWarRaceClan } from "./entities/ClanWarRaceClan.js";
import { ClanWarParticipant } from "./entities/ClanWarParticipant.js";
import { Friendship } from "./entities/Friendship.js";
import { BlockedUser } from "./entities/BlockedUser.js";
import { FriendlyChallenge } from "./entities/FriendlyChallenge.js";
import {
  PlayerCurrencySubscriber,
  PlayerProfileSubscriber,
  PlayerProgressSubscriber,
  PlayerUnitSubscriber,
} from "./modules/Services/PresencePushSubscriber.js";

function parseEnvBoolean(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined) return fallback;

  const normalized = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

// TypeORM synchronize creates/updates the schema directly from the entity
// definitions in this folder. The kit's entities are the single source of
// truth for the schema, so synchronize is enabled by default - including
// production. There is no migration runner; bringing up a fresh database
// just means pointing the server at an empty MySQL schema and starting it.
const synchronize = parseEnvBoolean("DB_SYNCHRONIZE", true);
const logging = parseEnvBoolean("DB_LOGGING", false);

export const AppDataSource = new DataSource({
  type: "mysql",
  host: env.MYSQL_HOST,
  port: env.MYSQL_PORT,
  username: env.MYSQL_USERNAME,
  password: env.MYSQL_PASSWORD,
  database: env.MYSQL_DATABASE,
  entities: [
    User,
    PlayerProfile,
    PlayerCurrency,
    PlayerUnit,
    PlayerDeck,
    PlayerProgress,
    BattleMatch,
    BattleReplay,
    MatchmakingTicket,
    PlayerLootboxLog,
    PlayerShopPurchaseLog,
    Clan,
    ClanMember,
    ClanJoinRequest,
    ClanChatMessage,
    ClanDonationRequest,
    TelemetryEvent,
    PlayerIAPPurchase,
    PlayerEmojiLoadout,
    ClanWarRace,
    ClanWarRaceClan,
    ClanWarParticipant,
    Friendship,
    BlockedUser,
    FriendlyChallenge,
  ],
  subscribers: [
    PlayerCurrencySubscriber,
    PlayerUnitSubscriber,
    PlayerProgressSubscriber,
    PlayerProfileSubscriber,
  ],
  synchronize,
  logging,
  extra: {
    connectionLimit: dbConfig.connectionLimit,
    connectTimeout: dbConfig.connectTimeout,
    waitForConnections: true,
  },
});

const DB_INIT_TIMEOUT_MS = dbConfig.initTimeoutMs;

export async function initializeDatabase(): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await Promise.race([
      AppDataSource.initialize(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("[DB] MySQL connection timed out after 10s")),
          DB_INIT_TIMEOUT_MS,
        ),
      ),
    ]);

    console.log(
      `[DB] MySQL connected (synchronize=${synchronize}, production=${isProduction}).`,
    );
  }
}
