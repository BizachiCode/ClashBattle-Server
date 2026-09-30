import { matchMaker } from "colyseus";
import {
  BattleRoomGateway,
  CreateBattleRoomOptions,
  CreatedBattleRoom,
} from "../Ports/BattleRoomGateway.js";

export class ColyseusBattleRoomGateway implements BattleRoomGateway {
  /**
   * @summary Cheap "is this room still alive?" probe, called on every status
   * poll of a MATCHED ticket. `matchMaker.query()` is an HGETALL over the whole
   * room cache on the Redis driver; `driver.has()` is a single HEXISTS (a Map
   * lookup on the local driver). `findOne({ roomId })` covers drivers without
   * `has()`. The room name isn't re-checked: the id comes from a BattleMatch row.
   */
  async hasBattleRoom(roomId: string): Promise<boolean> {
    const driver = matchMaker.driver as
      | (typeof matchMaker.driver & {
          has?: (roomId: string) => Promise<boolean> | boolean;
        })
      | undefined;

    if (driver && typeof driver.has === "function") {
      return !!(await driver.has(roomId));
    }

    const room = await matchMaker.driver.findOne({ roomId });
    return !!room;
  }

  async createBattleRoom(
    options: CreateBattleRoomOptions,
  ): Promise<CreatedBattleRoom> {
    const room = await matchMaker.createRoom("battle", options);
    return {
      roomId: room.roomId,
    };
  }
}
