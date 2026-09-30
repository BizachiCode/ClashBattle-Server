// src/modules/Services/ClanWarService.ts

import { In, IsNull, LessThan, LessThanOrEqual, Not, Repository } from "typeorm";
import { Clan } from "../../entities/Clan.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { ClanWarRace } from "../../entities/ClanWarRace.js";
import { ClanWarRaceClan } from "../../entities/ClanWarRaceClan.js";
import { ClanWarParticipant } from "../../entities/ClanWarParticipant.js";
import { BattleMatch } from "../../entities/BattleMatch.js";
import { User } from "../../entities/User.js";
import { ClanWarSettingsStore } from "../Store/ClanWarSettingsStore.js";
import { withAdvisoryLock } from "../Infra/DistributedLock.js";
import { ClanWarTicketContext, MatchmakingService } from "./MatchmakingService.js";
import { EnqueueResult } from "../DTOs/MatchmakingDTO.js";
import {
  ProgressionRewardConfig,
  ProgressionRewardService,
} from "./ProgressionRewardService.js";
import {
  ClanWarBattleSettlementDTO,
  ClanWarClanStandingDTO,
  ClanWarLeaderboardDTO,
  ClanWarLogDTO,
  ClanWarParticipantDTO,
  ClanWarStateDTO,
} from "../DTOs/ClanWarDTO.js";

// ── War-week clock ──
// Every race follows one global weekly calendar anchored to Monday
// 2024-01-01 00:00 UTC. The phase is derived from time, never stored.

const WEEK_EPOCH_MS = Date.UTC(2024, 0, 1);
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export const WAR_PHASE_TRAINING = 0;
export const WAR_PHASE_WAR = 1;
export const WAR_PHASE_FINISHED = 2;

/** Races whose standings a single cron sweep settles / retries. */
const SWEEP_BATCH_SIZE = 50;

/** A reward pass for a big race can take a while; the lock must outlive it. */
const REWARDS_LOCK_TTL_MS = 5 * 60 * 1000;
const REWARDS_LOCK_BUSY = "CLAN_WAR_REWARDS_BUSY";

function currentWeekIndex(nowMs: number): number {
  return Math.floor((nowMs - WEEK_EPOCH_MS) / WEEK_MS);
}

function weekStartMs(weekIndex: number): number {
  return WEEK_EPOCH_MS + weekIndex * WEEK_MS;
}

function dayIndexAt(nowMs: number, weekIndex: number): number {
  return Math.min(
    6,
    Math.max(0, Math.floor((nowMs - weekStartMs(weekIndex)) / DAY_MS)),
  );
}

/** Day-of-week index (0..6) of a race, measured from its own startedAt. */
function raceDayIndex(race: ClanWarRace, nowMs: number): number {
  const startMs = race.startedAt
    ? race.startedAt.getTime()
    : weekStartMs(race.weekIndex);
  return Math.min(6, Math.max(0, Math.floor((nowMs - startMs) / DAY_MS)));
}

/**
 * ClanWarService
 * Server-authoritative river-race clan wars:
 *  - weekly races shared by up to clansPerRace clans (training days + war days)
 *  - fame from war battles moves the clan boat toward the finish line
 *  - colosseum weeks rank purely by fame (no early finish)
 *  - week-end settlement applies war trophies and placement rewards
 */
export class ClanWarService {
  constructor(
    private readonly raceRepo: Repository<ClanWarRace>,
    private readonly raceClanRepo: Repository<ClanWarRaceClan>,
    private readonly participantRepo: Repository<ClanWarParticipant>,
    private readonly clanRepo: Repository<Clan>,
    private readonly memberRepo: Repository<ClanMember>,
    private readonly rewards: ProgressionRewardService,
    private readonly matchmaking: MatchmakingService,
  ) {}

  // ════════════════════════════════════════════
  //  STATE
  // ════════════════════════════════════════════

