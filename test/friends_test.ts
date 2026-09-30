import assert from "assert";
import { FriendService } from "../server/modules/Services/FriendService.js";
import { FriendStatusService } from "../server/modules/Services/FriendStatusService.js";
import {
  CHALLENGE_EXPIRY_GRACE_MS,
  FriendlyBattleService,
} from "../server/modules/Services/FriendlyBattleService.js";
import { FriendSettingsConfig } from "../server/modules/Store/FriendSettingsStore.js";
import {
  playerTagFromUserId,
  userIdFromPlayerTag,
} from "../server/modules/Friends/PlayerTag.js";
import { isFriendlyModeId } from "../server/modules/Friends/FriendlyModes.js";
import { isReservedModeId } from "../server/modules/Services/MatchmakingService.js";
import {
  FakeActivity,
  FakeChallengeRepository,
  FakeClock,
  FakeFriendRepository,
  FakeMatches,
  FakeNotifier,
  directLocks,
} from "./helpers/socialFakes.js";

const A = 1;
const B = 2;
const C = 3;
const D = 4;

interface World {
  clock: FakeClock;
  repo: FakeFriendRepository;
  challenges: FakeChallengeRepository;
  activity: FakeActivity;
  notifier: FakeNotifier;
  matches: FakeMatches;
  settings: FriendSettingsConfig;
  friends: FriendService;
  friendly: FriendlyBattleService;
  scheduled: Array<{ delayMs: number; work: () => void }>;
}

function world(settings: Partial<FriendSettingsConfig> = {}): World {
  const clock = new FakeClock();
  const repo = new FakeFriendRepository(clock);
  repo.addPlayer(A, "Alice", { trophies: 1200 });
  repo.addPlayer(B, "Bob", { trophies: 900 });
  repo.addPlayer(C, "Carol", { trophies: 1500 });
  repo.addPlayer(D, "Dave", { trophies: 300 });

  const challenges = new FakeChallengeRepository(clock);
  const activity = new FakeActivity();
  const notifier = new FakeNotifier();
  const matches = new FakeMatches(activity);
  const config: FriendSettingsConfig = {
    maxFriends: 100,
    maxPendingOutgoing: 50,
    challengeTtlSeconds: 60,
    ...settings,
  };
  const status = new FriendStatusService(repo, activity, notifier);
  const friends = new FriendService(repo, status, notifier, () => config);
  const scheduled: World["scheduled"] = [];
  const friendly = new FriendlyBattleService({
    challenges,
    players: repo,
    friends,
    activity,
    matches,
    notifier,
    locks: directLocks,
    settings: () => config,
    now: clock.now,
    schedule: (delayMs, work) => scheduled.push({ delayMs, work }),
  });

  return { clock, repo, challenges, activity, notifier, matches, settings: config, friends, friendly, scheduled };
}

async function rejects(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: Error) => {
    assert.strictEqual(err.message, code);
    return true;
  });
}

async function makeFriends(w: World, a: number, b: number): Promise<void> {
  const sent = await w.friends.sendRequest(a, b);
  await w.friends.acceptRequest(b, sent.requestId);
}

