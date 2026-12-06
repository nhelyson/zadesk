import { prisma } from "../lib/prisma.js";
import { cacheService } from "../cache/cacheService.js";
import {
  ROLES,
  PERMISSIONS,
  DELEGATION_ELIGIBLE_ROLES,
  hasWorkspacePermission,
} from "../security/permissions.js";
import {
  AUDIT_ACTIONS,
  DEFAULT_RETENTION_CONFIG,
  getWorkspaceRetentionConfig,
  recordWorkspaceActivity,
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
} from "./activityAuditService.js";
import {
  relayWorkspaceAuditEvents,
  serializeAuditEvent,
  projectAuditEventForRole,
} from "./auditRelayService.js";
import { getWorkspaceAgents } from "./workspaceService.js";

/**
 * List ADMIN and MANAGER members with their VIEW_TEAM_ACTIVITY delegation status.
 */
export async function listDelegatableMembers(workspaceId) {
  const memberships = await prisma.membership.findMany({
    where: {
      workspaceId,
      role: { in: DELEGATION_ELIGIBLE_ROLES },
    },
    include: {
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          avatarUrl: true,
        },
      },
    },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
  });

  return memberships.map((m) => ({
    membershipId: m.id,
    userId: m.userId,
    role: m.role,
    status: m.status,
    name:
      [m.user?.firstName, m.user?.lastName].filter(Boolean).join(" ").trim() ||
      m.user?.email ||
      "Collaborateur",
    email: m.user?.email || null,
    avatarUrl: m.user?.avatarUrl || null,
    delegatedPermissions: Array.isArray(m.delegatedPermissions) ? m.delegatedPermissions : [],
    hasViewTeamActivity: hasWorkspacePermission(m, PERMISSIONS.VIEW_TEAM_ACTIVITY),
  }));
}

/**
 * Grant or revoke VIEW_TEAM_ACTIVITY delegation (OWNER only, ADMIN/MANAGER targets only).
 */