  async getStateForUser(userId: number): Promise<ClanWarStateDTO> {
    const member = await this.memberRepo.findOne({
      where: { user: { id: userId } },
      relations: ["clan"],
    });
    if (!member?.clan) {
      throw new Error("NOT_IN_CLAN");
    }

    const clan = member.clan;
    const nowMs = Date.now();
    const weekIndex = currentWeekIndex(nowMs);

    await this.settleOverdueRacesOfClan(clan, nowMs);

    const raceClan = await this.getOrJoinRace(clan, nowMs);
    if (!raceClan) {
      return this.buildNoRaceState(clan, nowMs, "RACE_JOIN_CLOSED");
    }

    const race = raceClan.race;
    await this.settleRaceIfDue(race, nowMs);

    const standings = await this.raceClanRepo.find({
      where: { race: { id: race.id } },
      relations: ["clan"],
    });

    const participants = await this.participantRepo.find({
      where: { race: { id: race.id }, clan: { id: clan.id } },
      relations: ["user", "user.profile"],
    });

    const cfg = ClanWarSettingsStore.get();
    const phase = this.phaseAt(race, nowMs);
    const dayIndex = raceDayIndex(race, nowMs);
    const decksUsedToday = await this.countDecksUsedToday(userId, race.weekIndex, nowMs);

    const clanDTOs: ClanWarClanStandingDTO[] = this.sortStandings(standings).map(
      (rc, index) => ({
        clanId: rc.clan?.id ?? 0,
        name: rc.clan?.name ?? "",
        tag: rc.clan?.tag ?? "",
        badgeId: rc.clan?.badgeId ?? "",
        fame: rc.fame,
        warTrophies: rc.clan?.warTrophies ?? 0,
        finishRank: rc.finishRank,
        position: rc.finalRank > 0 ? rc.finalRank : index + 1,
        isMyClan: rc.clan?.id === clan.id,
      }),
    );

    const participantDTOs: ClanWarParticipantDTO[] = participants
      .sort((a, b) => b.fame - a.fame)
      .map((p) => ({
        userId: p.user?.id ?? 0,
        displayName:
          p.user?.profile?.displayName || p.user?.profile?.nickname || "Player",
        fame: p.fame,
        decksUsedToday: p.lastDeckDayIndex === dayIndex ? p.decksUsedToday : 0,
        decksUsedTotal: p.decksUsedTotal,
        battlesPlayed: p.battlesPlayed,
        battlesWon: p.battlesWon,
      }));

    return {
      hasRace: true,
      reason: "",
      raceId: race.raceId,
      seasonId: race.seasonId,
      weekIndex: race.weekIndex,
      isColosseum: !!race.isColosseum,
      state: phase,
      dayIndex,
      trainingEndsAtMs: race.trainingEndsAt.getTime(),
      warEndsAtMs: race.warEndsAt.getTime(),
      nextWeekStartMs: weekStartMs(weekIndex + 1),
      nowMs,
      finishLineFame: cfg.finishLineFame,
      warDecksPerDay: cfg.warDecksPerDay,
      decksRemainingToday: Math.max(0, cfg.warDecksPerDay - decksUsedToday),
      myClanId: clan.id,
      myLeagueId: ClanWarSettingsStore.resolveLeague(clan.warTrophies).leagueId,
      clans: clanDTOs,
      participants: participantDTOs,
    };
  }

  private buildNoRaceState(
    clan: Clan,
    nowMs: number,
    reason: string,
  ): ClanWarStateDTO {
    const cfg = ClanWarSettingsStore.get();
    const weekIndex = currentWeekIndex(nowMs);
    return {
      hasRace: false,
      reason,
      raceId: "",
      seasonId: this.seasonIdOf(weekIndex),
      weekIndex,
      isColosseum: this.isColosseumWeek(weekIndex),
      state: WAR_PHASE_FINISHED,
      dayIndex: dayIndexAt(nowMs, weekIndex),
      trainingEndsAtMs: 0,
      warEndsAtMs: 0,
      nextWeekStartMs: weekStartMs(weekIndex + 1),
      nowMs,
      finishLineFame: cfg.finishLineFame,
      warDecksPerDay: cfg.warDecksPerDay,
      decksRemainingToday: 0,
      myClanId: clan.id,
      myLeagueId: ClanWarSettingsStore.resolveLeague(clan.warTrophies).leagueId,
      clans: [],
      participants: [],
    };
  }

  // ════════════════════════════════════════════
  //  BATTLE START
  // ════════════════════════════════════════════