describe("Friends: requests", () => {
  it("auto-accepts when the target had already requested us", async () => {
    const w = world();
    const first = await w.friends.sendRequest(A, B);
    assert.deepStrictEqual(first, { requestId: first.requestId, requestCreated: true, autoAccepted: false });
    assert.deepStrictEqual(w.notifier.kinds(B), ["friend_request"]);

    const second = await w.friends.sendRequest(B, A);
    assert.strictEqual(second.autoAccepted, true);
    assert.strictEqual(second.requestCreated, false);
    assert.strictEqual(second.requestId, first.requestId);
    assert.ok(await w.friends.areFriends(A, B));
    assert.deepStrictEqual(w.notifier.kinds(A), ["friend_request_accepted"]);
    assert.strictEqual(w.repo.edges.length, 1, "one row per pair");
  });

  it("rejects self, unknown players, duplicates and existing friends", async () => {
    const w = world();
    await rejects(w.friends.sendRequest(A, A), "CANNOT_ADD_SELF");
    await rejects(w.friends.sendRequest(A, 999), "PLAYER_NOT_FOUND");
    await w.friends.sendRequest(A, B);
    await rejects(w.friends.sendRequest(A, B), "REQUEST_ALREADY_SENT");
    const incoming = (await w.friends.getRequests(B)).requests[0];
    assert.strictEqual(incoming.direction, "incoming");
    assert.strictEqual(incoming.userId, A);
    await w.friends.acceptRequest(B, incoming.requestId);
    await rejects(w.friends.sendRequest(A, B), "ALREADY_FRIENDS");
    await rejects(w.friends.acceptRequest(B, incoming.requestId), "REQUEST_NOT_FOUND");
  });

  it("only the addressee answers and only the requester cancels", async () => {
    const w = world();
    const { requestId } = await w.friends.sendRequest(A, B);
    await rejects(w.friends.acceptRequest(A, requestId), "REQUEST_NOT_FOUND");
    await rejects(w.friends.cancelRequest(B, requestId), "REQUEST_NOT_FOUND");
    await w.friends.cancelRequest(A, requestId);
    assert.deepStrictEqual(w.notifier.kinds(B), ["friend_request", "friend_request_cancelled"]);

    const again = await w.friends.sendRequest(A, B);
    await w.friends.rejectRequest(B, again.requestId);
    assert.ok(w.notifier.kinds(A).includes("friend_request_rejected"));
    assert.strictEqual(w.repo.edges.length, 0);
  });

  it("enforces the friend and pending limits from the settings", async () => {
    const w = world({ maxFriends: 1, maxPendingOutgoing: 1 });
    await makeFriends(w, A, B);
    await rejects(w.friends.sendRequest(A, C), "FRIEND_LIMIT_REACHED");
    await rejects(w.friends.sendRequest(C, A), "TARGET_FRIEND_LIMIT_REACHED");
    await w.friends.sendRequest(C, D);
    w.settings.maxFriends = 10;
    await rejects(w.friends.sendRequest(C, A), "PENDING_LIMIT_REACHED");
  });

  it("removing a friend pushes friend_removed to the other side", async () => {
    const w = world();
    await makeFriends(w, A, B);
    await w.friends.removeFriend(A, B);
    assert.ok(!(await w.friends.areFriends(A, B)));
    assert.ok(w.notifier.kinds(B).includes("friend_removed"));
    await rejects(w.friends.removeFriend(A, B), "NOT_FRIENDS");
  });
});

describe("Friends: block rules", () => {
  it("blocking removes the friendship and tells the other side only friend_removed", async () => {
    const w = world();
    await makeFriends(w, A, B);
    w.notifier.clear();
    await w.friends.blockUser(A, B);
    assert.strictEqual(w.repo.edges.length, 0);
    assert.deepStrictEqual(w.notifier.kinds(B), ["friend_removed"]);
    assert.deepStrictEqual((await w.friends.getBlocked(A)).blocked.map((b) => b.userId), [B]);
  });

  it("blocking also drops pending requests in both directions", async () => {
    const w = world();
    await w.friends.sendRequest(B, A);
    await w.friends.blockUser(A, B);
    assert.strictEqual((await w.friends.getRequests(A)).requests.length, 0);
    assert.strictEqual((await w.friends.getRequests(B)).requests.length, 0);
  });

  it("uses the same generic code in both directions", async () => {
    const w = world();
    await w.friends.blockUser(A, B);
    await rejects(w.friends.sendRequest(B, A), "CANNOT_ADD_PLAYER");
    await rejects(w.friends.sendRequest(A, B), "CANNOT_ADD_PLAYER");
  });

  it("search shows 'blocked' only to the blocker", async () => {
    const w = world();
    await w.friends.blockUser(A, B);
    const seenByA = (await w.friends.searchPlayers(A, "Bo")).players[0];
    const seenByB = (await w.friends.searchPlayers(B, "Al")).players[0];
    assert.strictEqual(seenByA.relationship, "blocked");
    assert.strictEqual(seenByB.relationship, "none");
  });

  it("unblock is idempotent and restores adding", async () => {
    const w = world();
    await w.friends.blockUser(A, B);
    await w.friends.unblockUser(A, B);
    await w.friends.unblockUser(A, B);
    const sent = await w.friends.sendRequest(A, B);
    assert.strictEqual(sent.requestCreated, true);
  });
});

