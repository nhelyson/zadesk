import { prisma } from "../lib/prisma.js";
import { getWorkspacePresenceMap, PRESENCE_STATES } from "./presenceService.js";
import { ROLES, getDefaultAutoAssignmentForRole } from "../security/permissions.js";
import {
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
  AUDIT_ACTIONS,
} from "./activityAuditService.js";

const PRIORITY_WEIGHTS = {
  URGENT: 3,
  HIGH: 2,
  MEDIUM: 1,
  LOW: 1,
};

const GENERIC_CATEGORIES = new Set([
  "général",
  "general",
  "autre",
  "autre demande",
  "assistance sav",
  "information",
]);

/**
 * Exécute une opération critique d'attribution sous verrou consultatif PostgreSQL
 * scopé au workspace afin d'empêcher les dépassements de capacité concurrents.
 */
export async function runWithWorkspaceAssignmentLock(workspaceId, existingTx, workFn) {
  const execute = async (tx) => {
    const lockKey = `assign:${workspaceId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    return workFn(tx);
  };

  if (existingTx) {
    return execute(existingTx);
  }
  return prisma.$transaction(execute, { timeout: 10000 });
}

function matchesSkillCategory(skills, normalizedCategory) {
  if (!normalizedCategory || !skills || skills.length === 0) return false;
  const target = normalizedCategory.toLowerCase();
  return skills.some((s) => {
    const name = (s.skill?.name || "").toLowerCase();
    return name && (name === target || target.includes(name) || name.includes(target));
  });
}

function getLastAssignedTimestamp(profile) {
  return profile.lastAssignedAt ? new Date(profile.lastAssignedAt).getTime() : 0;
}

/**
 * Cœur unifié de sélection équilibrée (utilisé pour Conversations et Tickets).
 */
async function selectBalancedCandidate({
  workspaceId,
  category = null,
  workloadModel = "CONVERSATION", // "CONVERSATION" | "TICKET"
  requireOnlinePresence = true,
  allowedRoles = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER, ROLES.AGENT],
  excludeUserIds = [],
  db,
}) {
  const normalizedCategory = category ? String(category).trim() : null;
  const meaningfulCategory =
    normalizedCategory && !GENERIC_CATEGORIES.has(normalizedCategory.toLowerCase())
      ? normalizedCategory
      : null;
  const excludedSet = new Set((excludeUserIds || []).filter(Boolean).map(String));

  const profiles = await db.agentProfile.findMany({
    where: {
      workspaceId,
      availability: "AVAILABLE",
      autoAssignmentEnabled: true,
      ...(excludedSet.size > 0 ? { userId: { notIn: Array.from(excludedSet) } } : {}),
      user: {
        memberships: {
          some: {
            workspaceId,
            role: { in: allowedRoles },
            status: "ACTIVE",
          },
        },
      },
    },
    include: {
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          memberships: {
            where: { workspaceId },
            select: { role: true, status: true },
          },
        },
      },
      skills: {
        where: {
          validatedAt: { not: null },
          skill: { isActive: true },
        },
        include: {
          skill: true,
        },
      },
    },
  });

  if (!profiles || profiles.length === 0) {
    return { candidate: null, reason: "NO_AVAILABLE_AGENTS" };
  }

  // 1. Présence réelle Redis (ONLINE strict pour les conversations)
  const presenceMap = await getWorkspacePresenceMap({
    workspaceId,
    userIds: profiles.map((p) => p.userId),
  });

  const presenceRank = {
    [PRESENCE_STATES.ONLINE]: 0,
    [PRESENCE_STATES.AWAY]: 1,
    [PRESENCE_STATES.OFFLINE]: 2,
  };

  const presenceEligible = profiles.filter((profile) => {
    const pState = presenceMap.get(profile.userId)?.state || PRESENCE_STATES.OFFLINE;
    if (requireOnlinePresence) {
      return pState === PRESENCE_STATES.ONLINE;
    }
    return true;
  });

  if (presenceEligible.length === 0) {
    return { candidate: null, reason: "NO_ONLINE_AVAILABLE_AGENTS" };
  }

  // 2. Agrégation SQL unique de la charge réelle (conversations ouvertes OU tickets actifs, strictement séparés)
  const candidateUserIds = presenceEligible.map((p) => p.userId);
  const loadMap = new Map();

  if (workloadModel === "CONVERSATION") {
    const convCounts = await db.conversation.groupBy({
      by: ["assignedAgentId"],
      where: {
        workspaceId,
        assignedAgentId: { in: candidateUserIds },
        status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
      },
      _count: { id: true },
    });
    for (const row of convCounts) {
      if (row.assignedAgentId) {
        loadMap.set(row.assignedAgentId, {
          rawCount: row._count.id,
          weightedLoad: row._count.id,
        });
      }
    }
  } else {
    const activeTickets = await db.ticket.findMany({
      where: {
        workspaceId,
        assignedAgentId: { in: candidateUserIds },
        status: { in: ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"] },
      },
      select: { assignedAgentId: true, priority: true },
    });
    for (const t of activeTickets) {
      if (!t.assignedAgentId) continue;
      const cur = loadMap.get(t.assignedAgentId) || { rawCount: 0, weightedLoad: 0 };
      cur.rawCount += 1;
      cur.weightedLoad += PRIORITY_WEIGHTS[t.priority] || 1;
      loadMap.set(t.assignedAgentId, cur);
    }
  }

  // 3. Exclusion stricte par capacité maximale (sans jamais modifier availability)
  const underCapacity = presenceEligible.filter((profile) => {
    const stats = loadMap.get(profile.userId) || { rawCount: 0, weightedLoad: 0 };
    const cap = Math.max(1, Number(profile.maxCapacity) || 10);
    return stats.rawCount < cap;
  });

  if (underCapacity.length === 0) {
    return { candidate: null, reason: "ALL_AGENTS_AT_MAX_CAPACITY" };
  }

  // 4. Préférence par compétence si des spécialistes éligibles (en ligne, disponibles, sous capacité) existent
  let finalPool = underCapacity;
  if (meaningfulCategory) {
    const specialists = underCapacity.filter((p) => matchesSkillCategory(p.skills, meaningfulCategory));
    if (specialists.length > 0) {
      finalPool = specialists;
    }
  }

  // 5. Tri équilibré & équitable (charge la plus faible -> dernière attribution la plus ancienne -> création)
  const scored = finalPool.map((profile) => {
    const stats = loadMap.get(profile.userId) || { rawCount: 0, weightedLoad: 0 };
    const pState = presenceMap.get(profile.userId)?.state || PRESENCE_STATES.OFFLINE;
    const fullName = `${profile.user.firstName || ""} ${profile.user.lastName || ""}`.trim() || profile.user.email;

    return {
      userId: profile.userId,
      profileId: profile.id,
      userName: fullName,
      presenceState: pState,
      presenceOrder: presenceRank[pState] ?? 2,
      rawCount: stats.rawCount,
      weightedLoad: stats.weightedLoad,
      maxCapacity: profile.maxCapacity || 10,
      lastAssignedTs: getLastAssignedTimestamp(profile),
      profileCreatedTs: profile.createdAt ? new Date(profile.createdAt).getTime() : 0,
    };
  });

  scored.sort((a, b) => {
    if (!requireOnlinePresence && a.presenceOrder !== b.presenceOrder) {
      return a.presenceOrder - b.presenceOrder;
    }
    if (a.weightedLoad !== b.weightedLoad) {
      return a.weightedLoad - b.weightedLoad;
    }
    if (a.rawCount !== b.rawCount) {
      return a.rawCount - b.rawCount;
    }
    if (a.lastAssignedTs !== b.lastAssignedTs) {
      return a.lastAssignedTs - b.lastAssignedTs;
    }
    if (a.profileCreatedTs !== b.profileCreatedTs) {
      return a.profileCreatedTs - b.profileCreatedTs;
    }
    return a.userId.localeCompare(b.userId);
  });

  return { candidate: scored[0], reason: "AUTO_ASSIGNED" };
}

/**
 * Résout les rôles autorisés pour une affectation selon un `targetRole` d'escalade éventuel.
 * Ne rétrograde JAMAIS silencieusement une escalade MANAGER ou ADMIN vers un AGENT standard.
 */
export function resolveAllowedRolesForTargetRole(targetRole = null) {
  const normalized = String(targetRole || "").trim().toUpperCase();
  if (normalized === ROLES.ADMIN) {
    return [ROLES.OWNER, ROLES.ADMIN];
  }
  if (normalized === ROLES.MANAGER) {
    return [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER];
  }
  return [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER, ROLES.AGENT];
}

/**
 * Sélectionne le meilleur candidat humain disponible via Balanced Assignment
 * SANS modifier `assignedAgentId` (distinction stricte agent pressenti vs agent affecté).
 */
export async function findBestBalancedCandidate({
  workspaceId,
  category = null,
  targetRole = null,
  excludeUserIds = [],
  requireOnlinePresence = true,
  db = prisma,
}) {
  const normalizedTargetRole = targetRole ? String(targetRole).trim().toUpperCase() : null;
  const allowedRoles = resolveAllowedRolesForTargetRole(normalizedTargetRole);
  const { candidate, reason: selectionReason } = await selectBalancedCandidate({
    workspaceId,
    category,
    workloadModel: "CONVERSATION",
    requireOnlinePresence,
    allowedRoles,
    excludeUserIds,
    db,
  });

  if (!candidate) {
    const effectiveReason =
      normalizedTargetRole && normalizedTargetRole !== ROLES.AGENT
        ? `NO_ELIGIBLE_${normalizedTargetRole}_AVAILABLE`
        : selectionReason;
    return {
      candidate: null,
      targetRole: normalizedTargetRole,
      reason: effectiveReason,
      selectionReason,
    };
  }

  return {
    candidate,
    targetRole: normalizedTargetRole,
    reason: "CANDIDATE_FOUND",
    selectionReason,
  };
}

/**
 * Attribution automatique centralisée et équilibrée d'une conversation.
 * Jamais de repli forcé sur le OWNER ; si aucun collaborateur n'est éligible,
 * la conversation reste avec assignedAgentId = null dans la file non attribuée.
 */
export async function assignConversation({
  conversationId,
  workspaceId,
  category = null,
  reason = "AUTO_BALANCED",
  assignedById = null,
  targetRole = null,
  tx = null,
}) {
  return runWithWorkspaceAssignmentLock(workspaceId, tx, async (db) => {
    const conv = await db.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: { id: true, assignedAgentId: true, category: true, status: true },
    });

    if (!conv) {
      return { assigned: false, agentId: null, reason: "CONVERSATION_NOT_FOUND" };
    }

    // Ne jamais écraser un responsable déjà affecté
    if (conv.assignedAgentId) {
      return {
        assigned: true,
        agentId: conv.assignedAgentId,
        reason: "ALREADY_ASSIGNED",
      };
    }

    const normalizedTargetRole = targetRole ? String(targetRole).trim().toUpperCase() : null;
    const allowedRoles = resolveAllowedRolesForTargetRole(normalizedTargetRole);

    const { candidate, reason: selectionReason } = await selectBalancedCandidate({
      workspaceId,
      category: category || conv.category,
      workloadModel: "CONVERSATION",
      requireOnlinePresence: true,
      allowedRoles,
      db,
    });

    if (!candidate) {
      const effectiveReason =
        normalizedTargetRole && normalizedTargetRole !== ROLES.AGENT
          ? `NO_ELIGIBLE_${normalizedTargetRole}_AVAILABLE`
          : selectionReason;
      await recordWorkspaceActivitySafe(db, {
        workspaceId,
        userId: null,
        actorType: "SYSTEM",
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.CONVERSATION_UNASSIGNED_QUEUE,
        entityType: "CONVERSATION",
        entityId: conv.id,
        severity: "WARNING",
        retentionClass: "OPERATIONAL",
        source: reason || "AUTO_BALANCED",
        details: {
          reason: effectiveReason,
          selectionReason,
          targetRole: normalizedTargetRole,
          category: category || conv.category || null,
        },
        triggerRelay: false,
      });
      return {
        assigned: false,
        agentId: null,
        targetRole: normalizedTargetRole,
        reason: effectiveReason,
      };
    }

    const now = new Date();

    await db.conversation.update({
      where: { id: conv.id },
      data: { assignedAgentId: candidate.userId },
    });

    await db.agentProfile.update({
      where: { id: candidate.profileId },
      data: { lastAssignedAt: now },
    });

    await db.conversationAssignment.create({
      data: {
        conversationId: conv.id,
        previousAgentId: null,
        newAgentId: candidate.userId,
        assignedById,
        reason: `${reason} (${candidate.rawCount}/${candidate.maxCapacity} convs)`,
      },
    });

    await recordWorkspaceActivitySafe(db, {
      workspaceId,
      userId: assignedById || null,
      actorType: assignedById ? "HUMAN" : "SYSTEM",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.CONVERSATION_ASSIGNED,
      entityType: "CONVERSATION",
      entityId: conv.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: reason || "AUTO_BALANCED",
      previousValue: { assignedAgentId: null },
      newValue: { assignedAgentId: candidate.userId },
      details: {
        assignedAgentName: candidate.userName,
        workloadCount: candidate.rawCount + 1,
        maxCapacity: candidate.maxCapacity,
        targetRole: normalizedTargetRole,
        category: category || conv.category || null,
      },
      triggerRelay: false,
    });

    return {
      assigned: true,
      agentId: candidate.userId,
      agentName: candidate.userName,
      reason: "AUTO_ASSIGNED",
      openConversationsCount: candidate.rawCount + 1,
    };
  });
}

/**
 * Réexamine les conversations en file non attribuée (assignedAgentId = null)
 * lorsque la disponibilité, présence ou capacité d'un conseiller évolue.
 */
export async function rebalanceUnassignedConversations({
  workspaceId,
  maxToAssign = 10,
} = {}) {
  if (!workspaceId) return { assignedItems: [] };

  const assignedItems = await runWithWorkspaceAssignmentLock(workspaceId, null, async (db) => {
    const unassigned = await db.conversation.findMany({
      where: {
        workspaceId,
        assignedAgentId: null,
        status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
      },
      orderBy: { createdAt: "asc" },
      take: Math.max(1, Math.min(25, maxToAssign)),
      select: {
        id: true,
        customerName: true,
        category: true,
        priority: true,
        status: true,
      },
    });

    const results = [];
    for (const conv of unassigned) {
      const { candidate } = await selectBalancedCandidate({
        workspaceId,
        category: conv.category,
        workloadModel: "CONVERSATION",
        requireOnlinePresence: true,
        allowedRoles: [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER, ROLES.AGENT],
        db,
      });

      if (!candidate) {
        break; // Plus aucun candidat disponible/sous capacité
      }

      const now = new Date();
      await db.conversation.update({
        where: { id: conv.id },
        data: { assignedAgentId: candidate.userId },
      });

      await db.agentProfile.update({
        where: { id: candidate.profileId },
        data: { lastAssignedAt: now },
      });

      await db.conversationAssignment.create({
        data: {
          conversationId: conv.id,
          previousAgentId: null,
          newAgentId: candidate.userId,
          assignedById: null,
          reason: `QUEUE_REBALANCE (${candidate.rawCount}/${candidate.maxCapacity} convs)`,
        },
      });

      await recordWorkspaceActivitySafe(db, {
        workspaceId,
        userId: null,
        actorType: "SYSTEM",
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.CONVERSATION_ASSIGNED,
        entityType: "CONVERSATION",
        entityId: conv.id,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "QUEUE_REBALANCE",
        previousValue: { assignedAgentId: null },
        newValue: { assignedAgentId: candidate.userId },
        details: {
          assignedAgentName: candidate.userName,
          customerName: conv.customerName,
          workloadCount: candidate.rawCount + 1,
          maxCapacity: candidate.maxCapacity,
        },
        triggerRelay: false,
      });

      results.push({
        conversationId: conv.id,
        customerName: conv.customerName,
        category: conv.category || "Général",
        priority: conv.priority,
        status: conv.status,
        assignedAgentId: candidate.userId,
        assignedAgentName: candidate.userName,
      });
    }

    return results;
  });

  if (assignedItems.length > 0) {
    triggerAuditRelayAsync(workspaceId);
  }

  return { assignedItems };
}

/**
 * Attribution automatique déterministe et protégée contre la concurrence pour les Tickets.
 */
export async function autoAssignTicket({
  ticketId,
  workspaceId,
  category,
  priority = "MEDIUM",
  requireOnlinePresence = false,
  tx,
}) {
  return runWithWorkspaceAssignmentLock(workspaceId, tx, async (db) => {
    const { candidate: bestCandidate, reason } = await selectBalancedCandidate({
      workspaceId,
      category,
      workloadModel: "TICKET",
      requireOnlinePresence,
      allowedRoles: [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER, ROLES.AGENT],
      db,
    });

    if (!bestCandidate) {
      await db.ticket.update({
        where: { id: ticketId },
        data: {
          status: "PENDING_ASSIGNMENT",
          assignedAgentId: null,
        },
      });

      await db.ticketActivity.create({
        data: {
          ticketId,
          type: "ASSIGNMENT_PENDING",
          content:
            reason === "ALL_AGENTS_AT_MAX_CAPACITY"
              ? "Tous les agents éligibles ont atteint leur capacité maximale de traitement. En attente de libération."
              : "Aucun agent disponible dans l'entreprise. Ticket placé dans la file d'attente d'attribution.",
        },
      });

      return {
        assigned: false,
        agentId: null,
        reason,
      };
    }

    await db.ticket.update({
      where: { id: ticketId },
      data: {
        assignedAgentId: bestCandidate.userId,
        status: "OPEN",
      },
    });

    await db.agentProfile.update({
      where: { id: bestCandidate.profileId },
      data: { lastAssignedAt: new Date() },
    });

    await db.ticketAssignment.create({
      data: {
        ticketId,
        newAgentId: bestCandidate.userId,
        reason: `Attribution automatique équilibrée (${bestCandidate.weightedLoad} pts, ${bestCandidate.rawCount}/${bestCandidate.maxCapacity} tickets)`,
      },
    });

    await db.ticketActivity.create({
      data: {
        ticketId,
        authorId: null, // Action automatique système : ne pas attribuer à l'agent receveur
        type: "ASSIGNMENT",
        content: `Ticket attribué automatiquement à ${bestCandidate.userName} selon ses compétences et sa disponibilité.`,
      },
    });

    await recordWorkspaceActivitySafe(db, {
      workspaceId,
      userId: null,
      actorType: "SYSTEM",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_ASSIGNED,
      entityType: "TICKET",
      entityId: ticketId,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "AUTO_TICKET_ENGINE",
      previousValue: { assignedAgentId: null, status: "PENDING_ASSIGNMENT" },
      newValue: { assignedAgentId: bestCandidate.userId, status: "OPEN" },
      details: {
        assignedAgentName: bestCandidate.userName,
        category: category || null,
        priority,
      },
      triggerRelay: false,
    });

    return {
      assigned: true,
      agentId: bestCandidate.userId,
      agentName: bestCandidate.userName,
      reason: "AUTO_ASSIGNED",
    };
  });
}

export { getDefaultAutoAssignmentForRole };