  /**
   * Checks war eligibility, then queues the player on the regular matchmaking
   * queue with the war mode id and the race/clan it counts for. The war deck
   * is consumed when the battle is settled, so a cancelled queue costs nothing.
   */
  async startWarBattle(
    userId: number,
    preferredRegion?: string,
  ): Promise<EnqueueResult> {
    const member = await this.memberRepo.findOne({
      where: { user: { id: userId } },
      relations: ["clan"],
    });
    if (!member?.clan) {
      throw new Error("NOT_IN_CLAN");
    }

    const nowMs = Date.now();
    await this.settleOverdueRacesOfClan(member.clan, nowMs);
    const raceClan = await this.getOrJoinRace(member.clan, nowMs);
    if (!raceClan) {
      throw new Error("NO_ACTIVE_RACE");
    }

    const race = raceClan.race;
    if (race.settledAt || this.phaseAt(race, nowMs) === WAR_PHASE_FINISHED) {
      throw new Error("WAR_WEEK_ENDED");
    }

    const cfg = ClanWarSettingsStore.get();
    const decksUsedToday = await this.countDecksUsedToday(userId, race.weekIndex, nowMs);
    if (decksUsedToday >= cfg.warDecksPerDay) {
      throw new Error("NO_WAR_DECKS_LEFT");
    }

    const context: ClanWarTicketContext = {
      raceId: race.id,
      clanId: member.clan.id,
    };
    // Forced mode id: the war mode is not listed in gameplay_settings, and the
    // client-facing resolver drops reserved "clan_war" ids on purpose.
    return this.matchmaking.enqueue(userId, cfg.warModeId, preferredRegion, true, context);
  }

  /**
   * War decks the player used today, summed over every race of the week, so
   * changing clans mid-week never grants extra decks.
   */
  private async countDecksUsedToday(
    userId: number,
    weekIndex: number,
    nowMs: number,
  ): Promise<number> {
    const rows = await this.participantRepo.find({
      where: { user: { id: userId }, race: { weekIndex } },
      relations: ["race"],
    });

    let used = 0;
    for (const row of rows) {
      if (row.race && row.lastDeckDayIndex === raceDayIndex(row.race, nowMs)) {
        used += row.decksUsedToday;
      }
    }
    return used;
  }

  // ════════════════════════════════════════════
  //  BATTLE SETTLEMENT (called by BattleMatchSettlementService)
  // ════════════════════════════════════════════

  /**
   * Awards fame and consumes a war deck for every human player of a finished
   * war battle. Fame goes to the race/clan captured when the battle was
   * queued (`contexts`, keyed by user id); a player who left that clan since
   * gets nothing. A draw counts as a loss for both sides.
   */
  async registerWarBattleResult(
    match: BattleMatch,
    winnerUserId: number | null,
    contexts: Map<number, ClanWarTicketContext>,
  ): Promise<ClanWarBattleSettlementDTO[]> {
    const players = [match.player1, match.player2].filter(
      (p): p is User => !!p && typeof p.id === "number",
    );

    const results: ClanWarBattleSettlementDTO[] = [];
    for (const player of players) {
      try {
        const dto = await this.applyPlayerWarResult(
          player.id,
          winnerUserId !== null && winnerUserId === player.id,
          contexts.get(player.id) ?? null,
        );
        if (dto) results.push(dto);
      } catch (error) {
        console.warn(
          `[ClanWarService] war settlement failed for user=${player.id} match=${match.matchId}`,
          error,
        );
      }
    }
    return results;
  }