describe("Friends: search", () => {
  it("needs two characters and never lists the searcher", async () => {
    const w = world();
    await rejects(w.friends.searchPlayers(A, "a"), "QUERY_TOO_SHORT");
    await rejects(w.friends.searchPlayers(A, "#"), "QUERY_TOO_SHORT");
    const result = await w.friends.searchPlayers(A, "al");
    assert.strictEqual(result.players.length, 0);
  });

  it("finds an exact player tag with or without '#'", async () => {
    const w = world();
    const tag = playerTagFromUserId(C);
    for (const query of [tag, tag.slice(1), tag.toLowerCase()]) {
      const result = await w.friends.searchPlayers(A, query);
      assert.strictEqual(result.players[0]?.userId, C, query);
      assert.strictEqual(result.players[0]?.playerTag, tag);
    }
  });

  it("reports the relationship of each result", async () => {
    const w = world();
    await makeFriends(w, A, B);
    await w.friends.sendRequest(A, C);
    await w.friends.sendRequest(D, A);
    w.repo.addPlayer(5, "Bobby");
    const byId = new Map(
      (await w.friends.searchPlayers(A, "Bo")).players.map((p) => [p.userId, p.relationship]),
    );
    assert.strictEqual(byId.get(B), "friend");
    assert.strictEqual(byId.get(5), "none");
    assert.strictEqual((await w.friends.searchPlayers(A, "Ca")).players[0].relationship, "pending_outgoing");
    assert.strictEqual((await w.friends.searchPlayers(A, "Da")).players[0].relationship, "pending_incoming");
  });
});

describe("Player tags", () => {
  it("round-trips ids like the Unity PlayerTagFormatter", () => {
    for (const id of [1, 2, 7, 42, 1000, 123456, 2147483647]) {
      const tag = playerTagFromUserId(id);
      assert.match(tag, /^#[2-9A-HJ-NP-Z]{6,7}$/);
      assert.strictEqual(userIdFromPlayerTag(tag), id);
    }
    assert.strictEqual(userIdFromPlayerTag("#OOOOOO"), null);
    assert.strictEqual(userIdFromPlayerTag("#22"), null);
    assert.strictEqual(playerTagFromUserId(0), "#-");
  });
});

describe("Friendly battles: eligibility", () => {
  it("allows friends and clanmates only", async () => {
    const w = world();
    w.activity.online.add(B).add(C).add(D);
    await makeFriends(w, A, B);
    w.repo.setClan(A, 10);
    w.repo.setClan(C, 10);
    w.repo.setClan(D, 11);

    const toFriend = await w.friendly.createChallenge(A, B);
    assert.strictEqual(toFriend.status, "pending");
    assert.strictEqual(toFriend.direction, "outgoing");
    const toClanmate = await w.friendly.createChallenge(A, C);
    assert.strictEqual(toClanmate.otherUserId, C);
    await rejects(w.friendly.createChallenge(A, D), "NOT_FRIEND_OR_CLANMATE");
  });

  it("refuses self, blocked players (generic code), offline and busy targets", async () => {
    const w = world();
    await makeFriends(w, A, B);
    await makeFriends(w, A, C);
    await rejects(w.friendly.createChallenge(A, A), "CANNOT_CHALLENGE_SELF");
    await rejects(w.friendly.createChallenge(A, B), "TARGET_OFFLINE");

    w.activity.online.add(B).add(C);
    w.activity.inBattle.add(B);
    await rejects(w.friendly.createChallenge(A, B), "TARGET_BUSY");
    w.activity.inBattle.delete(B);
    w.activity.queued.add(B);
    await rejects(w.friendly.createChallenge(A, B), "TARGET_BUSY");
    w.activity.queued.delete(B);

    w.activity.queued.add(A);
    await rejects(w.friendly.createChallenge(A, C), "ALREADY_IN_MATCH");
    w.activity.queued.delete(A);

    w.matches.incompleteDecks.add(A);
    await rejects(w.friendly.createChallenge(A, C), "DECK_INCOMPLETE");
    w.matches.incompleteDecks.delete(A);

    await w.friends.blockUser(C, A);
    w.repo.setClan(A, 7);
    w.repo.setClan(C, 7);
    await rejects(w.friendly.createChallenge(A, C), "CANNOT_CHALLENGE_PLAYER");
    await rejects(w.friendly.createChallenge(C, A), "CANNOT_CHALLENGE_PLAYER");
  });
});

describe("Friendly battles: challenge lifecycle", () => {
  it("keeps one outgoing challenge: a new one cancels the previous", async () => {
    const w = world();
    w.activity.online.add(B).add(C);
    await makeFriends(w, A, B);
    await makeFriends(w, A, C);
    w.notifier.clear();

    const first = await w.friendly.createChallenge(A, B);
    const second = await w.friendly.createChallenge(A, C);
    assert.notStrictEqual(first.challengeId, second.challengeId);
    assert.deepStrictEqual(w.notifier.kinds(B), ["friendly_challenge", "friendly_cancelled"]);
    assert.strictEqual((await w.challenges.findById(first.challengeId))?.status, "cancelled");

    const listed = (await w.friendly.getChallenges(A)).challenges;
    assert.deepStrictEqual(listed.map((c) => c.challengeId), [second.challengeId]);
  });

  it("returns the open challenge between the pair instead of stacking one", async () => {
    const w = world();
    w.activity.online.add(A).add(B);
    await makeFriends(w, A, B);
    const first = await w.friendly.createChallenge(A, B);
    const again = await w.friendly.createChallenge(A, B);
    const reverse = await w.friendly.createChallenge(B, A);
    assert.strictEqual(again.challengeId, first.challengeId);
    assert.strictEqual(reverse.challengeId, first.challengeId);
    assert.strictEqual(reverse.direction, "incoming");
    assert.strictEqual(w.challenges.rows.length, 1);
  });

  it("expires after the TTL and tells both players", async () => {
    const w = world({ challengeTtlSeconds: 60 });
    w.activity.online.add(B);
    await makeFriends(w, A, B);
    const challenge = await w.friendly.createChallenge(A, B);
    assert.strictEqual(challenge.expiresAtMs - challenge.nowMs, 60_000);
    assert.strictEqual(w.scheduled.length, 1);
    w.notifier.clear();

    w.clock.advance(59_000);
    assert.strictEqual((await w.friendly.getChallenges(B)).challenges.length, 1);

    w.clock.advance(1_000);
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "CHALLENGE_EXPIRED");
    assert.deepStrictEqual(w.notifier.kinds(A), ["friendly_expired"]);
    assert.deepStrictEqual(w.notifier.kinds(B), ["friendly_expired"]);
    assert.strictEqual((await w.friendly.getChallenges(B)).challenges.length, 0);
  });

  it("the expiry timer and the lazy sweep wait for the grace period", async () => {
    const w = world({ challengeTtlSeconds: 30 });
    w.activity.online.add(B);
    await makeFriends(w, A, B);
    const challenge = await w.friendly.createChallenge(A, B);
    w.notifier.clear();

    w.clock.advance(30_000 + CHALLENGE_EXPIRY_GRACE_MS - 1);
    await w.friendly.expireOne(challenge.challengeId);
    await w.friendly.getChallenges(A);
    assert.strictEqual((await w.challenges.findById(challenge.challengeId))?.status, "pending");

    w.clock.advance(2);
    w.scheduled[0].work();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual((await w.challenges.findById(challenge.challengeId))?.status, "expired");
    assert.deepStrictEqual(w.notifier.kinds(B), ["friendly_expired"]);
  });

  it("decline and cancel notify the other side", async () => {
    const w = world();
    w.activity.online.add(A).add(B);
    await makeFriends(w, A, B);
    const c1 = await w.friendly.createChallenge(A, B);
    await rejects(w.friendly.declineChallenge(A, c1.challengeId), "CHALLENGE_NOT_FOUND");
    await w.friendly.declineChallenge(B, c1.challengeId);
    assert.ok(w.notifier.kinds(A).includes("friendly_declined"));

    const c2 = await w.friendly.createChallenge(A, B);
    await rejects(w.friendly.cancelChallenge(B, c2.challengeId), "CHALLENGE_NOT_FOUND");
    await w.friendly.cancelChallenge(A, c2.challengeId);
    assert.ok(w.notifier.kinds(B).includes("friendly_cancelled"));
    await rejects(w.friendly.getAcceptedMatchId(A, c2.challengeId), "CHALLENGE_NOT_FOUND");
  });
});