export async function updateMemberTeamActivityDelegation({
  workspaceId,
  actingUserId,
  targetUserId,
  viewTeamActivity,
  ipAddress = null,
  userAgent = null,
}) {
  if (typeof viewTeamActivity !== "boolean") {
    const err = new Error("Le paramètre viewTeamActivity (booléen) est obligatoire.");
    err.status = 400;
    throw err;
  }

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${workspaceId} FOR UPDATE`;

    const actingMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: actingUserId, workspaceId } },
    });

    if (!actingMembership || actingMembership.status !== "ACTIVE" || actingMembership.role !== ROLES.OWNER) {
      const err = new Error("Seul le propriétaire (OWNER) peut accorder ou retirer la délégation VIEW_TEAM_ACTIVITY.");
      err.status = 403;
      throw err;
    }

    const targetMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: targetUserId, workspaceId } },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    if (!targetMembership) {
      const err = new Error("Collaborateur introuvable dans cet espace de travail.");
      err.status = 404;
      throw err;
    }

    if (targetMembership.status !== "ACTIVE") {
      const err = new Error("Impossible de modifier les permissions d'un collaborateur suspendu ou archivé.");
      err.status = 400;
      throw err;
    }

    if (!DELEGATION_ELIGIBLE_ROLES.includes(targetMembership.role)) {
      const err = new Error(
        "La délégation VIEW_TEAM_ACTIVITY ne peut être attribuée qu'à un collaborateur ayant le rôle ADMIN ou MANAGER."
      );
      err.status = 400;
      throw err;
    }

    const currentPerms = Array.isArray(targetMembership.delegatedPermissions)
      ? targetMembership.delegatedPermissions
      : [];
    const hadPerm = currentPerms.includes(PERMISSIONS.VIEW_TEAM_ACTIVITY);

    const nextPerms = viewTeamActivity
      ? Array.from(new Set([...currentPerms, PERMISSIONS.VIEW_TEAM_ACTIVITY]))
      : currentPerms.filter((p) => p !== PERMISSIONS.VIEW_TEAM_ACTIVITY);

    const updated = await tx.membership.update({
      where: { id: targetMembership.id },
      data: { delegatedPermissions: nextPerms },
    });

    if (hadPerm !== viewTeamActivity) {
      await recordWorkspaceActivity(tx, {
        workspaceId,
        userId: actingUserId,
        actorType: "HUMAN",
        category: "SECURITY",
        action: viewTeamActivity
          ? AUDIT_ACTIONS.TEAM_PERMISSION_GRANTED
          : AUDIT_ACTIONS.TEAM_PERMISSION_REVOKED,
        entityType: "MEMBERSHIP",
        entityId: targetMembership.id,
        severity: "CRITICAL",
        retentionClass: "SENSITIVE",
        source: "WEB_APP",
        previousValue: { delegatedPermissions: currentPerms, viewTeamActivity: hadPerm },
        newValue: { delegatedPermissions: nextPerms, viewTeamActivity },
        details: {
          permission: PERMISSIONS.VIEW_TEAM_ACTIVITY,
          targetUserId,
          targetRole: targetMembership.role,
          targetName:
            [targetMembership.user?.firstName, targetMembership.user?.lastName].filter(Boolean).join(" ").trim() ||
            targetMembership.user?.email ||
            null,
        },
        ipAddress,
        userAgent,
        triggerRelay: false,
      });
    }

    return {
      membershipId: updated.id,
      userId: targetUserId,
      role: updated.role,
      delegatedPermissions: updated.delegatedPermissions,
      hasViewTeamActivity: viewTeamActivity,
    };
  });

  triggerAuditRelayAsync(workspaceId);
  await cacheService.del(`user:${targetUserId}:workspaces`).catch(() => {});
  return result;
}

/**
 * Query paginated & filtered Control Center events from PostgreSQL.
 * Supports:
 * - Descending history cursor (`cursorCommitSeq`)
 * - Bounded ascending snapshot resync (`afterCommitSeq` + `beforeCommitSeq`)
 */
export async function queryControlCenterEvents(workspaceId, userRole, query = {}) {
  await relayWorkspaceAuditEvents(workspaceId, { skipPublish: true }).catch(() => {});

  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 30, 1), 100);
  const where = {
    workspaceId,
    commitSeq: { not: null },
  };

  if (query.actorId) where.userId = String(query.actorId);
  if (query.actorType) where.actorType = String(query.actorType).toUpperCase();
  if (query.category) where.category = String(query.category).toUpperCase();
  if (query.action) where.action = String(query.action);
  if (query.severity) where.severity = String(query.severity).toUpperCase();
  if (query.entityType) where.entityType = String(query.entityType).toUpperCase();
  if (query.entityId) where.entityId = String(query.entityId);
  if (query.conversationId) {
    where.entityType = "CONVERSATION";
    where.entityId = String(query.conversationId);
  } else if (query.ticketId) {
    where.entityType = "TICKET";
    where.entityId = String(query.ticketId);
  }

  if (query.from || query.to) {
    where.createdAt = {};
    if (query.from) {
      const fromDate = new Date(query.from);
      if (!Number.isNaN(fromDate.getTime())) where.createdAt.gte = fromDate;
    }
    if (query.to) {
      const toDate = new Date(query.to);
      if (!Number.isNaN(toDate.getTime())) where.createdAt.lte = toDate;
    }
    if (Object.keys(where.createdAt).length === 0) delete where.createdAt;
  }

  if (query.q && String(query.q).trim()) {
    const term = String(query.q).trim();
    where.OR = [
      { action: { contains: term, mode: "insensitive" } },
      { entityId: { contains: term, mode: "insensitive" } },
      { entityType: { contains: term, mode: "insensitive" } },
    ];
  }

  const isSnapshotAsc = Boolean(query.afterCommitSeq || query.beforeCommitSeq);
  if (isSnapshotAsc) {
    const seqFilter = { not: null };
    if (query.afterCommitSeq && /^\d+$/.test(String(query.afterCommitSeq))) {
      seqFilter.gt = BigInt(query.afterCommitSeq);
    }
    if (query.beforeCommitSeq && /^\d+$/.test(String(query.beforeCommitSeq))) {
      seqFilter.lte = BigInt(query.beforeCommitSeq);
    }
    where.commitSeq = seqFilter;
  } else if (query.cursorCommitSeq && /^\d+$/.test(String(query.cursorCommitSeq))) {
    where.commitSeq = {
      not: null,
      lt: BigInt(query.cursorCommitSeq),
    };
  }

  const rows = await prisma.auditLog.findMany({
    where,
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true } },
      acknowledgement: true,
    },
    orderBy: { commitSeq: isSnapshotAsc ? "asc" : "desc" },
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;

  const events = sliced.map((r) =>
    projectAuditEventForRole(
      serializeAuditEvent(r, { includeTechnicalIp: userRole === ROLES.OWNER }),
      userRole
    )
  );

  const lastEvt = events[events.length - 1];
  const latestAgg = await prisma.auditLog.aggregate({
    where: { workspaceId, commitSeq: { not: null } },
    _max: { commitSeq: true },
    _min: { commitSeq: true },
  });

  return {
    events,
    hasMore,
    nextCursorCommitSeq: hasMore && lastEvt ? lastEvt.commitSeq : null,
    snapshotLatestCommitSeq: latestAgg._max.commitSeq ? String(latestAgg._max.commitSeq) : "0",
    minAvailableCommitSeq: latestAgg._min.commitSeq ? String(latestAgg._min.commitSeq) : "0",
  };
}

/**
 * Team surveillance view: real-time presence/availability/load + latest AuditLog state transitions.
 */
export async function getControlCenterTeamStatus(workspaceId) {
  const agents = await getWorkspaceAgents(workspaceId);
  const userIds = agents.map((a) => a.id);

  if (userIds.length === 0) {
    return { members: [] };
  }

  const latestTransitions = await prisma.auditLog.findMany({
    where: {
      workspaceId,
      userId: { in: userIds },
      action: {
        in: [
          AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED,
          AUDIT_ACTIONS.PRESENCE_ONLINE,
          AUDIT_ACTIONS.PRESENCE_AWAY,
          AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT,
          AUDIT_ACTIONS.PRESENCE_OFFLINE_TIMEOUT,
          AUDIT_ACTIONS.AGENT_AVAILABILITY_CHANGED,
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    take: Math.max(50, userIds.length * 6),
    select: {
      userId: true,
      action: true,
      category: true,
      newValue: true,
      createdAt: true,
    },
  });

  const transitionByUser = new Map();
  for (const t of latestTransitions) {
    if (!t.userId) continue;
    if (!transitionByUser.has(t.userId)) {
      transitionByUser.set(t.userId, {
        lastPresenceEvent: null,
        lastSessionStartedAt: null,
        lastAvailabilityChangedAt: null,
      });
    }
    const entry = transitionByUser.get(t.userId);
    if (!entry.lastPresenceEvent && t.category === "PRESENCE" && t.action.startsWith("PRESENCE_")) {
      entry.lastPresenceEvent = {
        action: t.action,
        at: t.createdAt.toISOString(),
      };
    }
    if (!entry.lastSessionStartedAt && t.action === AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED) {
      entry.lastSessionStartedAt = t.createdAt.toISOString();
    }
    if (!entry.lastAvailabilityChangedAt && t.action === AUDIT_ACTIONS.AGENT_AVAILABILITY_CHANGED) {
      entry.lastAvailabilityChangedAt = t.createdAt.toISOString();
    }
  }

  return {
    members: agents.map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role,
      accountStatus: a.accountStatus,
      presence: a.presence,
      presenceInfo: a.presenceInfo,
      availability: a.availability,
      autoAssignmentEnabled: a.autoAssignmentEnabled,
      activeConversations: a.activeConversations,
      maxCapacity: a.maxCapacity,
      activeTickets: a.activeTickets,
      lastTransitions: transitionByUser.get(a.id) || {
        lastPresenceEvent: null,
        lastSessionStartedAt: null,
        lastAvailabilityChangedAt: null,
      },
    })),
  };
}

/**
 * Operational & Security Alerts:
 * 1. activeOperationalAlerts derived live from current business state (unassigned queue, open help requests)
 * 2. historicalAlertEvents from immutable AuditLog (WARNING/CRITICAL) with separate acknowledgement state
 */
export async function getControlCenterAlerts(workspaceId, userRole, { limit = 30, includeAcknowledged = false } = {}) {
  await relayWorkspaceAuditEvents(workspaceId, { skipPublish: true }).catch(() => {});
  const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
  const showAcknowledged =
    includeAcknowledged === true || String(includeAcknowledged).toLowerCase() === "true";

  const [unassignedConvs, openConvsWithHelp, supervisorMemberships, historicalRows] = await Promise.all([
    prisma.conversation.findMany({
      where: {
        workspaceId,
        assignedAgentId: null,
        status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
      },
      orderBy: { createdAt: "asc" },
      take: 25,
      select: {
        id: true,
        customerName: true,
        category: true,
        priority: true,
        status: true,
        createdAt: true,
      },
    }),
    prisma.auditLog.findMany({
      where: {
        workspaceId,
        action: AUDIT_ACTIONS.CONVERSATION_HELP_REQUESTED,
        entityType: "CONVERSATION",
      },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        entityId: true,
        userId: true,
        details: true,
        createdAt: true,
      },
    }),
    prisma.membership.findMany({
      where: {
        workspaceId,
        role: { in: [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER] },
      },
      select: { userId: true },
    }),
    prisma.auditLog.findMany({
      where: {
        workspaceId,
        commitSeq: { not: null },
        severity: { in: ["WARNING", "CRITICAL"] },
        ...(showAcknowledged ? {} : { acknowledgement: { is: null } }),
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
        acknowledgement: true,
      },
      orderBy: { commitSeq: "desc" },
      take: parsedLimit,
    }),
  ]);

  // Determine which HELP_REQUESTED items are still active (conversation open & no subsequent supervisor intervention)
  const supervisorUserIds = supervisorMemberships.map((m) => m.userId);
  const helpConvIds = [...new Set(openConvsWithHelp.map((h) => h.entityId))];
  const pendingHelpRequests = [];

  if (helpConvIds.length > 0) {
    const openTargetConvs = await prisma.conversation.findMany({
      where: {
        workspaceId,
        id: { in: helpConvIds },
        status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
      },
      select: { id: true, customerName: true, status: true, assignedAgentId: true },
    });
    const openConvMap = new Map(openTargetConvs.map((c) => [c.id, c]));

    const latestHelpByConv = new Map();
    for (const h of openConvsWithHelp) {
      if (openConvMap.has(h.entityId) && !latestHelpByConv.has(h.entityId)) {
        latestHelpByConv.set(h.entityId, h);
      }
    }

    if (latestHelpByConv.size > 0) {
      const supInterventions =
        supervisorUserIds.length > 0
          ? await prisma.auditLog.findMany({
              where: {
                workspaceId,
                entityType: "CONVERSATION",
                entityId: { in: Array.from(latestHelpByConv.keys()) },
                userId: { in: supervisorUserIds },
                action: {
                  in: [
                    AUDIT_ACTIONS.CONVERSATION_REASSIGNED,
                    AUDIT_ACTIONS.CONVERSATION_REPLY_SENT,
                    AUDIT_ACTIONS.CONVERSATION_STATUS_CHANGED,
                  ],
                },
              },
              orderBy: { createdAt: "desc" },
              select: { entityId: true, createdAt: true },
            })
          : [];

      const latestInterventionMap = new Map();
      for (const si of supInterventions) {
        if (!latestInterventionMap.has(si.entityId)) {
          latestInterventionMap.set(si.entityId, si.createdAt);
        }
      }

      for (const [convId, helpEvt] of latestHelpByConv.entries()) {
        const lastSupAt = latestInterventionMap.get(convId);
        if (!lastSupAt || lastSupAt < helpEvt.createdAt) {
          const conv = openConvMap.get(convId);
          pendingHelpRequests.push({
            type: "ACTIVE_HELP_REQUEST",
            conversationId: convId,
            customerName: conv.customerName,
            status: conv.status,
            assignedAgentId: conv.assignedAgentId,
            requestedById: helpEvt.userId,
            requestedAt: helpEvt.createdAt.toISOString(),
          });
        }
      }
    }
  }

  return {
    activeOperationalAlerts: {
      unassignedConversationsCount: unassignedConvs.length,
      unassignedConversations: unassignedConvs.map((c) => ({
        type: "UNASSIGNED_CONVERSATION",
        conversationId: c.id,
        customerName: c.customerName,
        category: c.category,
        priority: c.priority,
        status: c.status,
        waitingSince: c.createdAt.toISOString(),
      })),
      pendingHelpRequestsCount: pendingHelpRequests.length,
      pendingHelpRequests,
    },
    historicalAlertEvents: historicalRows.map((r) =>
      projectAuditEventForRole(
        serializeAuditEvent(r, { includeTechnicalIp: userRole === ROLES.OWNER }),
        userRole
      )
    ),
  };
}

/**
 * Acknowledge a historical WARNING/CRITICAL event in AuditAlertAcknowledgement without mutating AuditLog.
 */
export async function acknowledgeControlCenterAlert({
  workspaceId,
  auditLogId,
  actingUserId,
  note = null,
  ipAddress = null,
  userAgent = null,
}) {
  const targetLog = await prisma.auditLog.findFirst({
    where: { id: auditLogId, workspaceId },
  });

  if (!targetLog) {
    const err = new Error("Événement d'alerte introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  const ack = await prisma.$transaction(async (tx) => {
    const existing = await tx.auditAlertAcknowledgement.findUnique({
      where: { auditLogId },
    });
    if (existing) {
      return existing;
    }

    const createdAck = await tx.auditAlertAcknowledgement.create({
      data: {
        workspaceId,
        auditLogId,
        acknowledgedById: actingUserId,
        note: note ? String(note).trim().slice(0, 250) : null,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: actingUserId,
      actorType: "HUMAN",
      category: "SECURITY",
      action: AUDIT_ACTIONS.AUDIT_ALERT_ACKNOWLEDGED,
      entityType: "AUDIT_LOG",
      entityId: auditLogId,
      severity: "INFO",
      retentionClass: "SENSITIVE",
      source: "WEB_APP",
      newValue: { acknowledgedAuditLogId: auditLogId },
      details: { targetAction: targetLog.action },
      ipAddress,
      userAgent,
      triggerRelay: false,
    });

    return createdAck;
  });

  triggerAuditRelayAsync(workspaceId);
  import("./pulseEventService.js")
    .then(({ publishPulseEvent, PULSE_EVENT_TYPES }) =>
      publishPulseEvent(workspaceId, {
        type: PULSE_EVENT_TYPES.CONTROL_CENTER_BADGE_UPDATED,
        requiresControlCenterPerm: true,
        action: "AUDIT_ALERT_ACKNOWLEDGED",
        auditLogId,
      })
    )
    .catch(() => {});
  return ack;
}

/**
 * Update workspace audit retention policy (OWNER only).
 */
export async function updateWorkspaceRetentionPolicy({
  workspaceId,
  actingUserId,
  operationalDays,
  sensitiveDays,
  ipAddress = null,
  userAgent = null,
}) {
  const opDays = Number(operationalDays);
  const sensDays = Number(sensitiveDays);

  if (
    !Number.isInteger(opDays) ||
    !Number.isInteger(sensDays) ||
    opDays < 30 ||
    opDays > 3650 ||
    sensDays < opDays ||
    sensDays > 3650
  ) {
    const err = new Error(
      "Politique de rétention invalide : opérationnel [30..3650] jours et sensible >= opérationnel (max 3650 jours)."
    );
    err.status = 400;
    throw err;
  }

  const prevCfg = await getWorkspaceRetentionConfig(workspaceId);
  const nextCfg = { operationalDays: opDays, sensitiveDays: sensDays };

  await prisma.$transaction(async (tx) => {
    await tx.workspace.update({
      where: { id: workspaceId },
      data: { auditRetentionConfig: nextCfg },
    });

    await recordWorkspaceActivity(tx, {
      workspaceId,
      userId: actingUserId,
      actorType: "HUMAN",
      category: "SETTINGS",
      action: AUDIT_ACTIONS.AUDIT_RETENTION_UPDATED,
      entityType: "WORKSPACE",
      entityId: workspaceId,
      severity: "CRITICAL",
      retentionClass: "SENSITIVE",
      source: "WEB_APP",
      previousValue: prevCfg,
      newValue: nextCfg,
      ipAddress,
      userAgent,
      triggerRelay: false,
    });
  });

  await cacheService.del(`workspace:${workspaceId}:audit_retention`).catch(() => {});
  triggerAuditRelayAsync(workspaceId);
  return nextCfg;
}

/**
 * Bounded batch purge of expired AuditLog rows.
 * Strictly protects:
 * 1. Active SCHEDULED commercial downgrades or fallback states absent from commercial_downgrade_requests
 * 2. Active non-expired, unaccepted/unrevoked workspace invitations (email idempotency)
 * 3. All other domain tables (untouched)
 */
export async function purgeExpiredAuditLogs({ batchSize = 1000, maxBatches = 10 } = {}) {
  const safeBatch = Math.min(Math.max(1, parseInt(batchSize, 10) || 1000), 5000);
  const safeMaxBatches = Math.min(Math.max(1, parseInt(maxBatches, 10) || 10), 50);
  let totalDeleted = 0;

  for (let i = 0; i < safeMaxBatches; i++) {
    const deletedCount = await prisma.$executeRaw`
      WITH candidates AS (
        SELECT al."id"
        FROM "audit_logs" al
        WHERE al."expiresAt" < NOW()
          AND NOT (
            al."entityType" = 'COMMERCIAL_DOWNGRADE'
            AND (
              (al."details"->>'status' = 'SCHEDULED')
              OR NOT EXISTS (
                SELECT 1 FROM "commercial_downgrade_requests" cdr
                WHERE cdr."workspaceId" = al."workspaceId"
              )
            )
          )
          AND NOT (
            al."entityType" = 'WORKSPACE_INVITATION'
            AND al."action" IN ('INVITATION_EMAIL_DISPATCHED', 'INVITATION_EMAIL_DISPATCHED_POST_ACCEPTANCE')
            AND EXISTS (
              SELECT 1 FROM "workspace_invitations" wi
              WHERE wi."id" = al."entityId"
                AND wi."acceptedAt" IS NULL
                AND wi."revokedAt" IS NULL
                AND wi."expiresAt" > NOW()
            )
          )
        ORDER BY al."expiresAt" ASC
        LIMIT ${safeBatch}
      )
      DELETE FROM "audit_logs" target
      USING candidates c
      WHERE target."id" = c."id"
    `;

    const countNum = Number(deletedCount) || 0;
    totalDeleted += countNum;
    if (countNum < safeBatch) {
      break;
    }
  }

  return { deletedCount: totalDeleted };
}