  private async applyPlayerWarResult(
    userId: number,
    isWin: boolean,
    context: ClanWarTicketContext | null,
  ): Promise<ClanWarBattleSettlementDTO | null> {
    if (!context) return null;

    const stillMember = await this.memberRepo.exists({
      where: { user: { id: userId }, clan: { id: context.clanId } },
    });
    if (!stillMember) return null;

    const raceClan = await this.raceClanRepo.findOne({
      where: { race: { id: context.raceId }, clan: { id: context.clanId } },
      relations: ["race"],
    });
    if (!raceClan?.race) return null;

    const race = raceClan.race;
    const nowMs = Date.now();
    const phase = this.phaseAt(race, nowMs);
    if (race.settledAt || phase === WAR_PHASE_FINISHED) return null;

    const cfg = ClanWarSettingsStore.get();
    const usedBefore = await this.countDecksUsedToday(userId, race.weekIndex, nowMs);
    if (usedBefore >= cfg.warDecksPerDay) {
      return null;
    }

    const baseFame = isWin ? cfg.warBattleWinFame : cfg.warBattleLossFame;
    const fame =
      phase === WAR_PHASE_TRAINING
        ? Math.floor(baseFame * cfg.trainingFameMultiplier)
        : baseFame;
    const dayIndex = raceDayIndex(race, nowMs);
    const clanId = context.clanId;

    return this.raceRepo.manager.transaction(async (manager) => {
      // Lock the boat: fame increments and the finish-rank check must be
      // serialized across settlements of the same clan.
      const lockedRaceClan = await manager.findOne(ClanWarRaceClan, {
        where: { id: raceClan.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!lockedRaceClan) return null;

      // TypeORM can't combine a pessimistic lock with a relation-based where
      // (implicit join), so resolve the id first and lock by primary key.
      const participantId = (
        await manager.findOne(ClanWarParticipant, {
          where: {
            race: { id: race.id },
            clan: { id: clanId },
            user: { id: userId },
          },
        })
      )?.id;

      let participant = participantId
        ? await manager.findOne(ClanWarParticipant, {
            where: { id: participantId },
            lock: { mode: "pessimistic_write" },
          })
        : null;
      if (!participant) {
        participant = manager.create(ClanWarParticipant, {
          race: { id: race.id } as ClanWarRace,
          clan: { id: clanId } as Clan,
          user: { id: userId } as User,
          fame: 0,
          decksUsedToday: 0,
          lastDeckDayIndex: dayIndex,
          decksUsedTotal: 0,
          battlesPlayed: 0,
          battlesWon: 0,
          rewardsGranted: false,
        });
      }

      if (participant.lastDeckDayIndex !== dayIndex) {
        participant.decksUsedToday = 0;
        participant.lastDeckDayIndex = dayIndex;
      }

      participant.fame += fame;
      participant.decksUsedToday += 1;
      participant.decksUsedTotal += 1;
      participant.battlesPlayed += 1;
      if (isWin) participant.battlesWon += 1;

      lockedRaceClan.fame += fame;

      // The boat crosses the finish line only on war days, never on colosseum weeks.
      let finishedRace = false;
      if (
        phase === WAR_PHASE_WAR &&
        !race.isColosseum &&
        !lockedRaceClan.finishedAt &&
        lockedRaceClan.fame >= cfg.finishLineFame
      ) {
        const alreadyFinished = await manager.count(ClanWarRaceClan, {
          where: { race: { id: race.id }, finishedAt: Not(IsNull()) },
        });
        lockedRaceClan.finishedAt = new Date(nowMs);
        lockedRaceClan.finishRank = alreadyFinished + 1;
        finishedRace = true;
      }

      await manager.save(participant);
      await manager.save(lockedRaceClan);

      return {
        userId,
        fameEarned: fame,
        clanFame: lockedRaceClan.fame,
        decksRemainingToday: Math.max(0, cfg.warDecksPerDay - usedBefore - 1),
        finishedRace,
      };
    });
  }

  // ════════════════════════════════════════════
  //  RACE LIFECYCLE
  // ════════════════════════════════════════════

  /**
   * The clan's boat in this week's race, joining (or creating) a race when the
   * clan has none yet. Returns null when joining is closed for the week.
   */
  private async getOrJoinRace(
    clan: Clan,
    nowMs: number,
  ): Promise<ClanWarRaceClan | null> {
    const weekIndex = currentWeekIndex(nowMs);

    const existing = await this.raceClanRepo.findOne({
      where: { clan: { id: clan.id }, race: { weekIndex } },
      relations: ["race", "clan"],
    });
    if (existing) return existing;

    const cfg = ClanWarSettingsStore.get();
    const dayIndex = dayIndexAt(nowMs, weekIndex);
    if (dayIndex >= cfg.trainingDays + cfg.warDays) {
      return null; // week already over
    }
    if (dayIndex >= cfg.trainingDays && !cfg.allowJoinDuringWarDays) {
      return null; // war days started, wait for next week
    }

    // Per-clan lock: two members opening the war tab together must not
    // enroll the clan into two races.
    return withAdvisoryLock(
      {
        key: `clanwar:join:${clan.id}`,
        dataSource: this.raceRepo.manager.connection,
        timeoutError: "CLAN_WAR_LOCK_TIMEOUT",
      },
      async () => {
        const recheck = await this.raceClanRepo.findOne({
          where: { clan: { id: clan.id }, race: { weekIndex } },
          relations: ["race", "clan"],
        });
        if (recheck) return recheck;

        const leagueIndex = ClanWarSettingsStore.resolveLeagueIndex(clan.warTrophies);

        // Prefer a race in the clan's league, then any open race, so small
        // player bases still get full groups.
        const race =
          (await this.claimOpenRaceSlot(weekIndex, cfg.clansPerRace, leagueIndex)) ??
          (await this.claimOpenRaceSlot(weekIndex, cfg.clansPerRace, null)) ??
          (await this.createRace(weekIndex, leagueIndex));

        const raceClan = this.raceClanRepo.create({
          race,
          clan,
          fame: 0,
          finishedAt: null,
          finishRank: 0,
          finalRank: 0,
          warTrophyDelta: 0,
          rewardMultiplier: 1,
        });
        await this.raceClanRepo.save(raceClan);

        raceClan.race = race;
        raceClan.clan = clan;
        return raceClan;
      },
    );
  }

  /**
   * Takes one slot of an open race with a guarded increment, so two clans
   * joining at the same time can't push a race past clansPerRace.
   */
  private async claimOpenRaceSlot(
    weekIndex: number,
    clansPerRace: number,
    leagueIndex: number | null,
  ): Promise<ClanWarRace | null> {
    const candidates = await this.raceRepo.find({
      where: {
        weekIndex,
        clanCount: LessThan(clansPerRace),
        settledAt: IsNull(),
        ...(leagueIndex === null ? {} : { leagueIndex }),
      },
      order: { id: "ASC" },
      take: 5,
    });

    for (const race of candidates) {
      const claimed = await this.raceRepo
        .createQueryBuilder()
        .update(ClanWarRace)
        .set({ clanCount: () => "clanCount + 1" })
        .where("id = :id", { id: race.id })
        .andWhere("clanCount < :max", { max: clansPerRace })
        .andWhere("settledAt IS NULL")
        .execute();
      if ((claimed.affected ?? 0) > 0) {
        race.clanCount += 1;
        return race;
      }
    }
    return null;
  }

  private async createRace(weekIndex: number, leagueIndex: number): Promise<ClanWarRace> {
    const cfg = ClanWarSettingsStore.get();
    const startMs = weekStartMs(weekIndex);
    const race = this.raceRepo.create({
      raceId: this.generateRaceId(weekIndex),
      seasonId: this.seasonIdOf(weekIndex),
      weekIndex,
      isColosseum: this.isColosseumWeek(weekIndex),
      leagueIndex,
      clanCount: 1,
      startedAt: new Date(startMs),
      trainingEndsAt: new Date(startMs + cfg.trainingDays * DAY_MS),
      warEndsAt: new Date(startMs + (cfg.trainingDays + cfg.warDays) * DAY_MS),
      settledAt: null,
    });
    return this.raceRepo.save(race);
  }

  /** Phase derived from time. */
  private phaseAt(race: ClanWarRace, nowMs: number): number {
    if (race.settledAt) return WAR_PHASE_FINISHED;
    if (nowMs >= race.warEndsAt.getTime()) return WAR_PHASE_FINISHED;
    if (nowMs >= race.trainingEndsAt.getTime()) return WAR_PHASE_WAR;
    return WAR_PHASE_TRAINING;
  }

  private sortStandings(standings: ClanWarRaceClan[]): ClanWarRaceClan[] {
    return [...standings].sort((a, b) => {
      if (a.finalRank > 0 && b.finalRank > 0) return a.finalRank - b.finalRank;
      const aFinish = a.finishRank > 0 ? a.finishRank : Number.MAX_SAFE_INTEGER;
      const bFinish = b.finishRank > 0 ? b.finishRank : Number.MAX_SAFE_INTEGER;
      if (aFinish !== bFinish) return aFinish - bFinish;
      if (b.fame !== a.fame) return b.fame - a.fame;
      return (a.clan?.id ?? 0) - (b.clan?.id ?? 0);
    });
  }

  // ════════════════════════════════════════════
  //  WEEK-END SETTLEMENT
  // ════════════════════════════════════════════

  /**
   * Settles a race whose war days are over. The standings are applied right
   * away; rewards are paid in the background (see grantPendingRewards).
   * Safe to call repeatedly.
   */
  async settleRaceIfDue(race: ClanWarRace, nowMs: number): Promise<boolean> {
    if (race.settledAt) return false;
    if (nowMs < race.warEndsAt.getTime()) return false;

    await this.settleRaceStandings(race.id);
    race.settledAt = race.settledAt ?? new Date(nowMs);
    this.grantPendingRewardsInBackground(race.id);
    return true;
  }

  /**
   * Lazy settlement: races of past weeks end exactly when the new week starts,
   * so they are settled on the clan's first request of the week (not only by
   * the cron). Settling changes the clan's war trophies, which pick the league
   * of this week's race, so `clan` is refreshed afterwards.
   */
  private async settleOverdueRacesOfClan(clan: Clan, nowMs: number): Promise<void> {
    const overdue = await this.raceClanRepo.find({
      where: {
        clan: { id: clan.id },
        race: { settledAt: IsNull(), warEndsAt: LessThanOrEqual(new Date(nowMs)) },
      },
      relations: ["race"],
    });

    if (overdue.length === 0) return;

    for (const rc of overdue) {
      if (!rc.race) continue;
      try {
        await this.settleRaceIfDue(rc.race, nowMs);
      } catch (error) {
        console.warn(
          `[ClanWarService] lazy settlement failed for race id=${rc.race.id}`,
          error,
        );
      }
    }

    const fresh = await this.clanRepo.findOne({ where: { id: clan.id } });
    if (fresh) clan.warTrophies = fresh.warTrophies;
  }

  /**
   * Cron sweep: settles races nobody looked at, then retries rewards that
   * were not granted on races that are already settled.
   */
  async settleDueRaces(): Promise<number> {
    const due = await this.raceRepo.find({
      where: { settledAt: IsNull(), warEndsAt: LessThan(new Date()) },
      order: { warEndsAt: "ASC" },
      take: SWEEP_BATCH_SIZE,
    });

    let settled = 0;
    for (const race of due) {
      try {
        if (await this.settleRaceStandings(race.id)) settled += 1;
      } catch (error) {
        console.warn(
          `[ClanWarService] failed to settle race id=${race.id}`,
          error,
        );
      }
    }

    const pendingRaceIds = await this.participantRepo
      .createQueryBuilder("p")
      .innerJoin("p.race", "race")
      .select("DISTINCT race.id", "raceId")
      .where("p.rewardsGranted = :granted", { granted: false })
      .andWhere("race.settledAt IS NOT NULL")
      .limit(SWEEP_BATCH_SIZE)
      .getRawMany<{ raceId: number }>();

    for (const row of pendingRaceIds) {
      await this.grantPendingRewards(Number(row.raceId));
    }

    return settled;
  }

  /**
   * Final ranks and war trophies in one transaction. Returns false when the
   * race was already settled (another request or node got there first).
   */
  private async settleRaceStandings(raceId: number): Promise<boolean> {
    const cfg = ClanWarSettingsStore.get();

    return this.raceRepo.manager.transaction(async (manager) => {
      const race = await manager.findOne(ClanWarRace, {
        where: { id: raceId },
        lock: { mode: "pessimistic_write" },
      });
      if (!race || race.settledAt) return false;

      const raceClans = await manager.find(ClanWarRaceClan, {
        where: { race: { id: race.id } },
        relations: ["clan"],
      });

      const sorted = this.sortStandings(raceClans);
      const deltas = cfg.warTrophyDeltasByRank;
      // A clan racing alone keeps its war trophies (rank rewards still apply).
      const hasOpponents = sorted.length > 1;

      for (let i = 0; i < sorted.length; i++) {
        const rc = sorted[i];
        const baseDelta = hasOpponents ? deltas[Math.min(i, deltas.length - 1)] ?? 0 : 0;
        const delta = Math.round(
          baseDelta * (race.isColosseum ? cfg.colosseumTrophyMultiplier : 1),
        );

        rc.finalRank = i + 1;
        rc.warTrophyDelta = delta;

        if (rc.clan) {
          // Reward multiplier of the league the clan raced in (before the change).
          rc.rewardMultiplier = ClanWarSettingsStore.resolveLeague(
            rc.clan.warTrophies,
          ).rewardMultiplier;

          if (delta !== 0) {
            // Relative update: never overwrite columns other code keeps writing.
            await manager
              .createQueryBuilder()
              .update(Clan)
              .set({ warTrophies: () => "GREATEST(0, warTrophies + :warTrophyDelta)" })
              .setParameter("warTrophyDelta", delta)
              .where("id = :id", { id: rc.clan.id })
              .execute();
          }
        }

        await manager.save(rc);
      }

      race.settledAt = new Date();
      await manager.save(race);
      return true;
    });
  }

  private grantPendingRewardsInBackground(raceId: number): void {
    void this.grantPendingRewards(raceId).catch((error) => {
      console.warn(`[ClanWarService] reward pass failed for race id=${raceId}`, error);
    });
  }

  /**
   * Pays the week-end rewards of a settled race to every participant still
   * flagged rewardsGranted=false. One pass per race at a time (cluster lock);
   * a failed grant leaves the flag false so the cron retries it.
   *
   * A participant must still be a member of the clan the boat belongs to, so
   * a player who changed clans mid-week is paid once, by their current clan.
   */
  async grantPendingRewards(raceId: number): Promise<void> {
    try {
      await withAdvisoryLock(
        {
          key: `clanwar:rewards:${raceId}`,
          dataSource: this.raceRepo.manager.connection,
          timeoutError: REWARDS_LOCK_BUSY,
          acquireTimeoutMs: 100,
          ttlMs: REWARDS_LOCK_TTL_MS,
        },
        () => this.grantPendingRewardsLocked(raceId),
      );
    } catch (error) {
      if ((error as Error)?.message === REWARDS_LOCK_BUSY) return;
      throw error;
    }
  }

  private async grantPendingRewardsLocked(raceId: number): Promise<void> {
    const race = await this.raceRepo.findOne({ where: { id: raceId } });
    if (!race?.settledAt) return;

    const cfg = ClanWarSettingsStore.get();

    const boats = await this.raceClanRepo.find({
      where: { race: { id: raceId } },
      relations: ["clan"],
    });
    const placementByClan = new Map<number, { rank: number; multiplier: number }>();
    for (const boat of boats) {
      if (boat.clan && boat.finalRank > 0) {
        placementByClan.set(boat.clan.id, {
          rank: boat.finalRank,
          multiplier: boat.rewardMultiplier ?? 1,
        });
      }
    }

    const participants = await this.participantRepo.find({
      where: { race: { id: raceId }, rewardsGranted: false },
      relations: ["clan", "user"],
    });
    if (participants.length === 0) return;

    const participantUserIds = participants
      .map((p) => p.user?.id)
      .filter((id): id is number => typeof id === "number");
    const memberships = participantUserIds.length > 0
      ? await this.memberRepo.find({
          where: { user: { id: In(participantUserIds) } },
          relations: ["user", "clan"],
        })
      : [];
    const clanOfUser = new Map<number, number>();
    for (const m of memberships) {
      if (m.user && m.clan) clanOfUser.set(m.user.id, m.clan.id);
    }

    for (const participant of participants) {
      try {
        const userId = participant.user?.id;
        const clanId = participant.clan?.id;
        const stillMember =
          typeof userId === "number" &&
          typeof clanId === "number" &&
          clanOfUser.get(userId) === clanId;

        if (stillMember) {
          const placement = placementByClan.get(clanId);
          const eligible =
            !!placement &&
            (!cfg.requireParticipationForRewards || participant.fame > 0);

          if (eligible) {
            const rewardConfig = cfg.placementRewards.find(
              (r) => r.rank === placement.rank,
            );
            const scaled = this.scaleRewards(
              rewardConfig?.rewards ?? [],
              placement.multiplier,
            );
            if (scaled.length > 0) {
              await this.rewards.grantConfiguredRewards(userId, scaled, "CLAN_WAR");
            }
          }

          if (
            participant.battlesPlayed > 0 &&
            cfg.warParticipationCurrencyId &&
            cfg.warParticipationAmount > 0
          ) {
            await this.rewards.grantConfiguredRewards(
              userId,
              [
                {
                  rewardType: "Currency",
                  itemId: cfg.warParticipationCurrencyId,
                  amount: cfg.warParticipationAmount,
                },
              ],
              "CLAN_WAR_PARTICIPATION",
            );
          }
        }

        await this.participantRepo.update(
          { id: participant.id },
          { rewardsGranted: true },
        );
      } catch (error) {
        console.warn(
          `[ClanWarService] reward grant failed for participant id=${participant.id}`,
          error,
        );
      }
    }
  }

  /** The league multiplier scales currency amounts only (chests and cards stay 1x). */
  private scaleRewards(
    rewards: ProgressionRewardConfig[],
    multiplier: number,
  ): ProgressionRewardConfig[] {
    return rewards
      .filter((r) => r && r.amount > 0)
      .map((r) => ({
        rewardType: r.rewardType,
        itemId: r.itemId,
        amount:
          r.rewardType?.trim().toLowerCase() === "currency"
            ? Math.max(1, Math.floor(r.amount * multiplier))
            : r.amount,
      }));
  }

  // ════════════════════════════════════════════
  //  LOG & LEADERBOARD
  // ════════════════════════════════════════════

  async getWarLog(userId: number, limit = 10): Promise<ClanWarLogDTO> {
    const member = await this.memberRepo.findOne({
      where: { user: { id: userId } },
      relations: ["clan"],
    });
    if (!member?.clan) {
      throw new Error("NOT_IN_CLAN");
    }

    const take = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.floor(limit))) : 10;
    const entries = await this.raceClanRepo
      .createQueryBuilder("rc")
      .leftJoinAndSelect("rc.race", "race")
      .where("rc.clanId = :clanId", { clanId: member.clan.id })
      .andWhere("race.settledAt IS NOT NULL")
      .orderBy("race.weekIndex", "DESC")
      .take(take)
      .getMany();

    return {
      entries: entries.map((rc) => ({
        raceId: rc.race?.raceId ?? "",
        seasonId: rc.race?.seasonId ?? "",
        weekIndex: rc.race?.weekIndex ?? 0,
        isColosseum: !!rc.race?.isColosseum,
        finalRank: rc.finalRank,
        fame: rc.fame,
        warTrophyDelta: rc.warTrophyDelta,
        endedAtMs: rc.race?.warEndsAt?.getTime() ?? 0,
      })),
    };
  }

