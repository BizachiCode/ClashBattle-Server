import { BattleEvent } from "../../modules/BattleSimulation/Events/BattleSimulationEvents.js";

/**
 * @summary Puts the realtime combat feedback on the wire (see
 * modules/BattleSimulation/Combat/CombatFeedback.ts):
 *  - every "combat_hit" of a tick is batched into ONE "combat_hits" message
 *    `{ hits: [...] }` (post-hit hp + sim tick per hit), so the client drops
 *    the bars on its render clock and never loses the lethal hp=0 to schema
 *    patch coalescing;
 *  - "unit_died" is broadcast as-is (tick, killer, cause, overkill, cell) so
 *    the client can hold the death until the killing blow is drawn.
 *
 * Messages are sent immediately (independent of the patch clock). The room
 * force-flushes the schema patch right after (shouldForceImmediateSnapshotForEvents),
 * so the message and the matching state leave the server in the same tick.
 */
export class BattleRoomCombatFeedback {
  private readonly hitBuffer: unknown[] = [];
  private readonly deathBuffer: unknown[] = [];

  constructor(
    private readonly broadcast: (type: string, payload: unknown) => void,
  ) {}

  /** Forwards the combat feedback events of one drained tick. */
  forward(events: readonly BattleEvent[]): void {
    const hits = this.hitBuffer;
    const deaths = this.deathBuffer;
    hits.length = 0;
    deaths.length = 0;

    for (const event of events) {
      if (event.type === "combat_hit") {
        hits.push(event.payload);
      } else if (event.type === "unit_died") {
        deaths.push(event.payload);
      }
    }

    // Hits first: the lethal hit (who/how) reaches the client before the death.
    if (hits.length > 0) {
      // Copy: never hand the reused buffer to the transport.
      this.broadcast("combat_hits", { hits: hits.slice() });
    }
    for (const death of deaths) {
      this.broadcast("unit_died", death);
    }

    hits.length = 0;
    deaths.length = 0;
  }
}
