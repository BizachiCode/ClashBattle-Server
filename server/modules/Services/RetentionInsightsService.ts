import { In, MoreThanOrEqual, Repository } from "typeorm";
import { TelemetryEvent } from "../../entities/TelemetryEvent.js";
import { User } from "../../entities/User.js";

export interface CohortRetentionRow {
  cohortDate: string;
  signups: number;
  activeByDay: Array<{
    day: number;
    activeUsers: number;
    retentionRate: number;
  }>;
}

export interface RetentionCohortResult {
  generatedAt: string;
  filters: {
    days: number;
    windowDays: number;
  };
  totals: {
    cohorts: number;
    users: number;
  };
  cohorts: CohortRetentionRow[];
}

interface CohortUserInfo {
  cohortDate: string;
  cohortStartMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class RetentionInsightsService {
  constructor(
    private readonly userRepo: Repository<User>,
    private readonly telemetryRepo: Repository<TelemetryEvent>,
  ) {}

  async getCohorts(options?: {
    days?: unknown;
    windowDays?: unknown;
  }): Promise<RetentionCohortResult> {
    const days = this.clampInt(options?.days, 1, 365, 30);
    const windowDays = this.clampInt(options?.windowDays, 1, 60, 30);
    const since = new Date(Date.now() - days * DAY_MS);

    const users = await this.userRepo.find({
      where: {
        createdAt: MoreThanOrEqual(since),
      },
      order: { createdAt: "ASC" },
      take: 100000,
    });

    const cohortUsers = new Map<number, CohortUserInfo>();
    const cohortSignups = new Map<string, number>();
    const userActivityDays = new Map<number, Set<number>>();

    for (const user of users) {
      const cohortDate = this.toDayString(user.createdAt);
      const cohortStartMs = this.toDayStart(user.createdAt).getTime();

      cohortUsers.set(user.id, { cohortDate, cohortStartMs });
      cohortSignups.set(cohortDate, (cohortSignups.get(cohortDate) ?? 0) + 1);
      userActivityDays.set(user.id, new Set<number>([0]));
    }

    if (users.length > 0) {
      const userIds = users.map((user) => user.id);
      const events = await this.telemetryRepo.find({
        where: {
          userId: In(userIds),
          createdAt: MoreThanOrEqual(since),
        },
        order: { createdAt: "ASC" },
        take: 300000,
      });

      for (const event of events) {
        if (typeof event.userId !== "number") continue;
        const userInfo = cohortUsers.get(event.userId);
        if (!userInfo) continue;

        const dayOffset = Math.floor(
          (event.createdAt.getTime() - userInfo.cohortStartMs) / DAY_MS,
        );
        if (dayOffset < 0 || dayOffset > windowDays) continue;

        const bucket = userActivityDays.get(event.userId);
        if (!bucket) continue;
        bucket.add(dayOffset);
      }
    }

    const daysToReport = this.buildDaysToReport(windowDays);
    const cohortRows = new Map<string, CohortRetentionRow>();

    for (const [cohortDate, signups] of cohortSignups.entries()) {
      cohortRows.set(cohortDate, {
        cohortDate,
        signups,
        activeByDay: daysToReport.map((day) => ({
          day,
          activeUsers: 0,
          retentionRate: 0,
        })),
      });
    }

    for (const [userId, activeDays] of userActivityDays.entries()) {
      const cohortInfo = cohortUsers.get(userId);
      if (!cohortInfo) continue;

      const cohort = cohortRows.get(cohortInfo.cohortDate);
      if (!cohort) continue;

      for (const dayRow of cohort.activeByDay) {
        if (activeDays.has(dayRow.day)) {
          dayRow.activeUsers += 1;
        }
      }
    }

    const rows = Array.from(cohortRows.values())
      .map((row) => ({
        ...row,
        activeByDay: row.activeByDay.map((dayRow) => ({
          ...dayRow,
          retentionRate:
            row.signups > 0 ? dayRow.activeUsers / row.signups : 0,
        })),
      }))
      .sort((a, b) => a.cohortDate.localeCompare(b.cohortDate));

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        days,
        windowDays,
      },
      totals: {
        cohorts: rows.length,
        users: users.length,
      },
      cohorts: rows,
    };
  }

  private buildDaysToReport(windowDays: number): number[] {
    const base = [1, 2, 3, 7, 14, 30, 45, 60];
    const out: number[] = [0];

    for (const day of base) {
      if (day <= windowDays) out.push(day);
    }

    if (!out.includes(windowDays)) {
      out.push(windowDays);
    }

    return out.sort((a, b) => a - b);
  }

  private toDayStart(date: Date): Date {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
  }

  private toDayString(date: Date): string {
    return this.toDayStart(date).toISOString().slice(0, 10);
  }

  private clampInt(
    value: unknown,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  }
}