  async getLeaderboard(page = 0, limit = 20): Promise<ClanWarLeaderboardDTO> {
    const take = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.floor(limit))) : 20;
    const skip = Number.isFinite(page) ? Math.max(0, Math.floor(page)) * take : 0;

    const clans = await this.clanRepo.find({
      order: { warTrophies: "DESC", totalScore: "DESC", id: "ASC" },
      take,
      skip,
    });

    return {
      clans: clans.map((clan) => ({
        clanId: clan.id,
        name: clan.name,
        tag: clan.tag,
        badgeId: clan.badgeId,
        warTrophies: clan.warTrophies,
        leagueId: ClanWarSettingsStore.resolveLeague(clan.warTrophies).leagueId,
      })),
    };
  }

  // ════════════════════════════════════════════
  //  HELPERS
  // ════════════════════════════════════════════

  private isColosseumWeek(weekIndex: number): boolean {
    const n = ClanWarSettingsStore.get().colosseumEveryNthWeek;
    if (n <= 0) return false;
    return (weekIndex + 1) % n === 0;
  }

  private seasonIdOf(weekIndex: number): string {
    const n = ClanWarSettingsStore.get().colosseumEveryNthWeek;
    const weeksPerSeason = n > 0 ? n : 4;
    return `season_${Math.floor(weekIndex / weeksPerSeason)}`;
  }

  private generateRaceId(weekIndex: number): string {
    return (
      "WR_" +
      weekIndex.toString(36) +
      "_" +
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).substring(2, 8)
    );
  }
}
