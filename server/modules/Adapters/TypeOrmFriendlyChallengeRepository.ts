import { LessThan, MoreThanOrEqual, Repository } from "typeorm";
import {
  CHALLENGE_ACCEPTED,
  CHALLENGE_PENDING,
  FriendlyChallenge,
} from "../../entities/FriendlyChallenge.js";
import type { ChallengeRecord, FriendlyChallengeRepository } from "../Ports/SocialPorts.js";

function toRecord(row: FriendlyChallenge): ChallengeRecord {
  return {
    id: row.id,
    challengerId: row.challengerId,
    targetId: row.targetId,
    status: row.status,
    matchId: row.matchId ?? null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt ?? new Date(),
    respondedAt: row.respondedAt ?? null,
  };
}

export class TypeOrmFriendlyChallengeRepository implements FriendlyChallengeRepository {
  constructor(private readonly repo: Repository<FriendlyChallenge>) {}

  async findById(id: number): Promise<ChallengeRecord | null> {
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = await this.repo.findOne({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async findPendingBetween(a: number, b: number): Promise<ChallengeRecord | null> {
    const row = await this.repo.findOne({
      where: [
        { challengerId: a, targetId: b, status: CHALLENGE_PENDING },
        { challengerId: b, targetId: a, status: CHALLENGE_PENDING },
      ],
      order: { id: "DESC" },
    });
    return row ? toRecord(row) : null;
  }

  async listPendingByChallenger(challengerId: number): Promise<ChallengeRecord[]> {
    const rows = await this.repo.find({ where: { challengerId, status: CHALLENGE_PENDING } });
    return rows.map(toRecord);
  }

  async listExpiredPendingFor(userId: number, now: Date): Promise<ChallengeRecord[]> {
    const rows = await this.repo.find({
      where: [
        { challengerId: userId, status: CHALLENGE_PENDING, expiresAt: LessThan(now) },
        { targetId: userId, status: CHALLENGE_PENDING, expiresAt: LessThan(now) },
      ],
    });
    return rows.map(toRecord);
  }

  async listVisibleFor(userId: number, acceptedSince: Date): Promise<ChallengeRecord[]> {
    const rows = await this.repo.find({
      where: [
        { challengerId: userId, status: CHALLENGE_PENDING },
        { targetId: userId, status: CHALLENGE_PENDING },
        { challengerId: userId, status: CHALLENGE_ACCEPTED, respondedAt: MoreThanOrEqual(acceptedSince) },
        { targetId: userId, status: CHALLENGE_ACCEPTED, respondedAt: MoreThanOrEqual(acceptedSince) },
      ],
      order: { createdAt: "DESC" },
      take: 20,
    });
    return rows.map(toRecord);
  }

  async insert(challengerId: number, targetId: number, expiresAt: Date): Promise<ChallengeRecord> {
    const row = await this.repo.save(
      this.repo.create({
        challengerId,
        targetId,
        status: CHALLENGE_PENDING,
        matchId: null,
        expiresAt,
        respondedAt: null,
      }),
    );
    return toRecord(row);
  }

  async transitionFromPending(id: number, status: string, matchId?: string | null): Promise<boolean> {
    const values: Partial<FriendlyChallenge> = { status, respondedAt: new Date() };
    if (matchId !== undefined) values.matchId = matchId;

    const result = await this.repo
      .createQueryBuilder()
      .update(FriendlyChallenge)
      .set(values)
      .where("id = :id", { id })
      .andWhere("status = :pending", { pending: CHALLENGE_PENDING })
      .execute();
    return (result.affected ?? 0) > 0;
  }
}
