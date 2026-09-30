// src/modules/Services/ClanService.ts

import { EntityManager, Repository, Not, In } from "typeorm";
import { Clan } from "../../entities/Clan.js";
import { ClanMember } from "../../entities/ClanMember.js";
import { ClanJoinRequest } from "../../entities/ClanJoinRequest.js";
import { ClanChatMessage } from "../../entities/ClanChatMessage.js";
import { ClanDonationRequest } from "../../entities/ClanDonationRequest.js";
import { PlayerProfile } from "../../entities/PlayerProfile.js";
import { PlayerProgress } from "../../entities/PlayerProgress.js";
import { PlayerUnit } from "../../entities/PlayerUnit.js";
import { MonetizationService } from "./MonetizationService.js";
import { ClanSettingsStore } from "../Store/ClanSettingsStore.js";
import { grantAccountExp } from "./AccountExpService.js";
import { DataStore } from "../Store/DataStore.js";
import { publishClanEvent } from "../../rooms/ClanRoomEvents.js";
import { EmojiSettingsStore } from "../Store/EmojiSettingsStore.js";
import {
  ClanInfoDTO,
  ClanMemberDTO,
  ClanFullDTO,
  ClanSearchResultDTO,
  ClanJoinRequestDTO,
  ClanChatMessageDTO,
  ClanDonationRequestDTO,
  ClanJoinResponseDTO,
  ClanDonateResultDTO,
} from "../DTOs/ClanDTO.js";

// ── Role helpers ──

const ROLE_MEMBER = "member";
const ROLE_ELDER = "elder";
const ROLE_COLEADER = "co_leader";
const ROLE_LEADER = "leader";

const ROLE_RANK: Record<string, number> = {
  [ROLE_MEMBER]: 0,
  [ROLE_ELDER]: 1,
  [ROLE_COLEADER]: 2,
  [ROLE_LEADER]: 3,
};

function roleToInt(role: string): number {
  return ROLE_RANK[role] ?? 0;
}

function promoteRole(role: string): string | null {
  // Promotion stops at co-leader: becoming leader only happens through
  // transferLeadership, so a clan can never end up with two leaders.
  if (role === ROLE_MEMBER) return ROLE_ELDER;
  if (role === ROLE_ELDER) return ROLE_COLEADER;
  return null;
}

function demoteRole(role: string): string | null {
  if (role === ROLE_LEADER) return ROLE_COLEADER;
  if (role === ROLE_COLEADER) return ROLE_ELDER;
  if (role === ROLE_ELDER) return ROLE_MEMBER;
  return null;
}

// ── Chat message type constants (mirrors Unity ClanChatMessageType enum) ──

const MSG_TEXT = 0;
const MSG_PLAYER_JOINED = 1;
const MSG_PLAYER_LEFT = 2;
const MSG_PLAYER_KICKED = 3;
const MSG_PLAYER_PROMOTED = 4;
const MSG_PLAYER_DEMOTED = 5;
const MSG_DONATION_REQUEST = 6;
const MSG_DONATION_FULFILLED = 7;
const MSG_EMOJI = 9;

/** MySQL duplicate-key error (unique member row, unique tag). */
function isDuplicateEntry(err: any): boolean {
  const code = err?.driverError?.code ?? err?.code;
  return code === "ER_DUP_ENTRY" || code === 1062 || err?.driverError?.errno === 1062;
}

/**
 * ClanService
 * Core business logic for the entire clan system.
 */
export class ClanService {
  constructor(
    private readonly clanRepo: Repository<Clan>,
    private readonly memberRepo: Repository<ClanMember>,
    private readonly joinRequestRepo: Repository<ClanJoinRequest>,
    private readonly chatRepo: Repository<ClanChatMessage>,
    private readonly donationRepo: Repository<ClanDonationRequest>,
    private readonly profileRepo: Repository<PlayerProfile>,
    private readonly progressRepo: Repository<PlayerProgress>,
    private readonly unitRepo: Repository<PlayerUnit>,
    private readonly monetization: MonetizationService
  ) {}

  // ════════════════════════════════════════════
  //  CREATE
  // ════════════════════════════════════════════

  async createClan(
    userId: number,
    name: string,
    tag: string,
    description: string,
    badgeId: string,
    clanType: string,
    requiredTrophies: number,
    region: string
  ): Promise<ClanFullDTO> {
    // One transaction: a failed leader insert (player already in a clan) no longer
    // leaves an orphan clan behind.
    try {
      return await this.clanRepo.manager.transaction((em) =>
        this.fork(em).createClanInternal(userId, name, tag, description, badgeId, clanType, requiredTrophies, region));
    } catch (err: any) {
      if (!isDuplicateEntry(err)) throw err;
      throw new Error((await this.getValidMemberForUser(userId)) ? "ALREADY_IN_CLAN" : "CLAN_TAG_TAKEN");
    }
  }

