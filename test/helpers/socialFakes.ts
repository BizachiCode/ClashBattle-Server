// In-memory implementations of the social ports (see server/modules/Ports/SocialPorts.ts)
// so FriendService / FriendlyBattleService rules run without MySQL or Colyseus.

import type {
  BlockRecord,
  ChallengeRecord,
  FriendEdgeRecord,
  FriendRepository,
  FriendlyChallengeRepository,
  FriendlyMatchPort,
  LockRunner,
  PlayerActivityPort,
  PlayerCardRecord,
  SocialNotifier,
} from "../../server/modules/Ports/SocialPorts.js";
import type { SocialEventPayloadDTO } from "../../server/modules/DTOs/FriendDTO.js";

export class FakeClock {
  constructor(public nowMs = Date.UTC(2026, 0, 1, 12, 0, 0)) {}
  now = (): number => this.nowMs;
  advance(ms: number): void {
    this.nowMs += ms;
  }
}

export class FakeFriendRepository implements FriendRepository {
  players = new Map<number, PlayerCardRecord>();
  edges: FriendEdgeRecord[] = [];
  blocks: BlockRecord[] = [];
  lastSeen = new Map<number, Date>();
  private nextEdgeId = 1;

  constructor(private readonly clock: FakeClock) {}

  addPlayer(userId: number, displayName: string, extra: Partial<PlayerCardRecord> = {}): void {
    this.players.set(userId, {
      userId,
      displayName,
      level: 1,
      trophies: 0,
      clanId: 0,
      clanName: "",
      clanBadgeId: "",
      lastSeenAt: null,
      ...extra,
    });
  }

  setClan(userId: number, clanId: number, clanName = `Clan ${clanId}`): void {
    const p = this.players.get(userId);
    if (p) this.players.set(userId, { ...p, clanId, clanName });
  }

  private pair(e: FriendEdgeRecord, a: number, b: number): boolean {
    return (e.requesterId === a && e.addresseeId === b) || (e.requesterId === b && e.addresseeId === a);
  }

  async findEdgeBetween(a: number, b: number) {
    return this.edges.find((e) => this.pair(e, a, b)) ?? null;
  }
  async findEdgeById(id: number) {
    return this.edges.find((e) => e.id === id) ?? null;
  }
  async listEdgesOf(userId: number, status: string) {
    return this.edges.filter((e) => e.status === status && (e.requesterId === userId || e.addresseeId === userId));
  }
  async listEdgesBetween(userId: number, otherIds: number[]) {
    return this.edges.filter((e) => otherIds.some((o) => this.pair(e, userId, o)));
  }
  async countAccepted(userId: number) {
    return (await this.listEdgesOf(userId, "accepted")).length;
  }
  async countPendingOutgoing(userId: number) {
    return this.edges.filter((e) => e.status === "pending" && e.requesterId === userId).length;
  }
  async insertPendingEdge(requesterId: number, addresseeId: number) {
    if (await this.findEdgeBetween(requesterId, addresseeId)) return null;
    const edge: FriendEdgeRecord = {
      id: this.nextEdgeId++,
      requesterId,
      addresseeId,
      status: "pending",
      createdAt: new Date(this.clock.now()),
    };
    this.edges.push(edge);
    return { ...edge };
  }
  async acceptPendingEdge(id: number) {
    const edge = this.edges.find((e) => e.id === id && e.status === "pending");
    if (!edge) return false;
    edge.status = "accepted";
    return true;
  }
  async deleteEdge(id: number, expectedStatus?: string) {
    const index = this.edges.findIndex((e) => e.id === id && (!expectedStatus || e.status === expectedStatus));
    if (index < 0) return false;
    this.edges.splice(index, 1);
    return true;
  }

  async hasBlock(blockerId: number, blockedId: number) {
    return this.blocks.some((b) => b.blockerId === blockerId && b.blockedId === blockedId);
  }
  async listBlocksBy(blockerId: number) {
    return this.blocks.filter((b) => b.blockerId === blockerId);
  }
  async listBlocksBetween(userId: number, otherIds: number[]) {
    return this.blocks.filter(
      (b) =>
        (b.blockerId === userId && otherIds.includes(b.blockedId)) ||
        (b.blockedId === userId && otherIds.includes(b.blockerId)),
    );
  }
  async insertBlock(blockerId: number, blockedId: number) {
    if (!(await this.hasBlock(blockerId, blockedId)))
      this.blocks.push({ blockerId, blockedId, createdAt: new Date(this.clock.now()) });
  }
  async deleteBlock(blockerId: number, blockedId: number) {
    const before = this.blocks.length;
    this.blocks = this.blocks.filter((b) => !(b.blockerId === blockerId && b.blockedId === blockedId));
    return this.blocks.length !== before;
  }