describe("Friendly battles: accept", () => {
  async function pending(w: World) {
    w.activity.online.add(A).add(B);
    await makeFriends(w, A, B);
    const challenge = await w.friendly.createChallenge(A, B);
    w.notifier.clear();
    return challenge;
  }

  it("creates the match, pushes it to the challenger and is idempotent", async () => {
    const w = world();
    const challenge = await pending(w);
    await rejects(w.friendly.getAcceptedMatchId(A, challenge.challengeId), "CHALLENGE_NOT_ACCEPTED");
    await rejects(w.friendly.acceptChallenge(A, challenge.challengeId), "CHALLENGE_NOT_FOUND");

    const accepted = await w.friendly.acceptChallenge(B, challenge.challengeId);
    assert.strictEqual(accepted.challenge.status, "accepted");
    assert.strictEqual(accepted.challenge.matchId, accepted.matchId);
    assert.deepStrictEqual(w.matches.created, [{ challengerId: A, accepterId: B, matchId: accepted.matchId }]);

    const push = w.notifier.events.find((e) => e.to === A);
    assert.strictEqual(push?.kind, "friendly_accepted");
    assert.strictEqual(push?.payload.matchId, accepted.matchId);
    assert.strictEqual(push?.payload.challengeId, challenge.challengeId);

    assert.strictEqual(await w.friendly.getAcceptedMatchId(A, challenge.challengeId), accepted.matchId);
    const again = await w.friendly.acceptChallenge(B, challenge.challengeId);
    assert.strictEqual(again.matchId, accepted.matchId);
    assert.strictEqual(w.matches.created.length, 1);

    const listed = (await w.friendly.getChallenges(A)).challenges[0];
    assert.strictEqual(listed.status, "accepted");
    assert.strictEqual(listed.matchId, accepted.matchId);
  });

  it("revalidates friendship: an unfriend in between refuses the match", async () => {
    const w = world();
    const challenge = await pending(w);
    await w.friends.removeFriend(A, B);
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "NOT_FRIEND_OR_CLANMATE");
    assert.strictEqual(w.matches.created.length, 0);
  });

  it("revalidates blocks with the generic code", async () => {
    const w = world();
    const challenge = await pending(w);
    w.repo.blocks.push({ blockerId: A, blockedId: B, createdAt: new Date() });
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "CANNOT_CHALLENGE_PLAYER");
  });

  it("revalidates the challenger's presence and both players' state", async () => {
    const w = world();
    const challenge = await pending(w);

    w.activity.online.delete(A);
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "TARGET_OFFLINE");
    w.activity.online.add(A);

    w.activity.inBattle.add(A);
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "TARGET_BUSY");
    w.activity.inBattle.delete(A);

    w.activity.queued.add(B);
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "ALREADY_IN_MATCH");
    w.activity.queued.delete(B);

    w.matches.incompleteDecks.add(B);
    await rejects(w.friendly.acceptChallenge(B, challenge.challengeId), "DECK_INCOMPLETE");
    w.matches.incompleteDecks.delete(B);

    const accepted = await w.friendly.acceptChallenge(B, challenge.challengeId);
    assert.ok(accepted.matchId);
  });

  it("clanmates stay eligible while they share the clan", async () => {
    const w = world();
    w.activity.online.add(A).add(C);
    w.repo.setClan(A, 3);
    w.repo.setClan(C, 3);
    const challenge = await w.friendly.createChallenge(A, C);
    w.repo.setClan(C, 0);
    await rejects(w.friendly.acceptChallenge(C, challenge.challengeId), "NOT_FRIEND_OR_CLANMATE");
    w.repo.setClan(C, 3);
    assert.ok((await w.friendly.acceptChallenge(C, challenge.challengeId)).matchId);
  });

  it("a block drops the open challenge", async () => {
    const w = world();
    const challenge = await pending(w);
    await w.friends.blockUser(B, A);
    await w.friendly.dropChallengesBetween(B, A);
    assert.strictEqual((await w.challenges.findById(challenge.challengeId))?.status, "cancelled");
    assert.ok(w.notifier.kinds(A).includes("friendly_declined"));
  });
});