  private async createClanInternal(
    userId: number,
    name: string,
    tag: string,
    description: string,
    badgeId: string,
    clanType: string,
    requiredTrophies: number,
    region: string
  ): Promise<ClanFullDTO> {
    const cfg = ClanSettingsStore.get();

    // Validate name
    const trimName = (name ?? "").replace(/<[^>]*>/g, "").trim();
    if (trimName.length < cfg.minNameLength || trimName.length > cfg.maxNameLength)
      throw new Error("CLAN_NAME_INVALID_LENGTH");

    // Validate tag
    const trimTag = (tag ?? "").replace(/<[^>]*>/g, "").trim().toUpperCase();
    if (trimTag.length < cfg.minTagLength || trimTag.length > cfg.maxTagLength)
      throw new Error("CLAN_TAG_INVALID_LENGTH");
    if (!/^[A-Z0-9]+$/.test(trimTag))
      throw new Error("CLAN_TAG_INVALID_CHARS");

    // Validate description
    const trimDesc = (description ?? "").replace(/<[^>]*>/g, "").trim();
    if (trimDesc.length > cfg.maxDescriptionLength)
      throw new Error("CLAN_DESCRIPTION_TOO_LONG");

    // Validate clan type
    const validTypes = ["open", "invite_only", "closed"];
    if (!validTypes.includes(clanType)) clanType = "open";

    // Badge / region must come from the exported settings; bad numbers become 0.
    badgeId = ClanSettingsStore.resolveBadgeId(badgeId);
    region = ClanSettingsStore.resolveRegion(region);
    requiredTrophies = Number.isFinite(Number(requiredTrophies)) ? Number(requiredTrophies) : 0;

    // Check player is not already in a clan
    const existingMember = await this.getValidMemberForUser(userId);
    if (existingMember) throw new Error("ALREADY_IN_CLAN");

    // Check trophies
    const progress = await this.progressRepo.findOne({
      where: { user: { id: userId } },
    });
    const trophies = progress?.trophies ?? 0;
    if (trophies < cfg.minTrophiesToCreate)
      throw new Error("NOT_ENOUGH_TROPHIES_TO_CREATE");

    // Check unique tag
    const tagConflict = await this.clanRepo.findOne({ where: { tag: trimTag } });
    if (tagConflict) throw new Error("CLAN_TAG_TAKEN");

    // Get profile for display name
    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });
    if (!profile) throw new Error("PROFILE_NOT_FOUND");

    // Create clan
    const clan = this.clanRepo.create({
      name: trimName,
      tag: trimTag,
      description: trimDesc,
      badgeId: badgeId ?? "",
      clanType,
      requiredTrophies: Math.max(0, Math.floor(requiredTrophies ?? 0)),
      region: region || null,
      totalScore: trophies,
      memberCount: 1,
    });
    await this.clanRepo.save(clan);

    // Create leader member
    const member = this.memberRepo.create({
      clan,
      user: { id: userId } as any,
      role: ROLE_LEADER,
      lastActiveAt: new Date(),
    });
    await this.memberRepo.save(member);

    // Update player profile with clan info
    profile.clanName = trimName;
    profile.clanTag = trimTag;
    await this.profileRepo.save(profile);

    return this.buildClanFullDTO(clan);
  }

  // ════════════════════════════════════════════
  //  SEARCH / GET
  // ════════════════════════════════════════════

  async searchClans(
    query: string,
    minTrophies?: number,
    region?: string,
    page = 0,
    limit = 20
  ): Promise<ClanSearchResultDTO> {
    limit = Math.min(50, Math.max(1, limit));
    page = Math.max(0, page);

    const qb = this.clanRepo.createQueryBuilder("c");

    if (query && query.trim().length > 0) {
      const q = `%${query.trim()}%`;
      qb.where("(c.name LIKE :q OR c.tag LIKE :q)", { q });
    }
    if (minTrophies !== undefined && minTrophies > 0) {
      qb.andWhere("c.totalScore >= :minTrophies", { minTrophies });
    }
    if (region && region.trim().length > 0) {
      qb.andWhere("c.region = :region", { region: region.trim() });
    }

    const [clans, totalCount] = await qb
      .orderBy("c.totalScore", "DESC")
      .skip(page * limit)
      .take(limit)
      .getManyAndCount();

    const cfg = ClanSettingsStore.get();
    return {
      clans: clans.map((c) => this.mapClanInfo(c, cfg.maxMembers)),
      totalCount,
    };
  }

  async getClanByTag(tag: string): Promise<ClanFullDTO | null> {
    const clan = await this.clanRepo.findOne({
      where: { tag: tag.toUpperCase().trim() },
    });
    if (!clan) return null;
    return this.buildClanFullDTO(clan);
  }

  async getMyClan(userId: number): Promise<ClanFullDTO | null> {
    const member = await this.getValidMemberForUser(userId);
    if (!member?.clan) return null;
    return this.buildClanFullDTO(member.clan);
  }

  /** The player's clan id (0 = none), without building the full clan DTO. */
  async getMyClanId(userId: number): Promise<number> {
    const member = await this.getValidMemberForUser(userId);
    return member?.clan?.id ?? 0;
  }

  async getLeaderboard(page = 0, limit = 20, viewerUserId = 0): Promise<ClanSearchResultDTO> {
    limit = Math.min(50, Math.max(1, limit));
    page = Math.max(0, page);

    // id is the tie-breaker so equal scores keep a stable order across pages.
    const [clans, totalCount] = await this.clanRepo.findAndCount({
      order: { totalScore: "DESC", id: "ASC" },
      skip: page * limit,
      take: limit,
    });

    const cfg = ClanSettingsStore.get();
    const result: ClanSearchResultDTO = {
      clans: clans.map((c) => this.mapClanInfo(c, cfg.maxMembers)),
      totalCount,
      myClanRank: 0,
      myClan: null,
    };

    // The viewer's clan and its global rank (same order as the board).
    const member = viewerUserId > 0 ? await this.getValidMemberForUser(viewerUserId) : null;
    if (member?.clan) {
      const mine = member.clan;
      const ahead = await this.clanRepo
        .createQueryBuilder("c")
        .where("c.totalScore > :s OR (c.totalScore = :s AND c.id < :id)", { s: mine.totalScore, id: mine.id })
        .getCount();
      result.myClanRank = ahead + 1;
      result.myClan = this.mapClanInfo(mine, cfg.maxMembers);
    }
    return result;
  }

  // ════════════════════════════════════════════
  //  JOIN / LEAVE
  // ════════════════════════════════════════════

  async joinClan(userId: number, clanId: number): Promise<ClanJoinResponseDTO> {
    try {
      return await this.clanRepo.manager.transaction((em) => this.fork(em).joinClanInternal(userId, clanId));
    } catch (err: any) {
      if (isDuplicateEntry(err)) throw new Error("ALREADY_IN_CLAN");
      throw err;
    }
  }

  private async joinClanInternal(userId: number, clanId: number): Promise<ClanJoinResponseDTO> {
    const cfg = ClanSettingsStore.get();

    // Check not already in a clan
    const existingMember = await this.getValidMemberForUser(userId);
    if (existingMember) throw new Error("ALREADY_IN_CLAN");

    await this.assertRejoinCooldown(userId, cfg.rejoinCooldownSeconds);

    // Row lock: concurrent joins/accepts are serialized, so the clan can't go over capacity.
    const clan = await this.clanRepo.findOne({ where: { id: clanId }, lock: { mode: "pessimistic_write" } });
    if (!clan) throw new Error("CLAN_NOT_FOUND");

    // Check capacity (live count, not the cached counter)
    const liveCount = await this.memberRepo.count({ where: { clan: { id: clanId } } });
    if (liveCount >= cfg.maxMembers)
      throw new Error("CLAN_FULL");

    // Check trophies
    const progress = await this.progressRepo.findOne({
      where: { user: { id: userId } },
    });
    const trophies = progress?.trophies ?? 0;
    if (trophies < clan.requiredTrophies)
      throw new Error("NOT_ENOUGH_TROPHIES");

    // Check clan type
    if (clan.clanType === "closed")
      throw new Error("CLAN_IS_CLOSED");

    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });
    if (!profile) throw new Error("PROFILE_NOT_FOUND");

    if (clan.clanType === "invite_only") {
      // Check max pending requests
      const pendingCount = await this.joinRequestRepo.count({
        where: { user: { id: userId }, status: "pending" },
      });
      // Same clan asked twice: keep the existing request.
      const already = await this.joinRequestRepo.count({
        where: { user: { id: userId }, clan: { id: clanId }, status: "pending" },
      });
      if (already > 0) return { joined: false, requestCreated: true };

      if (pendingCount >= cfg.maxPendingRequestsPerPlayer)
        throw new Error("MAX_PENDING_REQUESTS");

      // Create join request
      const req = this.joinRequestRepo.create({
        clan,
        user: { id: userId } as any,
        status: "pending",
      });
      await this.joinRequestRepo.save(req);

      return { joined: false, requestCreated: true };
    }

    // Open clan - join directly
    await this.addMemberToClan(clan, userId, profile, trophies);

    return { joined: true, requestCreated: false };
  }

  async acceptJoinRequest(actorUserId: number, requestId: number): Promise<void> {
    try {
      await this.clanRepo.manager.transaction((em) => this.fork(em).acceptJoinRequestInternal(actorUserId, requestId));
    } catch (err: any) {
      if (isDuplicateEntry(err)) throw new Error("PLAYER_ALREADY_IN_CLAN");
      throw err;
    }
  }

  private async acceptJoinRequestInternal(actorUserId: number, requestId: number): Promise<void> {
    const actorMember = await this.getMemberOrThrow(actorUserId);
    if (!this.canAcceptRequests(actorMember.role))
      throw new Error("INSUFFICIENT_PERMISSIONS");

    const request = await this.joinRequestRepo.findOne({
      where: { id: requestId, status: "pending" },
      relations: ["clan", "user"],
    });
    if (!request) throw new Error("REQUEST_NOT_FOUND");

    if (request.clan.id !== actorMember.clan.id)
      throw new Error("REQUEST_NOT_FOR_YOUR_CLAN");

    const cfg = ClanSettingsStore.get();
    // Locks: the clan row (capacity) and the request row (a double accept).
    const clan = await this.clanRepo.findOne({ where: { id: request.clan.id }, lock: { mode: "pessimistic_write" } });
    if (!clan) throw new Error("CLAN_NOT_FOUND");
    const lockedRequest = await this.joinRequestRepo.findOne({
      where: { id: requestId, status: "pending" },
      lock: { mode: "pessimistic_write" },
    });
    if (!lockedRequest) throw new Error("REQUEST_NOT_FOUND");
    const liveCount = await this.memberRepo.count({ where: { clan: { id: clan.id } } });
    if (liveCount >= cfg.maxMembers)
      throw new Error("CLAN_FULL");

    // Check if player is not already in a clan
    const existingMember = await this.getValidMemberForUser(request.user.id);
    if (existingMember) {
      request.status = "rejected";
      await this.joinRequestRepo.save(request);
      throw new Error("PLAYER_ALREADY_IN_CLAN");
    }

    const profile = await this.profileRepo.findOne({
      where: { user: { id: request.user.id } },
    });
    const progress = await this.progressRepo.findOne({
      where: { user: { id: request.user.id } },
    });

    request.status = "accepted";
    await this.joinRequestRepo.save(request);

    await this.addMemberToClan(
      clan,
      request.user.id,
      profile!,
      progress?.trophies ?? 0
    );
  }

  async rejectJoinRequest(actorUserId: number, requestId: number): Promise<void> {
    const actorMember = await this.getMemberOrThrow(actorUserId);
    if (!this.canAcceptRequests(actorMember.role))
      throw new Error("INSUFFICIENT_PERMISSIONS");

    const request = await this.joinRequestRepo.findOne({
      where: { id: requestId, status: "pending" },
      relations: ["clan"],
    });
    if (!request) throw new Error("REQUEST_NOT_FOUND");
    if (request.clan.id !== actorMember.clan.id)
      throw new Error("REQUEST_NOT_FOR_YOUR_CLAN");

    request.status = "rejected";
    await this.joinRequestRepo.save(request);
  }

  async leaveClan(userId: number): Promise<void> {
    const member = await this.getMemberOrThrow(userId);
    const clan = await this.clanRepo.findOne({
      where: { id: member.clan.id },
    });
    if (!clan) throw new Error("CLAN_NOT_FOUND");

    // If leader, must transfer or dissolve
    if (member.role === ROLE_LEADER) {
      // Successor: highest role, then the longest-standing member. Ranked in code:
      // `role` is a varchar, so ORDER BY role would sort alphabetically and pick a
      // plain member over the co-leader.
      const others = await this.memberRepo.find({
        where: { clan: { id: clan.id }, user: { id: Not(userId) } },
        relations: ["user"],
      });
      others.sort((a, b) =>
        roleToInt(b.role) - roleToInt(a.role) ||
        (a.joinedAt?.getTime() ?? 0) - (b.joinedAt?.getTime() ?? 0));
      const successor = others[0] ?? null;

      if (successor) {
        await this.memberRepo.update(successor.id, { role: ROLE_LEADER });

        const successorProfile = await this.profileRepo.findOne({
          where: { user: { id: successor.user.id } },
        });
        await this.addSystemMessage(
          clan.id,
          MSG_PLAYER_PROMOTED,
          successorProfile?.displayName ?? "Unknown",
          roleToInt(ROLE_LEADER),
          JSON.stringify({ newRole: ROLE_LEADER }),
          successor.user.id
        );
      }
    }

    // Remove member
    await this.memberRepo.delete(member.id);

    // Recompute member count from DB to avoid stale counter drift.
    const remainingMembers = await this.memberRepo.count({
      where: { clan: { id: clan.id } },
    });
    const dissolved = remainingMembers <= 0;

    if (dissolved) {
      // Dissolve clan
      await this.clanRepo.remove(clan);
    } else {
      await this.clanRepo.update(clan.id, { memberCount: remainingMembers });
      await this.recalculateClanScore(clan.id);
    }

    // Update profile
    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });
    if (profile) {
      if (!dissolved) {
        await this.addSystemMessage(
          clan.id,
          MSG_PLAYER_LEFT,
          profile.displayName,
          roleToInt(member.role),
          undefined,
          userId
        );
      }

      // Leaving on your own starts the rejoin cooldown (being kicked does not).
      await this.profileRepo.update(profile.id, {
        clanName: null,
        clanTag: null,
        lastLeftClanAt: new Date(),
      });
    }
  }

  /** REJOIN_COOLDOWN while the player's own leave is more recent than the cooldown. */
  private async assertRejoinCooldown(userId: number, cooldownSeconds: number): Promise<void> {
    const cooldownMs = Math.max(0, cooldownSeconds) * 1000;
    if (cooldownMs <= 0) return;
    const profile = await this.profileRepo.findOne({ where: { user: { id: userId } } });
    const leftAt = profile?.lastLeftClanAt?.getTime() ?? 0;
    if (leftAt > 0 && Date.now() - leftAt < cooldownMs) throw new Error("REJOIN_COOLDOWN");
  }

  // ════════════════════════════════════════════
  //  MEMBER MANAGEMENT
  // ════════════════════════════════════════════

  async kickMember(actorUserId: number, targetUserId: number): Promise<void> {
    if (actorUserId === targetUserId) throw new Error("CANNOT_KICK_SELF");

    const actor = await this.getMemberOrThrow(actorUserId);
    const target = await this.memberRepo.findOne({
      where: { user: { id: targetUserId }, clan: { id: actor.clan.id } },
      relations: ["clan", "user"],
    });
    if (!target) throw new Error("TARGET_NOT_IN_CLAN");

    if (!this.canKick(actor.role, target.role))
      throw new Error("INSUFFICIENT_PERMISSIONS");

    const targetProfile = await this.profileRepo.findOne({
      where: { user: { id: targetUserId } },
    });

    await this.memberRepo.remove(target);

    const clan = await this.clanRepo.findOne({ where: { id: actor.clan.id } });
    if (clan) {
      clan.memberCount = Math.max(0, clan.memberCount - 1);
      await this.clanRepo.save(clan);
      await this.recalculateClanScore(clan.id);
    }

    await this.addSystemMessage(
      actor.clan.id,
      MSG_PLAYER_KICKED,
      targetProfile?.displayName ?? "Unknown",
      roleToInt(actor.role),
      undefined,
      targetUserId
    );

    if (targetProfile) {
      targetProfile.clanName = null;
      targetProfile.clanTag = null;
      await this.profileRepo.save(targetProfile);
    }
  }

  async promoteMember(
    actorUserId: number,
    targetUserId: number
  ): Promise<{ newRole: string }> {
    if (actorUserId === targetUserId) throw new Error("CANNOT_PROMOTE_SELF");

    const actor = await this.getMemberOrThrow(actorUserId);
    const target = await this.memberRepo.findOne({
      where: { user: { id: targetUserId }, clan: { id: actor.clan.id } },
      relations: ["clan", "user"],
    });
    if (!target) throw new Error("TARGET_NOT_IN_CLAN");

    if (!this.canPromote(actor.role, target.role))
      throw new Error("INSUFFICIENT_PERMISSIONS");

    const newRole = promoteRole(target.role);
    if (!newRole) throw new Error("CANNOT_PROMOTE_FURTHER");

    target.role = newRole;
    await this.memberRepo.save(target);

    const targetProfile = await this.profileRepo.findOne({
      where: { user: { id: targetUserId } },
    });

    await this.addSystemMessage(
      actor.clan.id,
      MSG_PLAYER_PROMOTED,
      targetProfile?.displayName ?? "Unknown",
      roleToInt(newRole),
      JSON.stringify({ newRole }),
      targetUserId
    );

    return { newRole };
  }

  async demoteMember(
    actorUserId: number,
    targetUserId: number
  ): Promise<{ newRole: string }> {
    if (actorUserId === targetUserId) throw new Error("CANNOT_DEMOTE_SELF");

    const actor = await this.getMemberOrThrow(actorUserId);
    const target = await this.memberRepo.findOne({
      where: { user: { id: targetUserId }, clan: { id: actor.clan.id } },
      relations: ["clan", "user"],
    });
    if (!target) throw new Error("TARGET_NOT_IN_CLAN");

    if (!this.canDemote(actor.role, target.role))
      throw new Error("INSUFFICIENT_PERMISSIONS");

    const newRole = demoteRole(target.role);
    if (!newRole) throw new Error("CANNOT_DEMOTE_FURTHER");

    target.role = newRole;
    await this.memberRepo.save(target);

    const targetProfile = await this.profileRepo.findOne({
      where: { user: { id: targetUserId } },
    });

    await this.addSystemMessage(
      actor.clan.id,
      MSG_PLAYER_DEMOTED,
      targetProfile?.displayName ?? "Unknown",
      roleToInt(newRole),
      JSON.stringify({ newRole }),
      targetUserId
    );

    return { newRole };
  }

  async transferLeadership(
    actorUserId: number,
    targetUserId: number
  ): Promise<void> {
    if (actorUserId === targetUserId) throw new Error("CANNOT_TRANSFER_TO_SELF");

    const actor = await this.getMemberOrThrow(actorUserId);
    if (actor.role !== ROLE_LEADER) throw new Error("ONLY_LEADER_CAN_TRANSFER");

    const target = await this.memberRepo.findOne({
      where: { user: { id: targetUserId }, clan: { id: actor.clan.id } },
      relations: ["clan", "user"],
    });
    if (!target) throw new Error("TARGET_NOT_IN_CLAN");
    // Clash rule: only a co-leader can be made leader.
    if (target.role !== ROLE_COLEADER) throw new Error("TARGET_NOT_COLEADER");

    actor.role = ROLE_COLEADER;
    target.role = ROLE_LEADER;
    await this.memberRepo.save([actor, target]);

    const targetProfile = await this.profileRepo.findOne({
      where: { user: { id: targetUserId } },
    });

    await this.addSystemMessage(
      actor.clan.id,
      MSG_PLAYER_PROMOTED,
      targetProfile?.displayName ?? "Unknown",
      roleToInt(ROLE_LEADER),
      JSON.stringify({ newRole: ROLE_LEADER, transferredFrom: actorUserId }),
      targetUserId
    );
  }

  async updateClanSettings(
    actorUserId: number,
    updates: {
      description?: string;
      badgeId?: string;
      clanType?: string;
      requiredTrophies?: number;
    }
  ): Promise<ClanInfoDTO> {
    const actor = await this.getMemberOrThrow(actorUserId);
    if (actor.role !== ROLE_LEADER) throw new Error("ONLY_LEADER_CAN_UPDATE");

    const clan = await this.clanRepo.findOne({ where: { id: actor.clan.id } });
    if (!clan) throw new Error("CLAN_NOT_FOUND");

    const cfg = ClanSettingsStore.get();

    if (updates.description !== undefined) {
      const desc = updates.description.replace(/<[^>]*>/g, "").trim();
      if (desc.length > cfg.maxDescriptionLength)
        throw new Error("CLAN_DESCRIPTION_TOO_LONG");
      clan.description = desc;
    }
    if (updates.badgeId !== undefined) {
      // Same rule as create: only exported badge ids (case-insensitive), else the first badge.
      clan.badgeId = ClanSettingsStore.resolveBadgeId(updates.badgeId);
    }
    if (updates.clanType !== undefined) {
      const validTypes = ["open", "invite_only", "closed"];
      if (validTypes.includes(updates.clanType)) {
        clan.clanType = updates.clanType;
      }
    }
    if (updates.requiredTrophies !== undefined) {
      clan.requiredTrophies = Math.max(
        0,
        Math.floor(updates.requiredTrophies)
      );
    }

    await this.clanRepo.save(clan);
    return this.mapClanInfo(clan, cfg.maxMembers);
  }

  // ════════════════════════════════════════════
  //  CHAT
  // ════════════════════════════════════════════

  async sendChatMessage(
    userId: number,
    content: string,
    emojiId?: string
  ): Promise<ClanChatMessageDTO> {
    const member = await this.getMemberOrThrow(userId);
    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });

    const sanitized = (content ?? "").replace(/<[^>]*>/g, "").trim();
    const trimEmojiId = (emojiId ?? "").trim();
    const hasText = sanitized.length > 0;
    const hasEmoji = trimEmojiId.length > 0;

    if (!hasText && !hasEmoji)
      throw new Error("CHAT_CONTENT_REQUIRED");
    if (hasText && hasEmoji)
      throw new Error("CHAT_INVALID_PAYLOAD");
    if (sanitized.length > ClanSettingsStore.get().maxChatMessageLength)
      throw new Error("CHAT_CONTENT_TOO_LONG");

    if (hasEmoji && !EmojiSettingsStore.isValidClanEmoji(trimEmojiId))
      throw new Error("EMOJI_NOT_ALLOWED_IN_CLAN_CHAT");

    const metadata = hasEmoji ? JSON.stringify({ emojiId: trimEmojiId }) : null;
    const msg = this.chatRepo.create({
      clan: { id: member.clan.id } as any,
      messageType: hasEmoji ? MSG_EMOJI : MSG_TEXT,
      senderName: profile?.displayName ?? "Unknown",
      senderRole: roleToInt(member.role),
      senderUserId: userId,
      content: hasText ? sanitized : null,
      metadata,
    });
    await this.chatRepo.save(msg);

    // Update last active
    member.lastActiveAt = new Date();
    await this.memberRepo.save(member);

    return this.mapChatMessage(msg);
  }

  async getChatHistory(
    clanId: number,
    before?: number,
    limit = 50
  ): Promise<ClanChatMessageDTO[]> {
    limit = Math.min(100, Math.max(1, limit));

    const qb = this.chatRepo
      .createQueryBuilder("m")
      .where("m.clanId = :clanId", { clanId })
      .orderBy("m.id", "DESC")
      .take(limit);

    if (before && before > 0) {
      qb.andWhere("m.id < :before", { before });
    }

    const messages = await qb.getMany();
    return messages.reverse().map((m) => this.mapChatMessage(m));
  }

  // ════════════════════════════════════════════
  //  DONATIONS
  // ════════════════════════════════════════════

  async requestDonation(
    userId: number,
    unitId: string
  ): Promise<ClanDonationRequestDTO> {
    const member = await this.getMemberOrThrow(userId);
    const cfg = ClanSettingsStore.get();

    // Validate unit exists for the player
    const playerUnit = await this.unitRepo.findOne({
      where: { user: { id: userId }, unitId },
    });
    if (!playerUnit) throw new Error("UNIT_NOT_OWNED");

    // Check for active unfulfilled requests from this player
    const activeRequest = await this.donationRepo.findOne({
      where: {
        user: { id: userId },
        clan: { id: member.clan.id },
        fulfilled: false,
      },
    });
    if (activeRequest) throw new Error("ALREADY_HAS_ACTIVE_REQUEST");

    // Cooldown between requests (ClanSettings.donationRequestCooldownSeconds).
    // Per player across clans: switching clans must not reset it.
    const lastRequest = await this.donationRepo.findOne({
      where: { user: { id: userId } },
      order: { createdAt: "DESC" },
    });
    const cooldownMs = Math.max(0, cfg.donationRequestCooldownSeconds) * 1000;
    if (lastRequest && cooldownMs > 0 && Date.now() - lastRequest.createdAt.getTime() < cooldownMs)
      throw new Error("DONATION_REQUEST_COOLDOWN");

    // Requestable amount from the donation config of the player's arena.
    const progress = await this.progressRepo.findOne({
      where: { user: { id: userId } },
    });
    const trophies = progress?.trophies ?? 0;
    const arena = DataStore.resolveArenaForTrophies(trophies);
    const requestableAmount = ClanSettingsStore.getRequestableCardsForArena(
      arena?.arenaId,
      DataStore.getArenas().map((a) => a.arenaId)
    );

    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });

    const donation = this.donationRepo.create({
      clan: { id: member.clan.id } as any,
      user: { id: userId } as any,
      unitId,
      amountRequested: requestableAmount,
      amountReceived: 0,
      fulfilled: false,
    });
    await this.donationRepo.save(donation);

    // System message
    await this.addSystemMessage(
      member.clan.id,
      MSG_DONATION_REQUEST,
      profile?.displayName ?? "Unknown",
      roleToInt(member.role),
      JSON.stringify({
        unitId,
        amountRequested: requestableAmount,
        amountReceived: donation.amountReceived,
        fulfilled: donation.fulfilled,
        donationId: donation.id,
      }),
      userId
    );

    return this.mapDonationRequest(donation, profile?.displayName ?? "Unknown");
  }

  async donate(
    donorUserId: number,
    donationRequestId: number,
    amount: number
  ): Promise<ClanDonateResultDTO> {
    const cfg = ClanSettingsStore.get();
    const donor = await this.getMemberOrThrow(donorUserId);
    amount = Math.max(1, Math.floor(amount));

    const request = await this.donationRepo.findOne({
      where: { id: donationRequestId, fulfilled: false },
      relations: ["clan", "user"],
    });
    if (!request) throw new Error("DONATION_NOT_FOUND");
    if (request.clan.id !== donor.clan.id)
      throw new Error("DONATION_NOT_IN_YOUR_CLAN");
    if (request.user.id === donorUserId)
      throw new Error("CANNOT_DONATE_TO_SELF");

    // Requests of players who left the clan can no longer receive cards.
    const requesterStillMember = await this.memberRepo.count({
      where: { user: { id: request.user.id }, clan: { id: donor.clan.id } },
    });
    if (requesterStillMember <= 0) throw new Error("DONATION_NOT_FOUND");

    // Whether the donation period rolled over, captured BEFORE the in-memory reset:
    // the atomic update below must persist that reset, or the per-period cap
    // silently turns into a lifetime cap.
    const periodMs = Math.max(1, cfg.donationPeriodSeconds) * 1000;
    const lastResetMs = donor.lastDonationResetAt?.getTime() ?? 0;
    const periodElapsed = lastResetMs <= 0 || Date.now() - lastResetMs >= periodMs;

    // Check donor hasn't exceeded period limit
    this.resetDonationPeriodIfNeeded(donor, cfg.donationPeriodSeconds);
    if (donor.donationsThisPeriod >= cfg.maxDonationsPerPeriod)
      throw new Error("DONATION_LIMIT_REACHED");

    // Clamp amount to remaining needed
    const remaining = request.amountRequested - request.amountReceived;
    const actual = Math.min(amount, remaining, cfg.maxDonationsPerPeriod - donor.donationsThisPeriod);
    if (actual <= 0) throw new Error("DONATION_ALREADY_FULFILLED");

    // Atomic transfer: every step is a guarded conditional UPDATE inside one
    // transaction, so concurrent donations (or a double tap) can never double-debit
    // the donor, over-fill the request or exceed the period cap - the first guard
    // that loses its race rolls everything back.
    const rewardPoints = Math.round(actual * cfg.donationContributionReward);
    await this.unitRepo.manager.transaction(async (em) => {
      const dec = await em
        .createQueryBuilder()
        .update(PlayerUnit)
        .set({ copies: () => `copies - ${actual}` })
        .where("userId = :donorUserId", { donorUserId })
        .andWhere("unitId = :unitId", { unitId: request.unitId })
        .andWhere("copies >= :actual", { actual })
        .execute();
      if (!dec.affected || dec.affected <= 0)
        throw new Error("NOT_ENOUGH_COPIES");

      const upd = await em
        .createQueryBuilder()
        .update(ClanDonationRequest)
        .set({
          amountReceived: () => `amountReceived + ${actual}`,
          fulfilled: () => `((amountReceived + ${actual}) >= amountRequested)`,
        })
        .where("id = :id", { id: request.id })
        .andWhere("fulfilled = 0")
        .andWhere("(amountReceived + :actual) <= amountRequested", { actual })
        .execute();
      if (!upd.affected || upd.affected <= 0)
        throw new Error("DONATION_ALREADY_FULFILLED");

      // The requester owns a row (requestDonation checks UNIT_NOT_OWNED); if it is
      // gone, roll back instead of destroying the donor's copies.
      const credit = await em
        .createQueryBuilder()
        .update(PlayerUnit)
        .set({ copies: () => `copies + ${actual}` })
        .where("userId = :reqUserId", { reqUserId: request.user.id })
        .andWhere("unitId = :unitId", { unitId: request.unitId })
        .execute();
      if (!credit.affected || credit.affected <= 0)
        throw new Error("REQUESTER_UNIT_MISSING");

      const stat = periodElapsed
        ? await em
            .createQueryBuilder()
            .update(ClanMember)
            .set({
              donationsThisPeriod: actual,
              contributionPoints: () => `contributionPoints + ${rewardPoints}`,
              lastDonationResetAt: () => "NOW()",
            })
            .where("id = :id", { id: donor.id })
            .execute()
        : await em
            .createQueryBuilder()
            .update(ClanMember)
            .set({
              donationsThisPeriod: () => `donationsThisPeriod + ${actual}`,
              contributionPoints: () => `contributionPoints + ${rewardPoints}`,
            })
            .where("id = :id", { id: donor.id })
            .andWhere("donationsThisPeriod + :actual <= :max", {
              actual,
              max: cfg.maxDonationsPerPeriod,
            })
            .execute();
      if (!stat.affected || stat.affected <= 0)
        throw new Error("DONATION_LIMIT_REACHED");
    });

    // Reflect the applied values in memory for the system message below.
    request.amountReceived += actual;
    if (request.amountReceived >= request.amountRequested) {
      request.fulfilled = true;
    }

    // Reward donor
    let rewardBalance = -1;
    if (cfg.donationGoldReward > 0) {
      const balance = await this.monetization.addCurrency(
        donorUserId,
        cfg.donationRewardCurrencyId,
        actual * cfg.donationGoldReward
      );
      rewardBalance = balance.amount;
    }

    // Account EXP for the donor (Clash Royale-like: every donated card gives EXP).
    const expAwarded = actual * Math.max(0, cfg.donationExpReward);
    const expResult = expAwarded > 0
      ? await grantAccountExp(this.profileRepo, donorUserId, expAwarded)
      : null;

    // System message
    const donorProfile = await this.profileRepo.findOne({
      where: { user: { id: donorUserId } },
    });

    await this.addSystemMessage(
      donor.clan.id,
      MSG_DONATION_FULFILLED,
      donorProfile?.displayName ?? "Unknown",
      roleToInt(donor.role),
      JSON.stringify({
        unitId: request.unitId,
        amount: actual,
        donationId: request.id,
        amountRequested: request.amountRequested,
        amountReceived: request.amountReceived,
        fulfilled: request.fulfilled,
      }),
      donorUserId
    );

    // Final state for the donor's client (units are updated with QueryBuilder, which
    // no subscriber pushes; the gold reward is pushed by MonetizationService).
    const donorUnit = await this.unitRepo.findOne({
      where: { user: { id: donorUserId }, unitId: request.unitId },
    });
    return {
      donated: actual,
      unitId: request.unitId,
      donorCopies: donorUnit?.copies ?? 0,
      donorLevel: donorUnit?.level ?? 1,
      rewardCurrencyId: cfg.donationGoldReward > 0 ? cfg.donationRewardCurrencyId : "",
      rewardAmount: cfg.donationGoldReward > 0 ? actual * cfg.donationGoldReward : 0,
      rewardBalance,
      expAwarded: expResult ? expAwarded : 0,
      profileLevel: expResult ? expResult.level : -1,
      profileExp: expResult ? expResult.exp : -1,
    };
  }

  async getPendingDonations(clanId: number): Promise<ClanDonationRequestDTO[]> {
    const donations = await this.donationRepo.find({
      where: { clan: { id: clanId }, fulfilled: false },
      relations: ["user"],
      order: { createdAt: "DESC" },
    });

    // Only requests of current members (ex-members' requests can't be fulfilled).
    const members = await this.memberRepo.find({
      where: { clan: { id: clanId } },
      relations: ["user"],
    });
    const memberIds = new Set(members.map((m) => m.user?.id).filter((id): id is number => !!id));
    const open = donations.filter((d) => d.user && memberIds.has(d.user.id));

    const names = await this.loadDisplayNames(open.map((d) => d.user.id));
    return open.map((d) => this.mapDonationRequest(d, names.get(d.user.id) ?? "Unknown"));
  }

  // ════════════════════════════════════════════
  //  JOIN REQUESTS
  // ════════════════════════════════════════════

  async getPendingJoinRequests(
    actorUserId: number
  ): Promise<ClanJoinRequestDTO[]> {
    const actor = await this.getMemberOrThrow(actorUserId);
    if (!this.canAcceptRequests(actor.role))
      throw new Error("INSUFFICIENT_PERMISSIONS");

    const requests = await this.joinRequestRepo.find({
      where: { clan: { id: actor.clan.id }, status: "pending" },
      relations: ["user"],
      order: { createdAt: "ASC" },
    });

    const userIds = requests.map((r) => r.user.id);
    const [names, trophies] = await Promise.all([this.loadDisplayNames(userIds), this.loadTrophies(userIds)]);
    return requests.map((r) => ({
      id: r.id,
      userId: r.user.id,
      playerName: names.get(r.user.id) ?? "Unknown",
      playerTrophies: trophies.get(r.user.id) ?? 0,
      message: r.message,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  // ════════════════════════════════════════════
  //  ACTIVITY
  // ════════════════════════════════════════════

  async updateLastActive(userId: number): Promise<void> {
    const member = await this.getValidMemberForUser(userId);
    if (member) {
      member.lastActiveAt = new Date();
      await this.memberRepo.save(member);
    }
  }

  // ════════════════════════════════════════════
  //  PRIVATE HELPERS
  // ════════════════════════════════════════════

  /** Same service bound to a transaction's EntityManager. */
  private fork(em: EntityManager): ClanService {
    return new ClanService(
      em.getRepository(Clan),
      em.getRepository(ClanMember),
      em.getRepository(ClanJoinRequest),
      em.getRepository(ClanChatMessage),
      em.getRepository(ClanDonationRequest),
      em.getRepository(PlayerProfile),
      em.getRepository(PlayerProgress),
      em.getRepository(PlayerUnit),
      this.monetization
    );
  }

  private async getMemberOrThrow(userId: number): Promise<ClanMember> {
    const member = await this.getValidMemberForUser(userId);
    if (!member) throw new Error("NOT_IN_CLAN");
    return member;
  }

  private async getValidMemberForUser(userId: number): Promise<ClanMember | null> {
    const member = await this.memberRepo.findOne({
      where: { user: { id: userId } },
      relations: ["clan"],
    });
    if (!member) return null;
    if (member.clan) return member;

    // Defensive self-heal for stale membership rows.
    await this.memberRepo.delete(member.id);

    const profile = await this.profileRepo.findOne({
      where: { user: { id: userId } },
    });
    if (profile && (profile.clanName !== null || profile.clanTag !== null)) {
      await this.profileRepo.update(profile.id, {
        clanName: null,
        clanTag: null,
      });
    }

    return null;
  }

  private async addMemberToClan(
    clan: Clan,
    userId: number,
    profile: PlayerProfile,
    trophies: number
  ): Promise<void> {
    const member = this.memberRepo.create({
      clan,
      user: { id: userId } as any,
      role: ROLE_MEMBER,
      lastActiveAt: new Date(),
    });
    await this.memberRepo.save(member);

    // Live count instead of `memberCount += 1` (concurrent joins lost updates).
    clan.memberCount = await this.memberRepo.count({ where: { clan: { id: clan.id } } });
    await this.clanRepo.update(clan.id, { memberCount: clan.memberCount });

    profile.clanName = clan.name;
    profile.clanTag = clan.tag;
    await this.profileRepo.save(profile);

    await this.recalculateClanScore(clan.id);

    await this.addSystemMessage(
      clan.id,
      MSG_PLAYER_JOINED,
      profile.displayName,
      roleToInt(ROLE_MEMBER),
      undefined,
      userId
    );
  }

  private async recalculateClanScore(clanId: number): Promise<void> {
    const members = await this.memberRepo.find({
      where: { clan: { id: clanId } },
      relations: ["user"],
    });
    const trophies = await this.loadTrophies(members.map((m) => m.user.id));

    let total = 0;
    for (const value of trophies.values()) total += Math.max(0, value);

    await this.clanRepo.update(clanId, { totalScore: total, memberCount: members.length });
  }

  /**
   * Saves a system line (join/leave/kick/role change/donation) and pushes it live to
   * the clan room through presence pub/sub, so every connected member sees it at once.
   * For system lines `senderUserId` is the member the line is about.
   */
  private async addSystemMessage(
    clanId: number,
    messageType: number,
    senderName: string,
    senderRole: number,
    metadata?: string,
    subjectUserId = 0
  ): Promise<ClanChatMessage> {
    const msg = this.chatRepo.create({
      clan: { id: clanId } as any,
      messageType,
      senderName,
      senderRole,
      senderUserId: subjectUserId,
      content: null,
      metadata: metadata ?? null,
    });
    const saved = await this.chatRepo.save(msg);
    publishClanEvent(clanId, this.mapChatMessage(saved));
    return saved;
  }

  private resetDonationPeriodIfNeeded(
    member: ClanMember,
    periodSeconds: number
  ): void {
    if (!member.lastDonationResetAt) {
      member.lastDonationResetAt = new Date();
      member.donationsThisPeriod = 0;
      return;
    }

    const elapsed =
      (Date.now() - member.lastDonationResetAt.getTime()) / 1000;
    if (elapsed >= periodSeconds) {
      member.lastDonationResetAt = new Date();
      member.donationsThisPeriod = 0;
    }
  }

  // ── Permission checks ──

  private canAcceptRequests(role: string): boolean {
    return role === ROLE_ELDER || role === ROLE_COLEADER || role === ROLE_LEADER;
  }

  private canKick(actorRole: string, targetRole: string): boolean {
    const aRank = ROLE_RANK[actorRole] ?? 0;
    const tRank = ROLE_RANK[targetRole] ?? 0;
    // Must be elder+ and outrank the target
    return aRank >= ROLE_RANK[ROLE_ELDER] && aRank > tRank;
  }

  // Clash rules (mirrored by UIClanMembers on the client and by the offline handler):
  // leader promotes members/elders (up to co-leader) and demotes elders/co-leaders;
  // co-leader promotes members to elder and demotes elders.
  private canPromote(actorRole: string, targetRole: string): boolean {
    if (actorRole === ROLE_LEADER) return targetRole === ROLE_MEMBER || targetRole === ROLE_ELDER;
    if (actorRole === ROLE_COLEADER) return targetRole === ROLE_MEMBER;
    return false;
  }

  private canDemote(actorRole: string, targetRole: string): boolean {
    if (actorRole === ROLE_LEADER) return targetRole === ROLE_ELDER || targetRole === ROLE_COLEADER;
    if (actorRole === ROLE_COLEADER) return targetRole === ROLE_ELDER;
    return false;
  }

  // ── Mappers ──

  private mapClanInfo(clan: Clan, maxMembers: number): ClanInfoDTO {
    return {
      id: clan.id,
      name: clan.name,
      tag: clan.tag,
      description: clan.description,
      badgeId: clan.badgeId,
      clanType: this.clanTypeStringToInt(clan.clanType),
      requiredTrophies: clan.requiredTrophies,
      region: clan.region,
      totalScore: clan.totalScore,
      memberCount: clan.memberCount,
      maxMembers,
    };
  }

  private clanTypeStringToInt(type: string): number {
    switch (type) {
      case "open": return 0;
      case "invite_only": return 1;
      case "closed": return 2;
      default: return 0;
    }
  }

  private async buildClanFullDTO(clan: Clan): Promise<ClanFullDTO> {
    const cfg = ClanSettingsStore.get();
    const members = await this.memberRepo.find({
      where: { clan: { id: clan.id } },
      relations: ["user"],
      order: { joinedAt: "ASC" },
    });

    // Two batched queries instead of two per member.
    const ids = members.map((m) => m.user.id);
    const names = await this.loadDisplayNames(ids);
    const trophies = await this.loadTrophies(ids);

    const memberDTOs: ClanMemberDTO[] = members.map((m) => ({
      userId: m.user.id,
      displayName: names.get(m.user.id) ?? "Unknown",
      role: roleToInt(m.role),
      trophies: trophies.get(m.user.id) ?? 0,
      donationsThisPeriod: m.donationsThisPeriod,
      contributionPoints: m.contributionPoints,
      lastActiveAt: m.lastActiveAt?.toISOString() ?? null,
      joinedAt: m.joinedAt?.toISOString() ?? null,
    }));

    // Keep the stored score/count in line with the live members (trophies change
    // after every battle; search and the clan leaderboard sort by this column).
    const liveScore = memberDTOs.reduce((sum, m) => sum + Math.max(0, m.trophies), 0);
    if (liveScore !== clan.totalScore || members.length !== clan.memberCount) {
      clan.totalScore = liveScore;
      clan.memberCount = members.length;
      await this.clanRepo.update(clan.id, { totalScore: liveScore, memberCount: members.length });
    }

    return {
      info: this.mapClanInfo(clan, cfg.maxMembers),
      members: memberDTOs,
    };
  }

  /** Display names for many users in one query. */
  private async loadDisplayNames(userIds: number[]): Promise<Map<number, string>> {
    const ids = [...new Set(userIds)].filter((id) => id > 0);
    const map = new Map<number, string>();
    if (ids.length === 0) return map;
    const profiles = await this.profileRepo.find({
      where: { user: { id: In(ids) } },
      relations: ["user"],
    });
    for (const p of profiles) if (p.user) map.set(p.user.id, p.displayName);
    return map;
  }

  /** Current trophies for many users in one query. */
  private async loadTrophies(userIds: number[]): Promise<Map<number, number>> {
    const ids = [...new Set(userIds)].filter((id) => id > 0);
    const map = new Map<number, number>();
    if (ids.length === 0) return map;
    const rows = await this.progressRepo.find({
      where: { user: { id: In(ids) } },
      relations: ["user"],
    });
    for (const r of rows) if (r.user) map.set(r.user.id, r.trophies ?? 0);
    return map;
  }

  /**
   * Refreshes the clan score of the player's clan (if any). Called after battle
   * settlement so the clan leaderboard/search order follows trophy changes.
   */
  async refreshClanScoreForUser(userId: number): Promise<void> {
    const member = await this.memberRepo.findOne({
      where: { user: { id: userId } },
      relations: ["clan"],
    });
    if (member?.clan) await this.recalculateClanScore(member.clan.id);
  }

  private mapChatMessage(msg: ClanChatMessage): ClanChatMessageDTO {
    const emojiId = this.extractEmojiIdFromMetadata(msg.metadata);
    return {
      id: msg.id,
      messageType: msg.messageType,
      senderName: msg.senderName,
      senderRole: msg.senderRole,
      senderUserId: msg.senderUserId ?? 0,
      content: msg.content,
      emojiId,
      timestamp: msg.createdAt.toISOString(),
      metadata: msg.metadata,
    };
  }

  private extractEmojiIdFromMetadata(metadata: string | null): string | null {
    if (!metadata || metadata.length < 2) return null;

    try {
      const parsed = JSON.parse(metadata);
      const emojiId = String(parsed?.emojiId ?? "").trim();
      return emojiId.length > 0 ? emojiId : null;
    } catch {
      return null;
    }
  }

  private mapDonationRequest(
    d: ClanDonationRequest,
    requesterName: string
  ): ClanDonationRequestDTO {
    return {
      id: d.id,
      requesterId: d.user?.id ?? 0,
      requesterName,
      unitId: d.unitId,
      amountRequested: d.amountRequested,
      amountReceived: d.amountReceived,
      // tinyint column: MySQL hands back 0/1, the client expects a JSON boolean.
      fulfilled: !!d.fulfilled,
      createdAt: d.createdAt.toISOString(),
    };
  }
}