  async userExists(userId: number) {
    return this.players.has(userId);
  }
  async getCards(userIds: number[]) {
    const map = new Map<number, PlayerCardRecord>();
    for (const id of userIds) {
      const p = this.players.get(id);
      if (p) map.set(id, { ...p });
    }
    return map;
  }
  async searchByNamePrefix(prefix: string, excludeUserId: number, limit: number) {
    const lower = prefix.toLowerCase();
    return [...this.players.values()]
      .filter((p) => p.userId !== excludeUserId && p.displayName.toLowerCase().startsWith(lower))
      .sort((a, b) => b.trophies - a.trophies)
      .slice(0, limit);
  }
  async getClanIds(userIds: number[]) {
    const map = new Map<number, number>();
    for (const id of userIds) {
      const clanId = this.players.get(id)?.clanId ?? 0;
      if (clanId > 0) map.set(id, clanId);
    }
    return map;
  }
  async touchLastSeen(userId: number, at: Date) {
    this.lastSeen.set(userId, at);
  }
}

export class FakeChallengeRepository implements FriendlyChallengeRepository {
  rows: ChallengeRecord[] = [];
  private nextId = 1;

  constructor(private readonly clock: FakeClock) {}

  async findById(id: number) {
    const row = this.rows.find((r) => r.id === id);
    return row ? { ...row } : null;
  }
  async findPendingBetween(a: number, b: number) {
    const row = this.rows.find(
      (r) =>
        r.status === "pending" &&
        ((r.challengerId === a && r.targetId === b) || (r.challengerId === b && r.targetId === a)),
    );
    return row ? { ...row } : null;
  }
  async listPendingByChallenger(challengerId: number) {
    return this.rows.filter((r) => r.challengerId === challengerId && r.status === "pending").map((r) => ({ ...r }));
  }
  async listExpiredPendingFor(userId: number, now: Date) {
    return this.rows
      .filter(
        (r) =>
          r.status === "pending" &&
          (r.challengerId === userId || r.targetId === userId) &&
          r.expiresAt.getTime() < now.getTime(),
      )
      .map((r) => ({ ...r }));
  }
  async listVisibleFor(userId: number, acceptedSince: Date) {
    return this.rows
      .filter(
        (r) =>
          (r.challengerId === userId || r.targetId === userId) &&
          (r.status === "pending" ||
            (r.status === "accepted" && (r.respondedAt?.getTime() ?? 0) >= acceptedSince.getTime())),
      )
      .map((r) => ({ ...r }));
  }
  async insert(challengerId: number, targetId: number, expiresAt: Date) {
    const row: ChallengeRecord = {
      id: this.nextId++,
      challengerId,
      targetId,
      status: "pending",
      matchId: null,
      expiresAt,
      createdAt: new Date(this.clock.now()),
      respondedAt: null,
    };
    this.rows.push(row);
    return { ...row };
  }
  async transitionFromPending(id: number, status: string, matchId?: string | null) {
    const row = this.rows.find((r) => r.id === id && r.status === "pending");
    if (!row) return false;
    row.status = status;
    row.respondedAt = new Date(this.clock.now());
    if (matchId !== undefined) row.matchId = matchId;
    return true;
  }
}

export class FakeActivity implements PlayerActivityPort {
  online = new Set<number>();
  inBattle = new Set<number>();
  queued = new Set<number>();

  async getOnlineUserIds(userIds: number[]) {
    return new Set(userIds.filter((id) => this.online.has(id)));
  }
  async getInBattleUserIds(userIds: number[]) {
    return new Set(userIds.filter((id) => this.inBattle.has(id)));
  }
  async isBusy(userId: number) {
    return this.inBattle.has(userId) || this.queued.has(userId);
  }
}

export interface PushedEvent {
  to: number;
  kind: string;
  payload: Partial<SocialEventPayloadDTO>;
}

export class FakeNotifier implements SocialNotifier {
  events: PushedEvent[] = [];
  push(userIds: number[], kind: string, payload: Partial<SocialEventPayloadDTO>): void {
    for (const to of userIds) this.events.push({ to, kind, payload });
  }
  kinds(to: number): string[] {
    return this.events.filter((e) => e.to === to).map((e) => e.kind);
  }
  clear(): void {
    this.events = [];
  }
}

export class FakeMatches implements FriendlyMatchPort {
  incompleteDecks = new Set<number>();
  created: Array<{ challengerId: number; accepterId: number; matchId: string }> = [];

  constructor(private readonly activity: FakeActivity) {}

  async hasCompleteDeck(userId: number) {
    return !this.incompleteDecks.has(userId);
  }
  async createFriendlyMatch(challengerId: number, accepterId: number) {
    if (await this.activity.isBusy(accepterId)) throw new Error("ALREADY_IN_MATCH");
    if (await this.activity.isBusy(challengerId)) throw new Error("TARGET_BUSY");
    const matchId = `M_test_${this.created.length + 1}`;
    this.created.push({ challengerId, accepterId, matchId });
    return { matchId };
  }
}

export const directLocks: LockRunner = {
  run: <T>(_key: string, work: () => Promise<T>) => work(),
};