describe("Friend status", () => {
  it("lists online and in-battle friends first", async () => {
    const w = world();
    await makeFriends(w, A, B);
    await makeFriends(w, A, C);
    await makeFriends(w, A, D);
    w.activity.online.add(C).add(D);
    w.activity.inBattle.add(D).add(B); // B is offline: an old battle row never makes it "in_battle"
    const list = (await w.friends.getFriends(A)).friends;
    assert.deepStrictEqual(
      list.map((f) => [f.userId, f.status]),
      [
        [C, "online"],
        [D, "in_battle"],
        [B, "offline"],
      ],
    );
  });

  it("pushes friend_status only to friends and skips repeats", async () => {
    const w = world();
    await makeFriends(w, A, B);
    const status = new FriendStatusService(w.repo, w.activity, w.notifier);
    w.notifier.clear();
    w.activity.online.add(A);

    await status.onPresenceOnline(A);
    await status.onPresenceOnline(A);
    await status.onBattleJoined(A);
    await status.onBattleEnded([A]);
    await status.onPresenceOffline(A);

    assert.deepStrictEqual(
      w.notifier.events.map((e) => [e.to, e.kind, e.payload.status, e.payload.userId]),
      [
        [B, "friend_status", "online", A],
        [B, "friend_status", "in_battle", A],
        [B, "friend_status", "online", A],
        [B, "friend_status", "offline", A],
      ],
    );
    assert.ok(w.repo.lastSeen.has(A));
  });
});

describe("Friendly mode id", () => {
  it("is reserved for the server and detected by prefix", () => {
    assert.ok(isFriendlyModeId("friendly_1v1"));
    assert.ok(isFriendlyModeId(" Friendly_2v2 "));
    assert.ok(!isFriendlyModeId("classic_1v1"));
    assert.ok(!isFriendlyModeId(null));
    assert.ok(isReservedModeId("friendly_1v1"));
  });
});
