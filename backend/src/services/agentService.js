import { prisma } from "../lib/prisma.js";
import {
  autoAssignTicket,
  assignConversation,
  rebalanceUnassignedConversations,
  runWithWorkspaceAssignmentLock,
} from "./assignmentEngine.js";
import { ROLES, PERMISSIONS, hasPermission, hasWorkspacePermission, getDefaultAutoAssignmentForRole } from "../security/permissions.js";
import { getWorkspaceAiAutomationConfig } from "./aiAutomationConfigService.js";
import {
  AI_SUPERVISION_STATES,
  computeConversationSupervisionSnapshot,
  isConversationAiManaged,
  isUserProposedForConversation,
} from "./aiSupervisionService.js";
import { dispatchTicketNotificationJob, TICKET_JOB_TYPES } from "../jobs/ticketJobs.js";
import {
  dispatchCustomerReplyAlertJob,
  dispatchAgentMessageAlertJob,
  dispatchConversationCollaborationAlertJob,
  dispatchTicketCustomerEmailJob,
} from "../jobs/notificationJobs.js";
import { dispatchMetricsRefreshJob } from "../jobs/metricsJobs.js";
import { createOutboxEvent, dispatchOutboxEvents } from "../outbox/outboxDispatcher.js";
import { QUEUE_NAMES } from "../queues/queueManager.js";
import { logger } from "../utils/logger.js";
import {
  publishPulseEvent,
  publishPulseMessageEvent,
  publishPulseConversationEvent,
  publishPulseTicketEvent,
  publishPulseTypingEvent,
  publishPublicChatEvent,
  PULSE_EVENT_TYPES,
} from "./pulseEventService.js";
import { invalidateWorkspaceDataCache } from "./workspaceService.js";
import { cacheService } from "../cache/cacheService.js";
import {
  savePublicChatAttachments,
  encodeMessageWithAttachments,
  parseMessageWithAttachments,
} from "../utils/chatAttachments.js";
import { setAgentTyping, getCustomerTypingState } from "./typingService.js";
import { getUserPresence, normalizeAvailability } from "./presenceService.js";
import {
  notifyConversationEvent,
  notifyTicketEvent,
  notifyTicketStakeholders,
  NOTIFICATION_TYPES,
  computeConversationUnreadMapForUser,
  markConversationReadForUser,
} from "./notificationService.js";
import {
  HANDLING_MODES,
  CLIENT_STATUS_LABELS,
  generateTicketTrackingCredentials,
  ensureTicketTrackingToken,
  getWorkspaceTicketConfig,
} from "./ticketLifecycleService.js";
import {
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
  AUDIT_ACTIONS,
} from "./activityAuditService.js";

/**
 * Ensure an agent profile exists for a user in a workspace
 */
export async function getOrCreateAgentProfile(workspaceId, userId) {
  const [existingProfile, presenceInfo, membership] = await Promise.all([
    prisma.agentProfile.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId,
          userId,
        },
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
        skills: {
          include: {
            skill: true,
          },
        },
      },
    }),
    getUserPresence({ workspaceId, userId }),
    prisma.membership.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
      select: { status: true, role: true },
    }),
  ]);

  let profile = existingProfile;

  if (!profile) {
    const role = membership?.role || ROLES.AGENT;
    profile = await prisma.agentProfile.create({
      data: {
        workspaceId,
        userId,
        availability: "AVAILABLE",
        maxCapacity: 10,
        autoAssignmentEnabled: getDefaultAutoAssignmentForRole(role),
        title:
          role === ROLES.OWNER
            ? "Propriétaire"
            : role === ROLES.ADMIN
            ? "Responsable SAV"
            : role === ROLES.MANAGER
            ? "Superviseur SAV"
            : "Conseiller SAV",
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
        skills: {
          include: {
            skill: true,
          },
        },
      },
    });
  }

  const activeSkills = (profile.skills || []).filter((s) => s.skill && s.skill.isActive !== false);

  return {
    ...profile,
    skills: activeSkills,
    availability: normalizeAvailability(profile.availability),
    presence: presenceInfo.state,
    presenceInfo,
    accountStatus: membership?.status || "ACTIVE",
    role: membership?.role || "AGENT",
  };
}

/**
 * Get live aggregated dashboard stats for an Agent
 */
export async function getAgentDashboardStats(workspaceId, userId) {
  const [
    assignedOpen,
    urgentTickets,
    waitingCustomer,
    activeConversations,
    recentlyResolved,
    sharedCount,
    recentActivities,
  ] = await Promise.all([
    // 1. My open or in-progress tickets
    prisma.ticket.count({
      where: {
        workspaceId,
        assignedAgentId: userId,
        status: { in: ["OPEN", "IN_PROGRESS"] },
      },
    }),

    // 2. Urgent or High priority tickets
    prisma.ticket.count({
      where: {
        workspaceId,
        assignedAgentId: userId,
        priority: { in: ["URGENT", "HIGH"] },
        status: { notIn: ["RESOLVED", "CLOSED"] },
      },
    }),

    // 3. Waiting customer response
    prisma.ticket.count({
      where: {
        workspaceId,
        assignedAgentId: userId,
        status: "WAITING_CUSTOMER",
      },
    }),

    // 4. My active conversations
    prisma.conversation.count({
      where: {
        workspaceId,
        assignedAgentId: userId,
        status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
      },
    }),

    // 5. Resolved recently (last 7 days)
    prisma.ticket.count({
      where: {
        workspaceId,
        assignedAgentId: userId,
        status: { in: ["RESOLVED", "CLOSED"] },
        updatedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
    }),

    // 6. Tickets shared with me
    prisma.ticketShare.count({
      where: {
        agentId: userId,
        ticket: { workspaceId },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    }),

    // 7. Recent activities on my tickets
    prisma.ticketActivity.findMany({
      where: {
        ticket: {
          workspaceId,
          OR: [
            { assignedAgentId: userId },
            { shares: { some: { agentId: userId } } },
          ],
        },
      },
      include: {
        author: {
          select: { firstName: true, lastName: true },
        },
        ticket: {
          select: { id: true, reference: true, title: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 6,
    }),
  ]);

  return {
    assignedOpenTickets: assignedOpen,
    urgentTickets,
    waitingCustomerTickets: waitingCustomer,
    activeConversations,
    recentlyResolvedTickets: recentlyResolved,
    sharedTicketsCount: sharedCount,
    recentActivities: recentActivities.map((a) => ({
      id: a.id,
      ticketId: a.ticket.id,
      ticketReference: a.ticket.reference,
      ticketTitle: a.ticket.title,
      type: a.type,
      content: a.content,
      author: a.author ? `${a.author.firstName} ${a.author.lastName}` : "Système Zadesk",
      createdAt: a.createdAt,
    })),
  };
}

/**
 * Get tickets assigned to current agent
 */
export async function getMyAssignedTickets(workspaceId, userId, options = {}) {
  const {
    search = "",
    status,
    priority,
    category,
    limit = 20,
    offset = 0,
    orderBy = "updatedAt",
    orderDir = "desc",
  } = options;

  const where = {
    workspaceId,
    assignedAgentId: userId,
    status: { notIn: ["RESOLVED", "CLOSED"] },
  };

  if (status) {
    where.status = status;
  }
  if (priority) {
    where.priority = priority;
  }
  if (category) {
    where.category = category;
  }
  if (search.trim()) {
    where.OR = [
      { reference: { contains: search.trim(), mode: "insensitive" } },
      { title: { contains: search.trim(), mode: "insensitive" } },
      { customerName: { contains: search.trim(), mode: "insensitive" } },
      { customerPhone: { contains: search.trim(), mode: "insensitive" } },
    ];
  }

  const [total, tickets] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      include: {
        assignedAgent: {
          select: { id: true, firstName: true, lastName: true, avatarUrl: true },
        },
        conversation: {
          select: { id: true, status: true, customerName: true },
        },
        shares: {
          select: { id: true, agentId: true, accessLevel: true },
        },
      },
      orderBy: { [orderBy]: orderDir },
      skip: parseInt(offset, 10),
      take: parseInt(limit, 10),
    }),
  ]);

  return { total, tickets, limit, offset };
}

/**
 * Get tickets shared with current agent
 */
export async function getMySharedTickets(workspaceId, userId, options = {}) {
  const { search = "", limit = 20, offset = 0 } = options;

  const where = {
    ticket: {
      workspaceId,
    },
    agentId: userId,
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
  };

  if (search.trim()) {
    where.ticket.OR = [
      { reference: { contains: search.trim(), mode: "insensitive" } },
      { title: { contains: search.trim(), mode: "insensitive" } },
      { customerName: { contains: search.trim(), mode: "insensitive" } },
    ];
  }

  const [total, shares] = await Promise.all([
    prisma.ticketShare.count({ where }),
    prisma.ticketShare.findMany({
      where,
      include: {
        ticket: {
          include: {
            assignedAgent: {
              select: { id: true, firstName: true, lastName: true },
            },
            conversation: {
              select: { id: true, status: true, customerName: true },
            },
          },
        },
        sharedBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: parseInt(offset, 10),
      take: parseInt(limit, 10),
    }),
  ]);

  const tickets = shares.map((s) => ({
    ...s.ticket,
    shareInfo: {
      shareId: s.id,
      accessLevel: s.accessLevel,
      sharedBy: `${s.sharedBy.firstName} ${s.sharedBy.lastName}`,
      sharedAt: s.createdAt,
      expiresAt: s.expiresAt,
    },
  }));

  return { total, tickets, limit, offset };
}

/**
 * Get tickets resolved/closed by or assigned to agent (History)
 */
export async function getAgentTicketHistory(workspaceId, userId, options = {}) {
  const { search = "", limit = 20, offset = 0 } = options;

  const where = {
    workspaceId,
    assignedAgentId: userId,
    status: { in: ["RESOLVED", "CLOSED"] },
  };

  if (search.trim()) {
    where.OR = [
      { reference: { contains: search.trim(), mode: "insensitive" } },
      { title: { contains: search.trim(), mode: "insensitive" } },
      { customerName: { contains: search.trim(), mode: "insensitive" } },
    ];
  }

  const [total, tickets] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      include: {
        assignedAgent: {
          select: { id: true, firstName: true, lastName: true },
        },
        conversation: {
          select: { id: true, status: true, customerName: true },
        },
      },
      orderBy: { resolvedAt: "desc" },
      skip: parseInt(offset, 10),
      take: parseInt(limit, 10),
    }),
  ]);

  return { total, tickets, limit, offset };
}

/**
 * Get ticket details with strict permission verification
 */
export async function getTicketDetails(workspaceId, ticketId, userId, userRole) {
  const ticket = await prisma.ticket.findFirst({
    where: {
      id: ticketId,
      workspaceId,
    },
    include: {
      assignedAgent: {
        select: { id: true, firstName: true, lastName: true, avatarUrl: true },
      },
      createdBy: {
        select: { id: true, firstName: true, lastName: true },
      },
      conversation: {
        select: { id: true, status: true, channel: true },
      },
      recommendedEstablishment: {
        select: { id: true, name: true, city: true, address: true, phone: true, openingHours: true },
      },
      selectedEstablishment: {
        select: { id: true, name: true, city: true, address: true, phone: true, openingHours: true },
      },
      agencyEstablishment: {
        select: { id: true, name: true, city: true, address: true },
      },
      agencyArrivedBy: {
        select: { id: true, firstName: true, lastName: true },
      },
      assignments: {
        include: {
          previousAgent: { select: { firstName: true, lastName: true } },
          newAgent: { select: { firstName: true, lastName: true } },
          assignedBy: { select: { firstName: true, lastName: true } },
        },
        orderBy: { createdAt: "desc" },
      },
      shares: {
        include: {
          agent: { select: { id: true, firstName: true, lastName: true } },
          sharedBy: { select: { firstName: true, lastName: true } },
        },
      },
      activities: {
        include: {
          author: { select: { firstName: true, lastName: true } },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!ticket) {
    const error = new Error("Ticket introuvable.");
    error.status = 404;
    throw error;
  }

  // Permission Check
  const isSupervisorOrAbove = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(userRole);
  const isAssignedAgent = ticket.assignedAgentId === userId;
  const userShare = ticket.shares.find(
    (s) => s.agent.id === userId && (!s.expiresAt || new Date(s.expiresAt) > new Date())
  );

  if (!isSupervisorOrAbove && !isAssignedAgent && !userShare) {
    const error = new Error("Accès refusé. Vous n'avez pas l'autorisation d'accéder à ce ticket.");
    error.status = 403;
    throw error;
  }

  const accessLevel = isSupervisorOrAbove || isAssignedAgent
    ? "FULL"
    : userShare.accessLevel; // 'READ_ONLY' or 'CONTRIBUTE'

  const tracking = await ensureTicketTrackingToken(ticket).catch(() => null);
  const ticketMeta =
    ticket.metadata && typeof ticket.metadata === "object" && !Array.isArray(ticket.metadata)
      ? ticket.metadata
      : {};
  const satisfaction =
    ticketMeta.satisfaction && Number(ticketMeta.satisfaction.score) >= 1
      ? {
          score: Number(ticketMeta.satisfaction.score),
          tags: Array.isArray(ticketMeta.satisfaction.tags) ? ticketMeta.satisfaction.tags : [],
          comment: ticketMeta.satisfaction.comment || null,
          submittedAt: ticketMeta.satisfaction.submittedAt || null,
        }
      : null;

  return {
    ticket: {
      ...ticket,
      clientStatusLabel: CLIENT_STATUS_LABELS[ticket.status] || ticket.status,
      trackingPath: tracking?.trackingPath || null,
      qrPayload: tracking?.qrPayload || `zalisk:ticket:${ticket.reference}`,
      satisfaction,
    },
    permissions: {
      canUpdate: accessLevel !== "READ_ONLY",
      canResolve: isSupervisorOrAbove || isAssignedAgent || accessLevel === "CONTRIBUTE",
      canShare: isSupervisorOrAbove || isAssignedAgent,
      canReassign: isSupervisorOrAbove,
      accessLevel,
    },
  };
}

/**
 * Create a new ticket with automatic, inherited, or explicit assignment
 */
export async function createTicket(workspaceId, createdById, ticketData, userRole = null) {
  const {
    title,
    description,
    category,
    priority = "MEDIUM",
    customerName,
    customerPhone,
    customerEmail,
    conversationId,
    assignedAgentId,
    autoAssign,
    handlingMode = HANDLING_MODES.REMOTE,
    sourceOrigin,
    recommendedEstablishmentId = null,
    selectedEstablishmentId = null,
    slaDueAt = null,
  } = ticketData;

  const normalizedHandlingMode = Object.values(HANDLING_MODES).includes(handlingMode)
    ? handlingMode
    : HANDLING_MODES.REMOTE;
  const normalizedSourceOrigin = ["MANUAL", "AI_PROPOSED", "CONVERSATION"].includes(sourceOrigin)
    ? sourceOrigin
    : conversationId
    ? "CONVERSATION"
    : "MANUAL";

  // Validate establishment IDs belong strictly to the same workspace
  for (const estId of [recommendedEstablishmentId, selectedEstablishmentId].filter(Boolean)) {
    const est = await prisma.establishment.findFirst({
      where: { id: estId, workspaceId },
      select: { id: true },
    });
    if (!est) {
      const err = new Error("L'agence sélectionnée n'appartient pas à cet espace de travail.");
      err.status = 400;
      throw err;
    }
  }

  let linkedConversation = null;
  if (conversationId) {
    const authRes = await authorizeConversationAccess(
      workspaceId,
      conversationId,
      createdById,
      userRole,
      { requireContribute: true }
    );
    linkedConversation = authRes.conversation;
  }

  let validatedExplicitAgentId;
  if (assignedAgentId !== undefined) {
    if (assignedAgentId === null || assignedAgentId === "") {
      validatedExplicitAgentId = null;
    } else {
      const targetMembership = await prisma.membership.findUnique({
        where: { userId_workspaceId: { userId: assignedAgentId, workspaceId } },
        select: { status: true },
      });
      if (!targetMembership || targetMembership.status !== "ACTIVE") {
        const err = new Error("L'agent sélectionné n'est pas actif dans cet espace de travail.");
        err.status = 400;
        throw err;
      }
      validatedExplicitAgentId = assignedAgentId;
    }
  }

  // Transaction atomique : création du ticket, assignation et événement Outbox
  const ticket = await prisma.$transaction(async (tx) => {
    const count = await tx.ticket.count({ where: { workspaceId } });
    const reference = `TK-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}`;

    const resolvedCustomerName = (
      customerName ||
      linkedConversation?.customerName ||
      "Client"
    ).trim();
    const resolvedDescription = (
      description ||
      `Dossier SAV ouvert depuis la conversation avec ${resolvedCustomerName}.`
    ).trim();

    const trackingCreds = generateTicketTrackingCredentials();

    const created = await tx.ticket.create({
      data: {
        workspaceId,
        createdById,
        reference,
        title: title.trim(),
        description: resolvedDescription,
        category: category ? category.trim() : linkedConversation?.category || null,
        priority,
        status: "PENDING_ASSIGNMENT",
        handlingMode: normalizedHandlingMode,
        sourceOrigin: normalizedSourceOrigin,
        publicTokenHash: trackingCreds.publicTokenHash,
        recommendedEstablishmentId: recommendedEstablishmentId || null,
        selectedEstablishmentId: selectedEstablishmentId || null,
        customerName: resolvedCustomerName,
        customerPhone: customerPhone ? customerPhone.trim() : linkedConversation?.customerPhone || null,
        customerEmail: customerEmail ? customerEmail.trim() : linkedConversation?.customerEmail || null,
        conversationId: linkedConversation ? linkedConversation.id : null,
        slaDueAt: slaDueAt ? new Date(slaDueAt) : new Date(Date.now() + 48 * 60 * 60 * 1000),
        metadata: {
          encryptedTrackingToken: trackingCreds.encryptedTrackingToken,
          sourceOrigin: normalizedSourceOrigin,
        },
      },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId: created.id,
        authorId: createdById,
        type: "TICKET_CREATED",
        content: `Dossier ${created.reference} créé (${normalizedHandlingMode === "IN_AGENCY" ? "prise en charge en agence" : normalizedHandlingMode === "HYBRID" ? "parcours hybride" : "traitement à distance"}).`,
        isPublic: true,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: createdById,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_CREATED,
      entityType: "TICKET",
      entityId: created.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: linkedConversation ? "CONVERSATION_LINK" : "WEB_APP",
      newValue: { status: "PENDING_ASSIGNMENT", priority },
      details: {
        reference: created.reference,
        conversationId: linkedConversation ? linkedConversation.id : null,
        customerName: resolvedCustomerName,
      },
      triggerRelay: false,
    });

    let finalAssignedAgentId = null;

    if (validatedExplicitAgentId !== undefined) {
      finalAssignedAgentId = validatedExplicitAgentId;
      if (finalAssignedAgentId) {
        await tx.ticket.update({
          where: { id: created.id },
          data: {
            assignedAgentId: finalAssignedAgentId,
            status: "OPEN",
          },
        });

        await tx.ticketAssignment.create({
          data: {
            ticketId: created.id,
            newAgentId: finalAssignedAgentId,
            assignedById: createdById,
            reason: "Attribution manuelle lors de la création",
          },
        });

        await recordWorkspaceActivitySafe(tx, {
          workspaceId,
          userId: createdById,
          actorType: "HUMAN",
          category: "TICKET",
          action: AUDIT_ACTIONS.TICKET_ASSIGNED,
          entityType: "TICKET",
          entityId: created.id,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "MANUAL_CREATION",
          previousValue: { assignedAgentId: null },
          newValue: { assignedAgentId: finalAssignedAgentId, status: "OPEN" },
          details: { reference: created.reference },
          triggerRelay: false,
        });
      }
    } else if (linkedConversation) {
      // Règle métier : un ticket créé depuis une conversation hérite par défaut du responsable de la conversation
      if (linkedConversation.assignedAgentId) {
        finalAssignedAgentId = linkedConversation.assignedAgentId;
        await tx.ticket.update({
          where: { id: created.id },
          data: {
            assignedAgentId: finalAssignedAgentId,
            status: "OPEN",
          },
        });

        await tx.ticketAssignment.create({
          data: {
            ticketId: created.id,
            newAgentId: finalAssignedAgentId,
            assignedById: createdById,
            reason: "Hérité du responsable de la conversation liée",
          },
        });

        await tx.ticketActivity.create({
          data: {
            ticketId: created.id,
            authorId: createdById,
            type: "ASSIGNMENT",
            content: "Ticket attribué par défaut au responsable de la conversation.",
          },
        });

        await recordWorkspaceActivitySafe(tx, {
          workspaceId,
          userId: createdById,
          actorType: "HUMAN",
          category: "TICKET",
          action: AUDIT_ACTIONS.TICKET_ASSIGNED,
          entityType: "TICKET",
          entityId: created.id,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "INHERITED_FROM_CONVERSATION",
          previousValue: { assignedAgentId: null },
          newValue: { assignedAgentId: finalAssignedAgentId, status: "OPEN" },
          details: { reference: created.reference, conversationId: linkedConversation.id },
          triggerRelay: false,
        });
      } else if (autoAssign === true) {
        const assignmentResult = await autoAssignTicket({
          ticketId: created.id,
          workspaceId,
          category: created.category,
          priority,
          tx,
        });
        if (assignmentResult?.agentId) {
          finalAssignedAgentId = assignmentResult.agentId;
        }
      } else {
        // Conversation non attribuée : le ticket reste non attribué par défaut (file d'attente)
        await tx.ticketActivity.create({
          data: {
            ticketId: created.id,
            authorId: createdById,
            type: "ASSIGNMENT_PENDING",
            content: "Ticket créé depuis une conversation non attribuée — conservé en file d'attente.",
          },
        });
      }
    } else if (autoAssign !== false) {
      const assignmentResult = await autoAssignTicket({
        ticketId: created.id,
        workspaceId,
        category: created.category,
        priority,
        tx,
      });
      if (assignmentResult?.agentId) {
        finalAssignedAgentId = assignmentResult.agentId;
      }
    }

    // Événement Outbox garanti dans la même transaction
    const safeTarget = finalAssignedAgentId ? String(finalAssignedAgentId).replace(/[^a-z0-9]/g, "-") : "all";
    const deterministicJobId = `ticket-notif-${created.id}-assigned-${safeTarget}`;

    await createOutboxEvent(tx, {
      workspaceId,
      eventType: "TICKET_ASSIGNED",
      queueName: QUEUE_NAMES.TICKETS,
      jobName: TICKET_JOB_TYPES.NOTIFICATION,
      payload: {
        workspaceId,
        ticketId: created.id,
        eventType: "ASSIGNED",
        authorId: createdById,
        targetAgentId: finalAssignedAgentId || null,
      },
      jobId: deterministicJobId,
    });

    return created;
  });

  // Déclenchement asynchrone non-bloquant du dispatcher (fire-and-forget)
  triggerAuditRelayAsync(workspaceId);
  dispatchOutboxEvents().catch((e) => logger.warn(`[OutboxDispatcher] Déclenchement automatique différé: ${e.message}`));

  const freshTicketForNotif = await prisma.ticket.findUnique({
    where: { id: ticket.id },
    select: { id: true, reference: true, title: true, priority: true, assignedAgentId: true, conversationId: true },
  }).catch(() => null);

  if (freshTicketForNotif?.assignedAgentId && freshTicketForNotif.assignedAgentId !== createdById) {
    const creator = createdById
      ? await prisma.user.findUnique({ where: { id: createdById }, select: { firstName: true, lastName: true } }).catch(() => null)
      : null;
    const actorName = creator ? `${creator.firstName} ${creator.lastName}`.trim() : "Zalisk";
    notifyTicketEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.TICKET_ASSIGNED,
      ticket: freshTicketForNotif,
      actorUserId: createdById,
      actorName,
      targetUserId: freshTicketForNotif.assignedAgentId,
    }).catch(() => {});
  }

  dispatchMetricsRefreshJob({
    workspaceId,
    triggeredBy: "ticket_created",
  }).catch((e) => console.warn("[Queue:Error]", e.message));

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  const fullCreatedTicket = await prisma.ticket.findUnique({
    where: { id: ticket.id },
    include: {
      assignedAgent: {
        select: { id: true, firstName: true, lastName: true },
      },
      conversation: {
        select: { id: true, assignedAgentId: true, status: true },
      },
      recommendedEstablishment: {
        select: { id: true, name: true, city: true, address: true },
      },
      selectedEstablishment: {
        select: { id: true, name: true, city: true, address: true },
      },
    },
  });

  if (fullCreatedTicket) {
    // Supervisor operational alerts for unassigned queue, urgent priority, or agency visit
    if (fullCreatedTicket.status === "PENDING_ASSIGNMENT") {
      notifyTicketStakeholders(workspaceId, {
        eventType: NOTIFICATION_TYPES.TICKET_PENDING_ALERT,
        ticket: fullCreatedTicket,
        actorUserId: createdById,
        includeAssignedAgent: false,
        includeSupervisors: true,
      }).catch(() => {});
    }
    if (fullCreatedTicket.priority === "URGENT") {
      notifyTicketStakeholders(workspaceId, {
        eventType: NOTIFICATION_TYPES.TICKET_URGENT_ALERT,
        ticket: fullCreatedTicket,
        actorUserId: createdById,
        includeAssignedAgent: true,
        includeSupervisors: true,
      }).catch(() => {});
    }
    if (
      fullCreatedTicket.handlingMode === HANDLING_MODES.IN_AGENCY ||
      fullCreatedTicket.handlingMode === HANDLING_MODES.HYBRID
    ) {
      notifyTicketStakeholders(workspaceId, {
        eventType: NOTIFICATION_TYPES.TICKET_AGENCY_VISIT_SCHEDULED,
        ticket: fullCreatedTicket,
        actorUserId: createdById,
        includeAssignedAgent: true,
        includeSupervisors: true,
      }).catch(() => {});
    }

    const assignedAgentName = fullCreatedTicket.assignedAgent
      ? [fullCreatedTicket.assignedAgent.firstName, fullCreatedTicket.assignedAgent.lastName]
          .filter(Boolean)
          .join(" ")
          .trim()
      : null;

    publishPulseTicketEvent(workspaceId, {
      type: PULSE_EVENT_TYPES.TICKET_CREATED,
      ticketId: fullCreatedTicket.id,
      reference: fullCreatedTicket.reference,
      title: fullCreatedTicket.title,
      description: fullCreatedTicket.description,
      category: fullCreatedTicket.category,
      status: fullCreatedTicket.status,
      priority: fullCreatedTicket.priority,
      customerName: fullCreatedTicket.customerName,
      customerPhone: fullCreatedTicket.customerPhone,
      customerEmail: fullCreatedTicket.customerEmail,
      assignedAgentId: fullCreatedTicket.assignedAgentId,
      assignedAgentName,
      conversationId: fullCreatedTicket.conversationId,
      slaDueAt: fullCreatedTicket.slaDueAt ? fullCreatedTicket.slaDueAt.toISOString() : null,
      createdAt: fullCreatedTicket.createdAt?.toISOString() || null,
      updatedAt: fullCreatedTicket.updatedAt?.toISOString() || null,
    }).catch(() => {});

    const tracking = await ensureTicketTrackingToken(fullCreatedTicket).catch(() => null);

    // Notify open customer chat persistently AND via SSE (never sends secret token over SSE)
    if (fullCreatedTicket.conversationId) {
      try {
        const systemNoticeText = `Dossier de suivi ${fullCreatedTicket.reference} enregistré : ${fullCreatedTicket.title}. Vous pouvez consulter son avancement depuis le bouton « Suivre mon dossier » ci-dessous.`;
        const sysMsg = await prisma.conversationMessage.create({
          data: {
            conversationId: fullCreatedTicket.conversationId,
            senderType: "SYSTEM",
            senderName: "Système",
            content: systemNoticeText,
            isInternalNote: false,
          },
        });
        publishPublicChatEvent(fullCreatedTicket.conversationId, {
          type: "MESSAGE_CREATED",
          conversationId: fullCreatedTicket.conversationId,
          messageId: sysMsg.id,
          senderType: "SYSTEM",
          senderName: "Système",
          content: systemNoticeText,
          createdAt: sysMsg.createdAt.toISOString(),
        }).catch(() => {});
      } catch (sysErr) {
        logger.warn(`[Ticket] Failed to persist public system notice for ${fullCreatedTicket.reference}: ${sysErr.message}`);
      }

      publishPublicChatEvent(fullCreatedTicket.conversationId, {
        type: "TICKET_LINKED",
        conversationId: fullCreatedTicket.conversationId,
        reference: fullCreatedTicket.reference,
        title: fullCreatedTicket.title,
        status: fullCreatedTicket.status,
      }).catch(() => {});
    }

    // Non-blocking customer transactional email via Resend when customerEmail is available
    if (fullCreatedTicket.customerEmail) {
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: fullCreatedTicket.id,
        eventType: "TICKET_CREATED",
        dedupeSuffix: "created",
      }).catch(() => {});
    }

    return {
      ...fullCreatedTicket,
      clientStatusLabel: CLIENT_STATUS_LABELS[fullCreatedTicket.status] || fullCreatedTicket.status,
      trackingPath: tracking?.trackingPath || null,
      qrPayload: tracking?.qrPayload || `zalisk:ticket:${fullCreatedTicket.reference}`,
    };
  }

  return fullCreatedTicket;
}

/**
 * Update ticket status, resolution note, or fields
 */
export async function updateTicket(workspaceId, ticketId, userId, userRole, updateData) {
  const { ticket, permissions } = await getTicketDetails(workspaceId, ticketId, userId, userRole);

  if (!permissions.canUpdate) {
    const error = new Error("Modification non autorisée. Votre accès sur ce dossier est en lecture seule.");
    error.status = 403;
    throw error;
  }

  const {
    status,
    priority,
    note,
    isPublic = false,
    resolutionSummary,
    handlingMode,
    recommendedEstablishmentId,
    selectedEstablishmentId,
    customerEmail,
  } = updateData;
  const updates = {};
  const ticketCfg = status === "RESOLVED" ? await getWorkspaceTicketConfig(workspaceId) : null;

  if (status && status !== ticket.status) {
    updates.status = status;
    if (status === "RESOLVED") {
      const now = new Date();
      updates.resolvedAt = now;
      updates.autoCloseAt = new Date(
        now.getTime() + (ticketCfg?.autoCloseDelayHours || 72) * 3600 * 1000
      );
      updates.autoCloseNotifiedAt = null;
      if (resolutionSummary !== undefined) {
        updates.resolutionSummary = String(resolutionSummary || "").trim() || null;
      }
    } else if (status === "CLOSED") {
      updates.closedAt = new Date();
      updates.autoCloseAt = null;
    } else if (ticket.status === "RESOLVED" || ticket.status === "CLOSED") {
      // Reopening clears scheduled auto-close
      updates.resolvedAt = null;
      updates.closedAt = null;
      updates.autoCloseAt = null;
      updates.autoCloseNotifiedAt = null;
    }
  } else if (resolutionSummary !== undefined) {
    updates.resolutionSummary = String(resolutionSummary || "").trim() || null;
  }

  if (priority && priority !== ticket.priority) {
    updates.priority = priority;
  }

  if (handlingMode && Object.values(HANDLING_MODES).includes(handlingMode) && handlingMode !== ticket.handlingMode) {
    updates.handlingMode = handlingMode;
  }

  if (recommendedEstablishmentId !== undefined) {
    if (recommendedEstablishmentId) {
      const est = await prisma.establishment.findFirst({
        where: { id: recommendedEstablishmentId, workspaceId },
        select: { id: true },
      });
      if (!est) {
        const err = new Error("L'agence recommandée n'appartient pas à cet espace de travail.");
        err.status = 400;
        throw err;
      }
    }
    updates.recommendedEstablishmentId = recommendedEstablishmentId || null;
  }

  if (selectedEstablishmentId !== undefined) {
    if (selectedEstablishmentId) {
      const est = await prisma.establishment.findFirst({
        where: { id: selectedEstablishmentId, workspaceId },
        select: { id: true },
      });
      if (!est) {
        const err = new Error("L'agence choisie n'appartient pas à cet espace de travail.");
        err.status = 400;
        throw err;
      }
    }
    updates.selectedEstablishmentId = selectedEstablishmentId || null;
  }

  if (customerEmail !== undefined) {
    const cleanEmail = typeof customerEmail === "string" ? customerEmail.trim().toLowerCase() : "";
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = new Error("Veuillez saisir une adresse e-mail client valide.");
      err.status = 400;
      throw err;
    }
    if ((cleanEmail || null) !== (ticket.customerEmail || null)) {
      updates.customerEmail = cleanEmail || null;
    }
  }

  const hasNote = Boolean(note && note.trim());
  const hasUpdates = Object.keys(updates).length > 0;

  if (!hasUpdates && !hasNote) {
    return ticket;
  }

  const updated = await prisma.$transaction(async (tx) => {
    let savedTicket = ticket;

    if (updates.status) {
      const isPublicStatusChange = ["IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"].includes(status);
      const publicStatusText =
        status === "RESOLVED" && (updates.resolutionSummary || ticket.resolutionSummary)
          ? `Problème déclaré résolu : ${updates.resolutionSummary || ticket.resolutionSummary}`
          : `Statut du dossier : ${CLIENT_STATUS_LABELS[status] || status}`;

      await tx.ticketActivity.create({
        data: {
          ticketId,
          authorId: userId,
          type: status === "RESOLVED" ? "RESOLUTION" : "STATUS_CHANGE",
          content: isPublicStatusChange ? publicStatusText : `Statut modifié de ${ticket.status} à ${status}`,
          isPublic: isPublicStatusChange,
        },
      });
      await recordWorkspaceActivitySafe(tx, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_STATUS_CHANGED,
        entityType: "TICKET",
        entityId: ticketId,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        previousValue: { status: ticket.status },
        newValue: { status, autoCloseAt: updates.autoCloseAt ? updates.autoCloseAt.toISOString() : null },
        details: { reference: ticket.reference, resolutionSummary: updates.resolutionSummary || null },
        triggerRelay: false,
      });
    }

    if (updates.handlingMode) {
      await tx.ticketActivity.create({
        data: {
          ticketId,
          authorId: userId,
          type: "HANDLING_MODE_CHANGE",
          content:
            updates.handlingMode === HANDLING_MODES.IN_AGENCY
              ? "Traitement orienté en agence physique."
              : updates.handlingMode === HANDLING_MODES.HYBRID
              ? "Traitement passé en parcours hybride (distance et agence)."
              : "Traitement poursuivi à distance.",
          isPublic: true,
        },
      });
      await recordWorkspaceActivitySafe(tx, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_HANDLING_MODE_CHANGED,
        entityType: "TICKET",
        entityId: ticketId,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        previousValue: { handlingMode: ticket.handlingMode },
        newValue: {
          handlingMode: updates.handlingMode,
          recommendedEstablishmentId: updates.recommendedEstablishmentId ?? ticket.recommendedEstablishmentId,
        },
        details: { reference: ticket.reference },
        triggerRelay: false,
      });
    }

    if (updates.priority) {
      await tx.ticketActivity.create({
        data: {
          ticketId,
          authorId: userId,
          type: "PRIORITY_CHANGE",
          content: `Priorité modifiée de ${ticket.priority} à ${priority}`,
          isPublic: false,
        },
      });
      await recordWorkspaceActivitySafe(tx, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_PRIORITY_CHANGED,
        entityType: "TICKET",
        entityId: ticketId,
        severity: priority === "URGENT" ? "WARNING" : "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        previousValue: { priority: ticket.priority },
        newValue: { priority },
        details: { reference: ticket.reference },
        triggerRelay: false,
      });
    }

    if (hasNote) {
      await tx.ticketActivity.create({
        data: {
          ticketId,
          authorId: userId,
          type: isPublic ? "PUBLIC_MESSAGE" : "NOTE",
          content: note.trim(),
          isPublic: Boolean(isPublic),
        },
      });
      await recordWorkspaceActivitySafe(tx, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_NOTE_ADDED,
        entityType: "TICKET",
        entityId: ticketId,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        details: { reference: ticket.reference, isPublic: Boolean(isPublic) },
        triggerRelay: false,
      });
    }

    if (hasUpdates) {
      savedTicket = await tx.ticket.update({
        where: { id: ticketId },
        data: updates,
      });
    }

    return savedTicket;
  });

  if (updates.handlingMode === HANDLING_MODES.IN_AGENCY || updates.handlingMode === HANDLING_MODES.HYBRID) {
    notifyTicketStakeholders(workspaceId, {
      eventType: NOTIFICATION_TYPES.TICKET_AGENCY_VISIT_SCHEDULED,
      ticket: updated,
      actorUserId: userId,
      includeAssignedAgent: true,
      includeSupervisors: true,
    }).catch(() => {});
  }
  if (updates.priority === "URGENT") {
    notifyTicketStakeholders(workspaceId, {
      eventType: NOTIFICATION_TYPES.TICKET_URGENT_ALERT,
      ticket: updated,
      actorUserId: userId,
      includeAssignedAgent: true,
      includeSupervisors: true,
    }).catch(() => {});
  }

  // Sync newly provided customerEmail back to linked conversation if missing
  if (updates.customerEmail && updated.conversationId) {
    await prisma.conversation
      .updateMany({
        where: { id: updated.conversationId, OR: [{ customerEmail: null }, { customerEmail: "" }] },
        data: { customerEmail: updates.customerEmail },
      })
      .catch(() => {});
  }

  // Real-time refresh of the live ticket card inside the customer's public conversation
  if (updated.conversationId) {
    publishPublicChatEvent(updated.conversationId, {
      type: "TICKET_LINKED",
      conversationId: updated.conversationId,
      reference: updated.reference,
      title: updated.title,
      status: updated.status,
    }).catch(() => {});
  }

  // Non-blocking Resend customer lifecycle emails (only when customerEmail is present)
  if (updated.customerEmail) {
    if (updates.status === "RESOLVED") {
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: updated.id,
        eventType: "TICKET_RESOLVED",
        resolutionSummary: updates.resolutionSummary || updated.resolutionSummary || null,
        autoCloseAt: updated.autoCloseAt || null,
        dedupeSuffix: `res-${updated.reopenCount || 0}`,
      }).catch(() => {});
    } else if (updates.status === "CLOSED") {
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: updated.id,
        eventType: "TICKET_CLOSED",
        dedupeSuffix: `closed-${updated.reopenCount || 0}`,
      }).catch(() => {});
    } else if (updates.status === "WAITING_CUSTOMER") {
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: updated.id,
        eventType: "TICKET_INFO_REQUESTED",
        messagePreview: hasNote && isPublic ? note.trim() : null,
      }).catch(() => {});
    } else if (
      updates.handlingMode === HANDLING_MODES.IN_AGENCY ||
      updates.handlingMode === HANDLING_MODES.HYBRID
    ) {
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: updated.id,
        eventType: "TICKET_AGENCY_INSTRUCTIONS",
        dedupeSuffix: updates.handlingMode.toLowerCase(),
      }).catch(() => {});
    } else if (hasNote && isPublic) {
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: updated.id,
        eventType: "TICKET_PUBLIC_REPLY",
        messagePreview: note.trim(),
      }).catch(() => {});
    }
  }

  triggerAuditRelayAsync(workspaceId);
  if (hasUpdates) {
    invalidateWorkspaceDataCache(workspaceId).catch(() => {});
    const pulseEventType = updates.status
      ? PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED
      : updates.priority
      ? PULSE_EVENT_TYPES.TICKET_PRIORITY_CHANGED
      : PULSE_EVENT_TYPES.TICKET_UPDATED;

    publishPulseTicketEvent(workspaceId, {
      type: pulseEventType,
      ticketId: updated.id,
      reference: updated.reference,
      title: updated.title,
      description: updated.description,
      category: updated.category,
      status: updated.status,
      priority: updated.priority,
      customerName: updated.customerName,
      customerPhone: updated.customerPhone,
      customerEmail: updated.customerEmail,
      assignedAgentId: updated.assignedAgentId,
      conversationId: updated.conversationId,
      slaDueAt: updated.slaDueAt ? updated.slaDueAt.toISOString() : null,
      resolvedAt: updated.resolvedAt ? updated.resolvedAt.toISOString() : null,
      closedAt: updated.closedAt ? updated.closedAt.toISOString() : null,
      updatedAt: updated.updatedAt?.toISOString() || new Date().toISOString(),
    }).catch(() => {});
  }
  return updated;
}

/**
 * Update customerEmail (optional) and resend the stylized ticket tracking & QR email via Resend.
 */
export async function resendTicketCustomerEmail(
  workspaceId,
  ticketId,
  userId,
  userRole,
  { customerEmail } = {}
) {
  const { ticket, permissions } = await getTicketDetails(workspaceId, ticketId, userId, userRole);
  if (!permissions.canUpdate) {
    const err = new Error("Action non autorisée en lecture seule.");
    err.status = 403;
    throw err;
  }

  let targetEmail = ticket.customerEmail || "";
  if (typeof customerEmail === "string" && customerEmail.trim()) {
    const clean = customerEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      const err = new Error("Veuillez saisir une adresse e-mail client valide.");
      err.status = 400;
      throw err;
    }
    targetEmail = clean;
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { customerEmail: targetEmail },
    });
    if (ticket.conversationId) {
      await prisma.conversation
        .updateMany({
          where: { id: ticket.conversationId, OR: [{ customerEmail: null }, { customerEmail: "" }] },
          data: { customerEmail: targetEmail },
        })
        .catch(() => {});
      publishPublicChatEvent(ticket.conversationId, {
        type: "TICKET_LINKED",
        conversationId: ticket.conversationId,
        reference: ticket.reference,
        title: ticket.title,
        status: ticket.status,
      }).catch(() => {});
    }
  }

  if (!targetEmail) {
    const err = new Error("Aucune adresse e-mail client renseignée sur ce dossier.");
    err.status = 400;
    throw err;
  }

  const eventType =
    ticket.status === "CLOSED"
      ? "TICKET_CLOSED"
      : ticket.status === "RESOLVED"
      ? "TICKET_RESOLVED"
      : ticket.handlingMode === HANDLING_MODES.IN_AGENCY || ticket.handlingMode === HANDLING_MODES.HYBRID
      ? "TICKET_AGENCY_INSTRUCTIONS"
      : "TICKET_CREATED";

  await dispatchTicketCustomerEmailJob({
    workspaceId,
    ticketId: ticket.id,
    eventType,
    resolutionSummary: ticket.resolutionSummary || null,
    autoCloseAt: ticket.autoCloseAt || null,
    dedupeSuffix: `resend-${Date.now()}`,
  });

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});
  return { sent: true, email: targetEmail, eventType };
}

/**
 * Explicitly share a ticket with another agent
 */
export async function shareTicket(workspaceId, ticketId, currentUserId, userRole, { targetAgentId, accessLevel = "READ_ONLY", expiresAt }) {
  const { ticket, permissions } = await getTicketDetails(workspaceId, ticketId, currentUserId, userRole);

  if (!permissions.canShare) {
    const error = new Error("Vous n'avez pas l'autorisation de partager ce ticket.");
    error.status = 403;
    throw error;
  }

  // Verify target is an agent in the same workspace
  const targetMembership = await prisma.membership.findUnique({
    where: {
      userId_workspaceId: {
        userId: targetAgentId,
        workspaceId,
      },
    },
    include: {
      user: { select: { firstName: true, lastName: true } },
    },
  });

  if (!targetMembership) {
    const error = new Error("L'agent cible n'appartient pas à cette entreprise.");
    error.status = 400;
    throw error;
  }

  if (targetMembership.status === "SUSPENDED" || targetMembership.status === "ARCHIVED") {
    const error = new Error("Impossible de partager le ticket avec un collaborateur suspendu ou archivé.");
    error.status = 400;
    throw error;
  }

  const share = await prisma.$transaction(async (tx) => {
    const createdShare = await tx.ticketShare.upsert({
      where: {
        ticketId_agentId: {
          ticketId,
          agentId: targetAgentId,
        },
      },
      create: {
        ticketId,
        agentId: targetAgentId,
        sharedById: currentUserId,
        accessLevel,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      },
      update: {
        accessLevel,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId,
        authorId: currentUserId,
        type: "TICKET_SHARED",
        content: `Dossier partagé avec ${targetMembership.user.firstName} ${targetMembership.user.lastName} (${accessLevel === "CONTRIBUTE" ? "Contribution" : "Lecture seule"})`,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: currentUserId,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_SHARED,
      entityType: "TICKET",
      entityId: ticketId,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      newValue: { targetAgentId, accessLevel, expiresAt: expiresAt || null },
      details: {
        reference: ticket.reference,
        targetName: `${targetMembership.user.firstName} ${targetMembership.user.lastName}`.trim(),
      },
      triggerRelay: false,
    });

    const safeTarget = targetAgentId ? String(targetAgentId).replace(/[^a-z0-9]/g, "-") : "all";
    const deterministicJobId = `ticket-notif-${ticketId}-shared-${safeTarget}`;

    await createOutboxEvent(tx, {
      workspaceId,
      eventType: "TICKET_SHARED",
      queueName: QUEUE_NAMES.TICKETS,
      jobName: TICKET_JOB_TYPES.NOTIFICATION,
      payload: {
        workspaceId,
        ticketId,
        eventType: "SHARED",
        authorId: currentUserId,
        targetAgentId,
        content: `Dossier partagé avec ${targetMembership.user.firstName} ${targetMembership.user.lastName}`,
      },
      jobId: deterministicJobId,
    });

    return createdShare;
  });

  triggerAuditRelayAsync(workspaceId);
  dispatchOutboxEvents().catch((e) => logger.warn(`[OutboxDispatcher] Déclenchement automatique différé: ${e.message}`));

  if (targetAgentId && targetAgentId !== currentUserId) {
    const actingUser = await prisma.user.findUnique({
      where: { id: currentUserId },
      select: { firstName: true, lastName: true },
    }).catch(() => null);
    const actorName = actingUser ? `${actingUser.firstName} ${actingUser.lastName}`.trim() : "Un collègue";
    notifyTicketEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.TICKET_SHARED,
      ticket,
      actorUserId: currentUserId,
      actorName,
      targetUserId: targetAgentId,
      accessLevel,
    }).catch(() => {});
  }

  publishPulseTicketEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_SHARED,
    ticketId: ticket.id,
    reference: ticket.reference,
    title: ticket.title,
    status: ticket.status,
    priority: ticket.priority,
    customerName: ticket.customerName,
    assignedAgentId: ticket.assignedAgentId,
    conversationId: ticket.conversationId,
    sharedAgentId: targetAgentId,
    accessLevel,
    updatedAt: new Date().toISOString(),
  }).catch(() => {});

  return share;
}

/**
 * Revoke an existing ticket share (owner of ticket or supervisor)
 */
export async function revokeTicketShare(workspaceId, ticketId, currentUserId, userRole, targetAgentId) {
  const { ticket, permissions } = await getTicketDetails(workspaceId, ticketId, currentUserId, userRole);

  if (!permissions.canShare) {
    const error = new Error("Vous n'avez pas l'autorisation de révoquer ce partage.");
    error.status = 403;
    throw error;
  }

  const existing = await prisma.ticketShare.findUnique({
    where: { ticketId_agentId: { ticketId, agentId: targetAgentId } },
    include: { agent: { select: { firstName: true, lastName: true } } },
  });

  if (!existing) {
    const error = new Error("Partage introuvable sur ce ticket.");
    error.status = 404;
    throw error;
  }

  await prisma.$transaction(async (tx) => {
    await tx.ticketShare.delete({
      where: { id: existing.id },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId,
        authorId: currentUserId,
        type: "TICKET_SHARE_REVOKED",
        content: `Accès partagé révoqué pour ${existing.agent.firstName} ${existing.agent.lastName}.`,
        isPublic: false,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: currentUserId,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_SHARE_REVOKED,
      entityType: "TICKET",
      entityId: ticketId,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { targetAgentId, accessLevel: existing.accessLevel },
      details: {
        reference: ticket.reference,
        targetName: `${existing.agent.firstName} ${existing.agent.lastName}`.trim(),
      },
      triggerRelay: false,
    });
  });

  triggerAuditRelayAsync(workspaceId);
  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  publishPulseTicketEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_UPDATED,
    ticketId: ticket.id,
    reference: ticket.reference,
    title: ticket.title,
    status: ticket.status,
    priority: ticket.priority,
    customerName: ticket.customerName,
    assignedAgentId: ticket.assignedAgentId,
    conversationId: ticket.conversationId,
    updatedAt: new Date().toISOString(),
  }).catch(() => {});

  return { revoked: true, ticketId, targetAgentId };
}

/**
 * Reassign a ticket to another agent (Supervisor / Owner / Admin only)
 * Mandatory reason + optional handoff context summary (Section 3.2)
 */
export async function reassignTicket(
  workspaceId,
  ticketId,
  currentUserId,
  userRole,
  { newAgentId, reason, handoffSummary = null }
) {
  const isSupervisorOrAbove = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(userRole);
  if (!isSupervisorOrAbove) {
    const error = new Error("Seul un superviseur ou un administrateur peut réaffecter un ticket.");
    error.status = 403;
    throw error;
  }

  const trimmedReason = String(reason || "").trim();
  if (!trimmedReason || trimmedReason.length < 3) {
    const error = new Error("Un motif explicite est obligatoire pour transférer un ticket.");
    error.status = 400;
    throw error;
  }

  const trimmedSummary = handoffSummary ? String(handoffSummary).trim() : null;

  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId },
  });

  if (!ticket) {
    const error = new Error("Ticket introuvable.");
    error.status = 404;
    throw error;
  }

  // Verify new agent belongs to workspace
  const newAgentMembership = await prisma.membership.findUnique({
    where: {
      userId_workspaceId: {
        userId: newAgentId,
        workspaceId,
      },
    },
    include: {
      user: { select: { firstName: true, lastName: true } },
    },
  });

  if (!newAgentMembership) {
    const error = new Error("Le nouvel agent n'appartient pas à cette entreprise.");
    error.status = 400;
    throw error;
  }

  if (newAgentMembership.status === "SUSPENDED" || newAgentMembership.status === "ARCHIVED") {
    const error = new Error("Impossible d'assigner le ticket à un collaborateur suspendu ou archivé.");
    error.status = 400;
    throw error;
  }

  const previousAgentId = ticket.assignedAgentId;

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.ticket.update({
      where: { id: ticketId },
      data: {
        assignedAgentId: newAgentId,
        status: ticket.status === "PENDING_ASSIGNMENT" ? "OPEN" : ticket.status,
      },
    });

    await tx.ticketAssignment.create({
      data: {
        ticketId,
        previousAgentId,
        newAgentId,
        assignedById: currentUserId,
        reason: trimmedReason,
        handoffSummary: trimmedSummary,
      },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId,
        authorId: currentUserId,
        type: "REASSIGNMENT",
        content: `Dossier transféré à ${newAgentMembership.user.firstName} ${newAgentMembership.user.lastName}. Motif : ${trimmedReason}${trimmedSummary ? ` — Contexte : ${trimmedSummary}` : ""}`,
        isPublic: false,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: currentUserId,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_REASSIGNED,
      entityType: "TICKET",
      entityId: ticketId,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { assignedAgentId: previousAgentId || null },
      newValue: { assignedAgentId: newAgentId },
      details: {
        reference: ticket.reference,
        newAgentName: `${newAgentMembership.user.firstName} ${newAgentMembership.user.lastName}`.trim(),
        reason: trimmedReason,
        handoffSummary: trimmedSummary,
      },
      triggerRelay: false,
    });

    const safeTarget = newAgentId ? String(newAgentId).replace(/[^a-z0-9]/g, "-") : "all";
    const deterministicJobId = `ticket-notif-${ticketId}-reassigned-${safeTarget}`;

    await createOutboxEvent(tx, {
      workspaceId,
      eventType: "TICKET_REASSIGNED",
      queueName: QUEUE_NAMES.TICKETS,
      jobName: TICKET_JOB_TYPES.NOTIFICATION,
      payload: {
        workspaceId,
        ticketId,
        eventType: "REASSIGNED",
        authorId: currentUserId,
        targetAgentId: newAgentId,
        content: `Dossier réaffecté: ${reason || "Réaffectation"}`,
      },
      jobId: deterministicJobId,
    });

    return updated;
  });

  triggerAuditRelayAsync(workspaceId);
  dispatchOutboxEvents().catch((e) => logger.warn(`[OutboxDispatcher] Déclenchement automatique différé: ${e.message}`));

  if (newAgentId && newAgentId !== currentUserId) {
    const actingUser = await prisma.user.findUnique({
      where: { id: currentUserId },
      select: { firstName: true, lastName: true },
    }).catch(() => null);
    const actorName = actingUser ? `${actingUser.firstName} ${actingUser.lastName}`.trim() : "Superviseur";
    notifyTicketEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.TICKET_REASSIGNED,
      ticket: result,
      actorUserId: currentUserId,
      actorName,
      targetUserId: newAgentId,
      reason: reason || null,
    }).catch(() => {});
  }

  dispatchMetricsRefreshJob({
    workspaceId,
    triggeredBy: "ticket_reassigned",
  }).catch((e) => console.warn("[Queue:Error]", e.message));

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  const newAgentFullName = `${newAgentMembership.user.firstName} ${newAgentMembership.user.lastName}`.trim();
  publishPulseTicketEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_REASSIGNED,
    ticketId: result.id,
    reference: result.reference,
    title: result.title,
    description: result.description,
    category: result.category,
    status: result.status,
    priority: result.priority,
    customerName: result.customerName,
    customerPhone: result.customerPhone,
    customerEmail: result.customerEmail,
    assignedAgentId: result.assignedAgentId,
    assignedAgentName: newAgentFullName,
    previousAgentId: previousAgentId || null,
    conversationId: result.conversationId,
    slaDueAt: result.slaDueAt ? result.slaDueAt.toISOString() : null,
    updatedAt: result.updatedAt?.toISOString() || new Date().toISOString(),
  }).catch(() => {});

  return result;
}

/**
 * Centralized multi-tenant & role-based conversation authorization check.
 * Enforces workspace membership, ownership, and ConversationShare access levels
 * (READ_ONLY vs CONTRIBUTE).
 */
export async function authorizeConversationAccess(
  workspaceId,
  conversationId,
  userId,
  userRole = null,
  { requireContribute = false, includeMessages = false } = {}
) {
  if (!workspaceId || !conversationId) {
    const error = new Error("Conversation introuvable.");
    error.status = 404;
    throw error;
  }

  if (!userId) {
    const error = new Error("Accès refusé à cette conversation.");
    error.status = 403;
    throw error;
  }

  const membership = await prisma.membership.findUnique({
    where: {
      userId_workspaceId: {
        userId,
        workspaceId,
      },
    },
    select: {
      role: true,
      status: true,
      delegatedPermissions: true,
    },
  });

  if (!membership || membership.status !== "ACTIVE") {
    const error = new Error("Accès refusé à cette conversation.");
    error.status = 403;
    throw error;
  }

  const effectiveRole = membership.role || userRole;

  const now = new Date();
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, workspaceId },
    include: {
      assignedAgent: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
      shares: {
        where: {
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        include: {
          agent: { select: { id: true, firstName: true, lastName: true, email: true } },
          sharedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      },
      tickets: {
        select: {
          id: true,
          reference: true,
          title: true,
          status: true,
          priority: true,
          handlingMode: true,
          customerEmail: true,
          resolutionSummary: true,
          publicTokenHash: true,
          metadata: true,
          assignedAgentId: true,
          recommendedEstablishmentId: true,
          selectedEstablishmentId: true,
        },
        orderBy: { createdAt: "desc" },
      },
      ...(includeMessages
        ? {
            messages: {
              orderBy: { createdAt: "asc" },
            },
            assignments: {
              include: {
                previousAgent: { select: { id: true, firstName: true, lastName: true } },
                newAgent: { select: { id: true, firstName: true, lastName: true } },
                assignedBy: { select: { id: true, firstName: true, lastName: true } },
              },
              orderBy: { createdAt: "desc" },
              take: 25,
            },
          }
        : {}),
    },
  });

  if (!conversation) {
    const error = new Error("Conversation introuvable.");
    error.status = 404;
    throw error;
  }

  const isSupervisorOrAbove = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(effectiveRole);
  const isAssigned = Boolean(conversation.assignedAgentId && conversation.assignedAgentId === userId);
  const shareRecord = (conversation.shares || []).find(
    (s) =>
      (s.agentId === userId || s.agent?.id === userId) &&
      (!s.expiresAt || new Date(s.expiresAt) > now)
  );
  const isProposedCandidate = isUserProposedForConversation(conversation, userId);
  const canReadAiSupervision =
    !isSupervisorOrAbove &&
    !isAssigned &&
    isConversationAiManaged(conversation) &&
    hasWorkspacePermission(membership, PERMISSIONS.AI_CONVERSATIONS_VIEW);

  const canRead =
    isSupervisorOrAbove || isAssigned || Boolean(shareRecord) || isProposedCandidate || canReadAiSupervision;
  if (!canRead) {
    const error = new Error("Accès refusé à cette conversation.");
    error.status = 403;
    throw error;
  }

  const canContribute =
    isSupervisorOrAbove || isAssigned || shareRecord?.accessLevel === "CONTRIBUTE";

  if (requireContribute && !canContribute) {
    const error = new Error(
      shareRecord?.accessLevel === "READ_ONLY" || isProposedCandidate || canReadAiSupervision
        ? "Action non autorisée. Votre accès sur cette conversation est en lecture seule."
        : "Vous n'avez pas l'autorisation de participer à cette conversation."
    );
    error.status = 403;
    throw error;
  }

  const myAccessLevel =
    isSupervisorOrAbove || isAssigned
      ? "CONTRIBUTE"
      : shareRecord?.accessLevel || (isProposedCandidate || canReadAiSupervision ? "READ_ONLY" : null);

  return {
    conversation,
    membership,
    effectiveRole,
    canRead,
    canContribute,
    isShared: !isSupervisorOrAbove && !isAssigned && Boolean(shareRecord),
    isProposedCandidate,
    canReadAiSupervision,
    myAccessLevel,
  };
}

/**
 * Get conversations scoped to role & supervision view ('mine' | 'shared' | 'unassigned' | 'all')
 */
export async function getMyConversations(workspaceId, userId, userRole, options = {}) {
  const { search = "", status, scope = "default", limit = 50, offset = 0 } = options;

  const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
  const parsedOffset = Math.max(parseInt(offset, 10) || 0, 0);

  const membership = userId
    ? await prisma.membership.findUnique({
        where: { userId_workspaceId: { userId, workspaceId } },
        select: { role: true, status: true, delegatedPermissions: true },
      })
    : null;

  if (!membership || membership.status !== "ACTIVE") {
    const error = new Error("Accès refusé à cet espace de travail.");
    error.status = 403;
    throw error;
  }

  const effectiveRole = membership.role || userRole;
  const isSupervisorOrAbove = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(effectiveRole);
  const hasAiViewPerm = hasWorkspacePermission(membership, PERMISSIONS.AI_CONVERSATIONS_VIEW);
  const wsAiConfig = await getWorkspaceAiAutomationConfig(workspaceId).catch(() => null);
  const workspaceAutonomyMode = wsAiConfig?.autonomyMode || "COPILOT";
  const now = new Date();

  const where = {
    workspaceId,
  };

  const pendingProposalForMeWhere = {
    AND: [
      { assignedAgentId: null },
      { aiSupervisionState: { path: ["handoff", "status"], equals: "PENDING" } },
      { aiSupervisionState: { path: ["handoff", "proposedAgentId"], equals: userId } },
    ],
  };

  const activeAiManagedWhere = {
    AND: [
      { assignedAgentId: null },
      { aiPaused: false },
      { status: { notIn: ["RESOLVED", "CLOSED"] } },
      {
        OR: [
          { aiAutoReplyCount: { gt: 0 } },
          { aiSupervisionState: { path: ["supervisionStatus"], equals: AI_SUPERVISION_STATES.AI_ACTIVE } },
        ],
      },
    ],
  };

  if (!isSupervisorOrAbove) {
    if (scope === "mine") {
      where.assignedAgentId = userId;
    } else if (scope === "shared") {
      where.shares = {
        some: {
          agentId: userId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      };
      where.NOT = { assignedAgentId: userId };
    } else if (scope === "ai") {
      // Agent AI supervision tab: pending handoff proposals addressed to them + read-only AI conversations if authorized
      where.OR = hasAiViewPerm
        ? [pendingProposalForMeWhere, activeAiManagedWhere]
        : [pendingProposalForMeWhere];
    } else {
      // Restrict agent strictly to assigned, active shares, or pending handoff proposals addressed to them
      where.OR = [
        { assignedAgentId: userId },
        {
          shares: {
            some: {
              agentId: userId,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
          },
        },
        pendingProposalForMeWhere,
      ];
    }
  } else {
    if (scope === "mine") {
      where.OR = [
        { assignedAgentId: userId },
        {
          shares: {
            some: {
              agentId: userId,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
          },
        },
      ];
    } else if (scope === "unassigned") {
      where.assignedAgentId = null;
    } else if (scope === "ai") {
      where.OR = [
        activeAiManagedWhere,
        { aiSupervisionState: { path: ["supervisionStatus"], equals: AI_SUPERVISION_STATES.HANDOFF_PROPOSED } },
        { aiSupervisionState: { path: ["supervisionStatus"], equals: AI_SUPERVISION_STATES.WAITING_ASSIGNMENT } },
        { AND: [{ aiPaused: true }, { assignedAgentId: null }] },
        { aiAutoReplyCount: { gt: 0 } },
      ];
    } else if (scope === "shared") {
      where.shares = {
        some: {
          agentId: userId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      };
    }
  }

  if (status) {
    where.status = status;
  }

  if (search.trim()) {
    const term = search.trim();
    const searchOr = [
      { customerName: { contains: term, mode: "insensitive" } },
      { customerPhone: { contains: term, mode: "insensitive" } },
      { customerEmail: { contains: term, mode: "insensitive" } },
      { tickets: { some: { reference: { contains: term, mode: "insensitive" } } } },
      { messages: { some: { content: { contains: term, mode: "insensitive" } } } },
    ];
    where.AND = [...(where.AND || []), { OR: searchOr }];
  }

  const [total, conversations] = await Promise.all([
    prisma.conversation.count({ where }),
    prisma.conversation.findMany({
      where,
      include: {
        assignedAgent: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        shares: {
          where: {
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { id: true, agentId: true, accessLevel: true, expiresAt: true },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { lastMessageAt: "desc" },
      skip: parsedOffset,
      take: parsedLimit,
    }),
  ]);

  const convIds = conversations.map((c) => c.id);
  const { unreadMap } = await computeConversationUnreadMapForUser(
    workspaceId,
    userId,
    effectiveRole,
    convIds
  );

  const sanitizedConversations = conversations.map((conv) => {
    const isAssigned = conv.assignedAgentId === userId;
    const share = (conv.shares || []).find((s) => s.agentId === userId);
    const isShared = !isSupervisorOrAbove && !isAssigned && Boolean(share);
    const isProposed = isUserProposedForConversation(conv, userId);
    const isAiRo = !isSupervisorOrAbove && !isAssigned && !share && (isProposed || (hasAiViewPerm && isConversationAiManaged(conv)));
    const myAccessLevel =
      isSupervisorOrAbove || isAssigned
        ? "CONTRIBUTE"
        : share?.accessLevel || (isAiRo ? "READ_ONLY" : null);
    const readInfo = unreadMap[conv.id];
    const aiSupervision = computeConversationSupervisionSnapshot(conv, {
      workspaceAutonomyMode,
      viewerUserId: userId,
      viewerRole: effectiveRole,
      viewerMembership: membership,
      myAccessLevel,
    });

    if (!conv.messages || conv.messages.length === 0) {
      return {
        ...conv,
        isShared,
        myAccessLevel,
        aiSupervision,
        unreadCount: readInfo?.unreadCount || 0,
        lastReadAt: readInfo?.lastReadAt || null,
      };
    }

    return {
      ...conv,
      isShared,
      myAccessLevel,
      aiSupervision,
      unreadCount: readInfo?.unreadCount || 0,
      lastReadAt: readInfo?.lastReadAt || null,
      messages: conv.messages.map((m) => {
        const parsed = parseMessageWithAttachments(m.content);
        return {
          ...m,
          content: parsed.content || (parsed.attachments.length > 0 ? `📎 ${parsed.attachments.length} pièce(s) jointe(s)` : ""),
        };
      }),
    };
  });

  return { total, conversations: sanitizedConversations, limit: parsedLimit, offset: parsedOffset };
}

/**
 * Get conversation details and message history (supports optional progressive pagination with limit & beforeId)
 */
export async function getConversationDetails(
  workspaceId,
  conversationId,
  userId,
  userRole,
  { limit = null, beforeId = null } = {}
) {
  const { conversation, membership, effectiveRole, isShared, myAccessLevel } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    userId,
    userRole,
    { requireContribute: false, includeMessages: !limit }
  );

  const buildAgentAttachmentUrl = (fileName) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/agent/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(fileName)}`;

  let rawMessages = conversation.messages || [];
  let hasMoreMessages = false;
  let totalMessagesCount = rawMessages.length;

  const parsedLimit = limit ? Math.min(Math.max(parseInt(limit, 10) || 50, 1), 150) : null;
  if (parsedLimit) {
    let beforeDate = null;
    if (beforeId) {
      const refMsg = await prisma.conversationMessage.findFirst({
        where: { id: String(beforeId), conversationId },
        select: { createdAt: true },
      });
      if (refMsg) beforeDate = refMsg.createdAt;
    }

    const [totalCnt, pageDesc] = await Promise.all([
      prisma.conversationMessage.count({ where: { conversationId } }),
      prisma.conversationMessage.findMany({
        where: {
          conversationId,
          ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: parsedLimit + 1,
      }),
    ]);

    totalMessagesCount = totalCnt;
    hasMoreMessages = pageDesc.length > parsedLimit;
    rawMessages = (hasMoreMessages ? pageDesc.slice(0, parsedLimit) : pageDesc).reverse();
  }

  const hydratedMessages = rawMessages.map((m) => {
    const parsed = parseMessageWithAttachments(m.content, buildAgentAttachmentUrl);
    return {
      ...m,
      content: parsed.content,
      attachments: parsed.attachments,
      replyTo: parsed.replyTo || null,
    };
  });

  const customerTyping = await getCustomerTypingState(conversationId).catch(() => ({ isTyping: false }));
  const wsAiConfig = await getWorkspaceAiAutomationConfig(workspaceId).catch(() => null);
  const aiSupervision = computeConversationSupervisionSnapshot(conversation, {
    workspaceAutonomyMode: wsAiConfig?.autonomyMode || "COPILOT",
    viewerUserId: userId,
    viewerRole: effectiveRole,
    viewerMembership: membership,
    myAccessLevel,
  });

  const enrichedTickets = await Promise.all(
    (conversation.tickets || []).map(async (t) => {
      const creds = await ensureTicketTrackingToken(t).catch(() => null);
      const meta = t.metadata && typeof t.metadata === "object" && !Array.isArray(t.metadata) ? t.metadata : {};
      const satisfaction =
        meta.satisfaction && Number(meta.satisfaction.score) >= 1
          ? {
              score: Number(meta.satisfaction.score),
              tags: Array.isArray(meta.satisfaction.tags) ? meta.satisfaction.tags : [],
              comment: meta.satisfaction.comment || null,
              submittedAt: meta.satisfaction.submittedAt || null,
            }
          : null;
      return {
        id: t.id,
        reference: t.reference,
        title: t.title,
        status: t.status,
        priority: t.priority,
        handlingMode: t.handlingMode || HANDLING_MODES.REMOTE,
        customerEmail: t.customerEmail || null,
        resolutionSummary: t.resolutionSummary || null,
        assignedAgentId: t.assignedAgentId || null,
        recommendedEstablishmentId: t.recommendedEstablishmentId || null,
        selectedEstablishmentId: t.selectedEstablishmentId || null,
        trackingPath: creds?.trackingPath || null,
        satisfaction,
      };
    })
  );

  return {
    ...conversation,
    tickets: enrichedTickets,
    isShared,
    myAccessLevel,
    aiSupervision,
    messages: hydratedMessages,
    hasMoreMessages,
    totalMessagesCount,
    customerTyping,
  };
}

/**
 * Send a message or internal note in a conversation (supports text, attachments and replyTo)
 */
export async function sendConversationMessage(
  workspaceId,
  conversationId,
  userId,
  { content = "", isInternalNote = false, attachments = [], replyTo = null },
  userRole = null
) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    userId,
    userRole,
    { requireContribute: true }
  );

  const cleanText = String(content || "").trim();
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  if (!cleanText && !hasAttachments) {
    const err = new Error("Le message doit contenir du texte ou au moins une pièce jointe.");
    err.status = 400;
    throw err;
  }

  let savedAttachments = [];
  if (hasAttachments) {
    savedAttachments = await savePublicChatAttachments(conversationId, attachments);
  }

  const encodedContent = encodeMessageWithAttachments(cleanText, savedAttachments, replyTo);

  const senderUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, lastName: true },
  });

  const senderName = senderUser ? `${senderUser.firstName} ${senderUser.lastName}` : "Agent";

  const message = await prisma.conversationMessage.create({
    data: {
      conversationId,
      senderId: userId,
      senderType: isInternalNote ? "INTERNAL_NOTE" : "AGENT_REPLY",
      senderName,
      content: encodedContent,
      isInternalNote: Boolean(isInternalNote),
    },
  });

  const shouldTriggerHumanTakeover = !isInternalNote && !conversation.aiPaused;
  const prevSupOnReply =
    conversation.aiSupervisionState && typeof conversation.aiSupervisionState === "object"
      ? conversation.aiSupervisionState
      : {};

  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      lastMessageAt: new Date(),
      status: isInternalNote ? conversation.status : "WAITING_CUSTOMER",
      ...(!isInternalNote
        ? {
            aiPaused: true,
            aiPausedReason: conversation.aiPausedReason || "HUMAN_TAKEOVER",
            aiSupervisionState: {
              ...prevSupOnReply,
              supervisionStatus: AI_SUPERVISION_STATES.HUMAN_ASSIGNED,
              humanTakeover: prevSupOnReply.humanTakeover || {
                byUserId: userId,
                byUserName: senderName,
                at: new Date().toISOString(),
                mode: "REPLY_TAKEOVER",
              },
            },
          }
        : {}),
    },
  });

  if (shouldTriggerHumanTakeover) {
    publishPulseEvent(workspaceId, {
      type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
      conversationId,
      assignedAgentId: conversation.assignedAgentId,
      aiPaused: true,
      aiPausedReason: "HUMAN_TAKEOVER",
      status: "WAITING_CUSTOMER",
    }).catch(() => {});
  }

  const buildAgentAttachmentUrl = (fileName) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/agent/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(fileName)}`;
  const parsedMsg = parseMessageWithAttachments(message.content, buildAgentAttachmentUrl);
  const previewText = parsedMsg.content || (parsedMsg.attachments.length > 0 ? `📎 ${parsedMsg.attachments.length} pièce(s) jointe(s)` : "");

  await setAgentTyping({ conversationId, userId, isTyping: false }).catch(() => {});

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId,
    actorType: "HUMAN",
    category: "CONVERSATION",
    action: isInternalNote
      ? AUDIT_ACTIONS.CONVERSATION_INTERNAL_NOTE_ADDED
      : AUDIT_ACTIONS.CONVERSATION_REPLY_SENT,
    entityType: "CONVERSATION",
    entityId: conversationId,
    severity: "INFO",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    previousValue: isInternalNote ? null : { status: conversation.status },
    newValue: isInternalNote ? null : { status: "WAITING_CUSTOMER" },
    details: {
      messageId: message.id,
      senderType: message.senderType,
      customerName: conversation.customerName,
      attachmentCount: savedAttachments.length,
    },
  });

  // Diffuser l'événement en temps réel sur Pulse
  publishPulseMessageEvent(workspaceId, {
    conversationId,
    messageId: message.id,
    senderType: message.senderType,
    senderName: message.senderName,
    content: previewText,
    isInternalNote: message.isInternalNote,
    assignedAgentId: conversation.assignedAgentId,
    customerName: conversation.customerName,
    category: conversation.category || "Général",
  }).catch((e) => logger.warn(`[Pulse] Échec diffusion message: ${e.message}`));

  // Marquer automatiquement comme lue pour l'expéditeur (ses propres messages ne sont jamais non lus)
  markConversationReadForUser(workspaceId, userId, effectiveRole, conversationId, {
    lastReadMessageId: message.id,
  }).catch(() => {});

  // Si note interne, notifier les autres participants autorisés (jamais l'auteur lui-même)
  if (isInternalNote) {
    notifyConversationEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.CONVERSATION_MESSAGE,
      conversation,
      actorUserId: userId,
      actorName: message.senderName,
      preview: previewText,
      messageId: message.id,
      isInternalNote: true,
    }).catch(() => {});
  }

  if (!isInternalNote) {
    publishPublicChatEvent(conversationId, {
      type: "TYPING",
      isEnterpriseTyping: false,
      typingAgentName: null,
    }).catch(() => {});

    const publicSenderName =
      message.senderType === "AI"
        ? "Assistant"
        : message.senderType === "SYSTEM"
        ? "Système"
        : "Conseiller";

    publishPublicChatEvent(conversationId, {
      type: "MESSAGE_CREATED",
      messageId: message.id,
      senderType: message.senderType,
      senderName: publicSenderName,
      content: parsedMsg.content,
      replyTo: parsedMsg.replyTo || null,
      attachments: parsedMsg.attachments.map((a) => ({
        id: a.id,
        name: a.name,
        size: a.size,
        type: a.type,
        isImage: a.isImage,
        fileName: a.fileName,
      })),
      createdAt: message.createdAt,
    }).catch(() => {});

    dispatchCustomerReplyAlertJob({
      workspaceId,
      conversationId,
      messageId: message.id,
      senderName: message.senderName,
      contentPreview: previewText,
    }).catch(() => {});
  }

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  return {
    ...message,
    content: parsedMsg.content,
    attachments: parsedMsg.attachments,
    replyTo: parsedMsg.replyTo || null,
    aiPaused: !isInternalNote ? true : Boolean(conversation.aiPaused),
  };
}

/**
 * Pause or resume Controlled Automation AI on a specific conversation thread.
 * Resuming resets consecutive turn & diagnostic counters so the assistant starts cleanly.
 */
export async function toggleConversationAiPause(
  workspaceId,
  conversationId,
  userId,
  userRole,
  { paused }
) {
  const { conversation } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    userId,
    userRole,
    { requireContribute: true }
  );

  const nextPaused = Boolean(paused);
  const nextReason = nextPaused ? "MANUAL_PAUSE" : null;

  const prevSup =
    conversation.aiSupervisionState && typeof conversation.aiSupervisionState === "object"
      ? conversation.aiSupervisionState
      : {};
  const nextSupOnPause = {
    ...prevSup,
    supervisionStatus: nextPaused
      ? conversation.assignedAgentId
        ? AI_SUPERVISION_STATES.HUMAN_ASSIGNED
        : AI_SUPERVISION_STATES.AI_PAUSED
      : conversation.assignedAgentId
        ? AI_SUPERVISION_STATES.HUMAN_ASSIGNED
        : AI_SUPERVISION_STATES.AI_ACTIVE,
  };

  const updated = await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      aiPaused: nextPaused,
      aiPausedReason: nextReason,
      aiSupervisionState: nextSupOnPause,
      ...(nextPaused
        ? {}
        : { aiAutoReplyCount: 0, aiClarificationCount: 0, aiDiagnosticSent: false }),
    },
    select: {
      id: true,
      workspaceId: true,
      assignedAgentId: true,
      status: true,
      aiPaused: true,
      aiPausedReason: true,
      aiAutoReplyCount: true,
      aiDiagnosticSent: true,
      aiSupervisionState: true,
    },
  });

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId,
    actorType: "HUMAN",
    category: "CONVERSATION",
    action: AUDIT_ACTIONS.COPILOT_AI_PAUSED_TOGGLED,
    entityType: "CONVERSATION",
    entityId: conversationId,
    severity: "INFO",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    previousValue: { aiPaused: Boolean(conversation.aiPaused) },
    newValue: { aiPaused: nextPaused, aiPausedReason: nextReason },
    details: { customerName: conversation.customerName },
  }).catch(() => {});

  publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
    conversationId,
    assignedAgentId: updated.assignedAgentId,
    aiPaused: updated.aiPaused,
    aiPausedReason: updated.aiPausedReason,
    status: updated.status,
  }).catch(() => {});

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  return updated;
}

/**
 * Émet un indicateur éphémère de saisie agent (jamais consigné en DB / AuditLog).
 */
export async function emitAgentConversationTyping(
  workspaceId,
  conversationId,
  userId,
  userRole,
  { isTyping = false }
) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    userId,
    userRole,
    { requireContribute: true, includeMessages: false }
  );

  const actor = await prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, lastName: true },
  });
  const agentName = actor ? `${actor.firstName || ""} ${actor.lastName || ""}`.trim() || "Conseiller SAV" : "Conseiller SAV";

  await setAgentTyping({
    conversationId,
    userId,
    agentName,
    isTyping: Boolean(isTyping),
  });

  await Promise.all([
    publishPublicChatEvent(conversationId, {
      type: "TYPING",
      isEnterpriseTyping: Boolean(isTyping),
      typingAgentName: Boolean(isTyping) ? "Un conseiller" : null,
    }),
    publishPulseTypingEvent(workspaceId, {
      conversationId,
      actorType: "AGENT",
      actorId: userId,
      actorName: agentName,
      isTyping: Boolean(isTyping),
      assignedAgentId: conversation.assignedAgentId,
    }),
  ]);

  return { ok: true, isTyping: Boolean(isTyping) };
}

/**
 * Enregistre un véritable message client entrant dans une conversation et diffuse le Pulse
 */
export async function createCustomerMessage(
  workspaceId,
  conversationId,
  { content, customerName },
  userId = null,
  userRole = null
) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    userId,
    userRole,
    { requireContribute: true }
  );

  const name = customerName || conversation.customerName || "Client";

  const message = await prisma.conversationMessage.create({
    data: {
      conversationId,
      senderType: "CUSTOMER",
      senderName: name,
      content: content.trim(),
      isInternalNote: false,
    },
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      lastMessageAt: new Date(),
      status: "ACTIVE",
    },
  });

  if (conversation.status === "RESOLVED" || conversation.status === "CLOSED") {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId: null,
      actorType: "SYSTEM",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.CONVERSATION_STATUS_CHANGED,
      entityType: "CONVERSATION",
      entityId: conversationId,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "CUSTOMER_MESSAGE",
      previousValue: { status: conversation.status },
      newValue: { status: "ACTIVE" },
      details: { customerName: name, reason: "CUSTOMER_REOPENED" },
    });
  }

  publishPulseMessageEvent(workspaceId, {
    conversationId,
    messageId: message.id,
    senderType: "CUSTOMER",
    senderName: name,
    content: message.content,
    isInternalNote: false,
    assignedAgentId: conversation.assignedAgentId,
    customerName: name,
    category: conversation.category || "Général",
  }).catch((e) => logger.warn(`[Pulse] Échec diffusion message client: ${e.message}`));

  notifyConversationEvent(workspaceId, {
    eventType: NOTIFICATION_TYPES.CONVERSATION_MESSAGE,
    conversation,
    actorName: name,
    preview: message.content,
    messageId: message.id,
  }).catch(() => {});

  dispatchAgentMessageAlertJob({
    workspaceId,
    conversationId,
    messageId: message.id,
    customerName: name,
    assignedAgentId: conversation.assignedAgentId,
    contentPreview: message.content,
    isNewConversation: false,
  }).catch(() => {});

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  return message;
}

/**
 * Crée une nouvelle conversation interne/portail via le moteur d'attribution centralisé
 */
export async function createAgentConversation(workspaceId, userId, conversationData = {}, userRole = null) {
  const {
    customerName,
    customerPhone,
    customerEmail,
    category = "Assistance SAV",
    priority = "MEDIUM",
    initialMessage,
    assignedAgentId,
    autoAssign = true,
  } = conversationData;

  if (!customerName || !customerName.trim()) {
    const error = new Error("Le nom du client est obligatoire.");
    error.status = 400;
    throw error;
  }

  let validatedTargetId;
  if (assignedAgentId !== undefined) {
    if (assignedAgentId === null || assignedAgentId === "") {
      validatedTargetId = null;
    } else {
      const targetMembership = await prisma.membership.findUnique({
        where: { userId_workspaceId: { userId: assignedAgentId, workspaceId } },
        select: { status: true },
      });
      if (!targetMembership || targetMembership.status !== "ACTIVE") {
        const error = new Error("L'agent sélectionné n'est pas actif dans cet espace de travail.");
        error.status = 400;
        throw error;
      }
      validatedTargetId = assignedAgentId;
    }
  }

  const { conversation, assignResult } = await runWithWorkspaceAssignmentLock(workspaceId, null, async (tx) => {
    const created = await tx.conversation.create({
      data: {
        workspaceId,
        assignedAgentId: validatedTargetId !== undefined ? validatedTargetId : null,
        customerName: customerName.trim(),
        customerPhone: customerPhone ? customerPhone.trim() : null,
        customerEmail: customerEmail ? customerEmail.trim() : null,
        category: category.trim(),
        priority,
        status: "ACTIVE",
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.CONVERSATION_CREATED,
      entityType: "CONVERSATION",
      entityId: created.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      newValue: { status: "ACTIVE", channel: "PORTAL" },
      details: {
        customerName: created.customerName,
        category: created.category,
        priority,
      },
      triggerRelay: false,
    });

    if (initialMessage && initialMessage.trim()) {
      await tx.conversationMessage.create({
        data: {
          conversationId: created.id,
          senderType: "CUSTOMER",
          senderName: customerName.trim(),
          content: initialMessage.trim(),
        },
      });
    }

    let assignRes = { assigned: Boolean(validatedTargetId), agentId: validatedTargetId || null, reason: "EXPLICIT" };

    if (validatedTargetId !== undefined && validatedTargetId) {
      await tx.conversationAssignment.create({
        data: {
          conversationId: created.id,
          previousAgentId: null,
          newAgentId: validatedTargetId,
          assignedById: userId,
          reason: "Attribution manuelle à la création",
        },
      });
      await tx.agentProfile.updateMany({
        where: { workspaceId, userId: validatedTargetId },
        data: { lastAssignedAt: new Date() },
      });
      await recordWorkspaceActivitySafe(tx, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.CONVERSATION_ASSIGNED,
        entityType: "CONVERSATION",
        entityId: created.id,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "MANUAL_CREATION",
        previousValue: { assignedAgentId: null },
        newValue: { assignedAgentId: validatedTargetId },
        details: { customerName: created.customerName },
        triggerRelay: false,
      });
    } else if (validatedTargetId === undefined && autoAssign !== false) {
      assignRes = await assignConversation({
        conversationId: created.id,
        workspaceId,
        category: created.category,
        reason: "AUTO_AGENT_CONVERSATION",
        assignedById: userId,
        tx,
      });
      created.assignedAgentId = assignRes.agentId || null;
    }

    const hydrated = await tx.conversation.findUnique({
      where: { id: created.id },
      include: {
        assignedAgent: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });

    return { conversation: hydrated, assignResult: assignRes };
  });

  triggerAuditRelayAsync(workspaceId);

  publishPulseConversationEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_CREATED,
    conversationId: conversation.id,
    customerName: conversation.customerName,
    customerPhone: conversation.customerPhone,
    status: conversation.status,
    priority: conversation.priority,
    category: conversation.category,
    assignedAgentId: conversation.assignedAgentId,
    assignedAgentName: assignResult?.agentName || null,
  }).catch((e) => logger.warn(`[Pulse] Échec diffusion nouvelle conversation: ${e.message}`));

  if (conversation.assignedAgentId) {
    publishPulseEventSafe(workspaceId, {
      type: PULSE_EVENT_TYPES.CONVERSATION_ASSIGNED,
      conversationId: conversation.id,
      customerName: conversation.customerName,
      category: conversation.category,
      assignedAgentId: conversation.assignedAgentId,
      assignedAgentName: assignResult?.agentName || null,
      status: conversation.status,
    });
    if (conversation.assignedAgentId !== userId) {
      dispatchConversationCollaborationAlertJob({
        workspaceId,
        conversationId: conversation.id,
        eventType: "CONVERSATION_ASSIGNED",
        targetUserIds: [conversation.assignedAgentId],
        customerName: conversation.customerName,
      }).catch(() => {});
    }
  } else {
    publishPulseEventSafe(workspaceId, {
      type: PULSE_EVENT_TYPES.CONVERSATION_UNASSIGNED,
      conversationId: conversation.id,
      customerName: conversation.customerName,
      category: conversation.category,
      assignedAgentId: null,
      reason: assignResult?.reason || "NO_ONLINE_AVAILABLE_AGENTS",
      status: conversation.status,
    });
    notifySupervisorsOfUnassigned(workspaceId, conversation.id, conversation.customerName).catch(() => {});
  }

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  return conversation;
}

async function publishPulseEventSafe(workspaceId, payload) {
  try {
    const { publishPulseEvent } = await import("./pulseEventService.js");
    await publishPulseEvent(workspaceId, payload);
  } catch (e) {
    logger.warn(`[Pulse] Échec diffusion événement ${payload?.type}: ${e.message}`);
  }
}

async function notifySupervisorsOfUnassigned(workspaceId, conversationId, customerName) {
  const supervisors = await prisma.membership.findMany({
    where: { workspaceId, status: "ACTIVE", role: { in: [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER] } },
    select: { userId: true },
    take: 15,
  });
  if (supervisors.length === 0) return;
  await dispatchConversationCollaborationAlertJob({
    workspaceId,
    conversationId,
    eventType: "CONVERSATION_UNASSIGNED",
    targetUserIds: supervisors.map((s) => s.userId),
    customerName,
  });
}

/**
 * Réexamine la file non attribuée et diffuse Pulse + notifications aux nouveaux responsables.
 */
export async function triggerWorkspaceQueueRebalance(workspaceId) {
  if (!workspaceId) return { assignedItems: [] };
  const { assignedItems } = await rebalanceUnassignedConversations({ workspaceId, maxToAssign: 10 });
  if (assignedItems.length > 0) {
    invalidateWorkspaceDataCache(workspaceId).catch(() => {});
    for (const item of assignedItems) {
      publishPulseEventSafe(workspaceId, {
        type: PULSE_EVENT_TYPES.CONVERSATION_ASSIGNED,
        conversationId: item.conversationId,
        customerName: item.customerName,
        category: item.category,
        priority: item.priority,
        status: item.status,
        assignedAgentId: item.assignedAgentId,
        assignedAgentName: item.assignedAgentName,
        isRebalanced: true,
      });
      dispatchConversationCollaborationAlertJob({
        workspaceId,
        conversationId: item.conversationId,
        eventType: "CONVERSATION_ASSIGNED",
        targetUserIds: [item.assignedAgentId],
        customerName: item.customerName,
        reason: "Conversation en file d'attente attribuée dès votre retour en disponibilité.",
      }).catch(() => {});
    }
  }
  return { assignedItems };
}

/**
 * Crée un ticket depuis une conversation (avec héritage par défaut du responsable)
 * ou relie un ticket existant de la même entreprise à cette conversation.
 */
export async function linkTicketToConversation(workspaceId, conversationId, userId, userRole, payload = {}) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    userId,
    userRole,
    { requireContribute: true }
  );

  if (payload.ticketId) {
    const existingTicket = await prisma.ticket.findFirst({
      where: { id: payload.ticketId, workspaceId },
    });
    if (!existingTicket) {
      const error = new Error("Ticket introuvable dans cet espace de travail.");
      error.status = 404;
      throw error;
    }
    const updated = await prisma.ticket.update({
      where: { id: existingTicket.id },
      data: { conversationId: conversation.id },
      include: {
        assignedAgent: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_CONVERSATION_LINKED,
      entityType: "TICKET",
      entityId: existingTicket.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { conversationId: existingTicket.conversationId || null },
      newValue: { conversationId: conversation.id },
      details: {
        reference: existingTicket.reference,
        conversationId: conversation.id,
      },
    });
    invalidateWorkspaceDataCache(workspaceId).catch(() => {});
    const linkedAgentName = updated.assignedAgent
      ? [updated.assignedAgent.firstName, updated.assignedAgent.lastName].filter(Boolean).join(" ").trim()
      : null;
    publishPulseTicketEvent(workspaceId, {
      type: PULSE_EVENT_TYPES.TICKET_UPDATED,
      ticketId: updated.id,
      reference: updated.reference,
      title: updated.title,
      status: updated.status,
      priority: updated.priority,
      customerName: updated.customerName,
      assignedAgentId: updated.assignedAgentId,
      assignedAgentName: linkedAgentName,
      conversationId: updated.conversationId,
      updatedAt: updated.updatedAt?.toISOString() || new Date().toISOString(),
    }).catch(() => {});
    publishPublicChatEvent(conversation.id, {
      type: "TICKET_LINKED",
      conversationId: conversation.id,
      reference: updated.reference,
      title: updated.title,
      status: updated.status,
    }).catch(() => {});
    return updated;
  }

  if (!payload.title || !String(payload.title).trim()) {
    const error = new Error("Le titre du ticket est obligatoire.");
    error.status = 400;
    throw error;
  }

  const rawPayloadEmail = typeof payload.customerEmail === "string" ? payload.customerEmail.trim() : "";
  const resolvedCustomerEmail = rawPayloadEmail || conversation.customerEmail || null;
  const rawPayloadPhone = typeof payload.customerPhone === "string" ? payload.customerPhone.trim() : "";
  const resolvedCustomerPhone = rawPayloadPhone || conversation.customerPhone || null;

  // Sync newly provided email/phone back to the conversation if missing so future notifications reach the customer
  if (
    (rawPayloadEmail && !conversation.customerEmail) ||
    (rawPayloadPhone && !conversation.customerPhone)
  ) {
    await prisma.conversation
      .update({
        where: { id: conversation.id },
        data: {
          ...(rawPayloadEmail && !conversation.customerEmail ? { customerEmail: rawPayloadEmail } : {}),
          ...(rawPayloadPhone && !conversation.customerPhone ? { customerPhone: rawPayloadPhone } : {}),
        },
      })
      .catch(() => {});
  }

  return createTicket(
    workspaceId,
    userId,
    {
      title: String(payload.title).trim(),
      description: payload.description,
      category: payload.category || conversation.category || "Général",
      priority: payload.priority || conversation.priority || "MEDIUM",
      customerName: conversation.customerName,
      customerPhone: resolvedCustomerPhone,
      customerEmail: resolvedCustomerEmail,
      conversationId: conversation.id,
      assignedAgentId: payload.assignedAgentId,
      autoAssign: payload.autoAssign,
      handlingMode: payload.handlingMode,
      sourceOrigin: payload.sourceOrigin || "CONVERSATION",
      recommendedEstablishmentId: payload.recommendedEstablishmentId,
      selectedEstablishmentId: payload.selectedEstablishmentId,
    },
    userRole
  );
}

/**
 * Réattribue une conversation à un autre membre actif (ou à la file non attribuée si newAgentId = null)
 * sans jamais modifier le responsable des tickets déjà liés.
 */
export async function reassignConversation(
  workspaceId,
  conversationId,
  actingUserId,
  userRole,
  { newAgentId = null, reason = "" }
) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    actingUserId,
    userRole,
    { requireContribute: false }
  );

  if (!hasPermission(effectiveRole, PERMISSIONS.CONVERSATIONS_REASSIGN)) {
    const error = new Error("Seul un responsable autorisé (OWNER, ADMIN ou MANAGER) peut réattribuer une conversation.");
    error.status = 403;
    throw error;
  }

  let targetMember = null;
  if (newAgentId) {
    targetMember = await prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: newAgentId, workspaceId } },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });
    if (!targetMember) {
      const error = new Error("Le collaborateur cible n'appartient pas à cette entreprise.");
      error.status = 400;
      throw error;
    }
    if (targetMember.status !== "ACTIVE") {
      const error = new Error("Impossible d'attribuer la conversation à un collaborateur suspendu ou archivé.");
      error.status = 400;
      throw error;
    }
  }

  const previousAgentId = conversation.assignedAgentId || null;
  const cleanTargetId = newAgentId || null;

  const [actingUser, updated] = await Promise.all([
    prisma.user.findUnique({
      where: { id: actingUserId },
      select: { firstName: true, lastName: true },
    }),
    runWithWorkspaceAssignmentLock(workspaceId, null, async (tx) => {
      const upd = await tx.conversation.update({
        where: { id: conversation.id },
        data: { assignedAgentId: cleanTargetId },
        include: {
          assignedAgent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });

      if (cleanTargetId) {
        await tx.agentProfile.updateMany({
          where: { workspaceId, userId: cleanTargetId },
          data: { lastAssignedAt: new Date() },
        });
      }

      await tx.conversationAssignment.create({
        data: {
          conversationId: conversation.id,
          previousAgentId,
          newAgentId: cleanTargetId,
          assignedById: actingUserId,
          reason: reason?.trim() || (cleanTargetId ? "Réattribution manuelle" : "Remise en file d'attente"),
        },
      });

      await recordWorkspaceActivitySafe(tx, {
        workspaceId,
        userId: actingUserId,
        actorType: "HUMAN",
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.CONVERSATION_REASSIGNED,
        entityType: "CONVERSATION",
        entityId: conversation.id,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        previousValue: { assignedAgentId: previousAgentId },
        newValue: { assignedAgentId: cleanTargetId },
        details: {
          customerName: conversation.customerName,
          reason: reason?.trim() || null,
        },
        triggerRelay: false,
      });

      return upd;
    }),
  ]);

  triggerAuditRelayAsync(workspaceId);

  const actorName = actingUser ? `${actingUser.firstName} ${actingUser.lastName}`.trim() : "Superviseur";
  const newAgentName = updated.assignedAgent
    ? `${updated.assignedAgent.firstName} ${updated.assignedAgent.lastName}`.trim()
    : null;

  publishPulseEventSafe(workspaceId, {
    type: cleanTargetId ? PULSE_EVENT_TYPES.CONVERSATION_REASSIGNED : PULSE_EVENT_TYPES.CONVERSATION_UNASSIGNED,
    conversationId: conversation.id,
    customerName: conversation.customerName,
    category: conversation.category,
    status: updated.status,
    previousAgentId,
    assignedAgentId: cleanTargetId,
    assignedAgentName: newAgentName,
    assignedById: actingUserId,
    reason: reason?.trim() || null,
  });

  if (cleanTargetId && cleanTargetId !== actingUserId) {
    notifyConversationEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.CONVERSATION_REASSIGNED,
      conversation: updated,
      actorUserId: actingUserId,
      actorName,
      targetUserIds: [cleanTargetId],
      reason: reason?.trim() || null,
      assignedAgentName: newAgentName,
    }).catch(() => {});

    dispatchConversationCollaborationAlertJob({
      workspaceId,
      conversationId: conversation.id,
      eventType: "CONVERSATION_REASSIGNED",
      targetUserIds: [cleanTargetId],
      actorName,
      customerName: conversation.customerName,
      reason: reason?.trim() || "",
    }).catch(() => {});
  } else if (!cleanTargetId) {
    notifyConversationEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.CONVERSATION_UNASSIGNED,
      conversation: updated,
      actorUserId: actingUserId,
      actorName,
      reason: reason?.trim() || null,
    }).catch(() => {});
  }

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});
  return updated;
}

export async function getConversationAssignments(workspaceId, conversationId, userId, userRole) {
  await authorizeConversationAccess(workspaceId, conversationId, userId, userRole, { requireContribute: false });
  return prisma.conversationAssignment.findMany({
    where: { conversationId },
    include: {
      previousAgent: { select: { id: true, firstName: true, lastName: true, email: true } },
      newAgent: { select: { id: true, firstName: true, lastName: true, email: true } },
      assignedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function listConversationShares(workspaceId, conversationId, userId, userRole) {
  await authorizeConversationAccess(workspaceId, conversationId, userId, userRole, { requireContribute: false });
  const now = new Date();
  return prisma.conversationShare.findMany({
    where: {
      conversationId,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    include: {
      agent: { select: { id: true, firstName: true, lastName: true, email: true } },
      sharedBy: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Partage explicitement une conversation (READ_ONLY ou CONTRIBUTE) sans modifier assignedAgentId.
 */
export async function shareConversation(
  workspaceId,
  conversationId,
  actingUserId,
  userRole,
  { targetAgentId, accessLevel = "READ_ONLY", expiresAt = null }
) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    actingUserId,
    userRole,
    { requireContribute: false }
  );

  const isSupervisorOrAbove = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(effectiveRole);
  const isOwnerAgent = conversation.assignedAgentId === actingUserId;
  if (!isSupervisorOrAbove && !isOwnerAgent) {
    const error = new Error("Seul le responsable de la conversation ou un superviseur peut la partager.");
    error.status = 403;
    throw error;
  }

  if (!["READ_ONLY", "CONTRIBUTE"].includes(accessLevel)) {
    const error = new Error("Niveau d'accès invalide (READ_ONLY ou CONTRIBUTE attendu).");
    error.status = 400;
    throw error;
  }

  const targetMembership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId: targetAgentId, workspaceId } },
    include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
  });
  if (!targetMembership || targetMembership.status !== "ACTIVE") {
    const error = new Error("Impossible de partager avec un collaborateur absent, suspendu ou archivé.");
    error.status = 400;
    throw error;
  }

  const share = await prisma.conversationShare.upsert({
    where: { conversationId_agentId: { conversationId: conversation.id, agentId: targetAgentId } },
    create: {
      conversationId: conversation.id,
      agentId: targetAgentId,
      sharedById: actingUserId,
      accessLevel,
      expiresAt: expiresAt ? new Date(expiresAt) : null,
    },
    update: {
      accessLevel,
      sharedById: actingUserId,
      expiresAt: expiresAt ? new Date(expiresAt) : null,
    },
    include: {
      agent: { select: { id: true, firstName: true, lastName: true, email: true } },
      sharedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  publishPulseEventSafe(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_SHARED,
    conversationId: conversation.id,
    customerName: conversation.customerName,
    assignedAgentId: conversation.assignedAgentId,
    targetAgentId,
    accessLevel,
  });

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId: actingUserId,
    actorType: "HUMAN",
    category: "CONVERSATION",
    action: AUDIT_ACTIONS.CONVERSATION_SHARED,
    entityType: "CONVERSATION",
    entityId: conversation.id,
    severity: "INFO",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    newValue: { targetAgentId, accessLevel, expiresAt: expiresAt || null },
    details: {
      customerName: conversation.customerName,
      targetAgentName: `${targetMembership.user.firstName} ${targetMembership.user.lastName}`.trim(),
    },
  });

  if (targetAgentId !== actingUserId) {
    const actorName = share.sharedBy ? `${share.sharedBy.firstName} ${share.sharedBy.lastName}`.trim() : "Un collègue";
    notifyConversationEvent(workspaceId, {
      eventType: NOTIFICATION_TYPES.CONVERSATION_SHARED,
      conversation,
      actorUserId: actingUserId,
      actorName,
      targetUserIds: [targetAgentId],
      accessLevel,
    }).catch(() => {});

    dispatchConversationCollaborationAlertJob({
      workspaceId,
      conversationId: conversation.id,
      eventType: "CONVERSATION_SHARED",
      targetUserIds: [targetAgentId],
      actorName,
      customerName: conversation.customerName,
      reason: accessLevel === "CONTRIBUTE" ? "Accès en contribution accordé" : "Accès en lecture seule accordé",
    }).catch(() => {});
  }

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});
  return share;
}

export async function revokeConversationShare(workspaceId, conversationId, actingUserId, userRole, targetAgentId) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    actingUserId,
    userRole,
    { requireContribute: false }
  );

  const isSupervisorOrAbove = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(effectiveRole);
  const isOwnerAgent = conversation.assignedAgentId === actingUserId;
  if (!isSupervisorOrAbove && !isOwnerAgent && targetAgentId !== actingUserId) {
    const error = new Error("Permissions insuffisantes pour révoquer ce partage.");
    error.status = 403;
    throw error;
  }

  const delRes = await prisma.conversationShare.deleteMany({
    where: { conversationId: conversation.id, agentId: targetAgentId },
  });

  if (delRes.count > 0) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId: actingUserId,
      actorType: "HUMAN",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.CONVERSATION_SHARE_REVOKED,
      entityType: "CONVERSATION",
      entityId: conversation.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { targetAgentId },
      details: { customerName: conversation.customerName, targetAgentId },
    });

    if (targetAgentId && targetAgentId !== actingUserId) {
      const actor = await prisma.user.findUnique({
        where: { id: actingUserId },
        select: { firstName: true, lastName: true },
      }).catch(() => null);
      const actorName = actor ? `${actor.firstName} ${actor.lastName}`.trim() : "Un superviseur";
      notifyConversationEvent(workspaceId, {
        eventType: NOTIFICATION_TYPES.CONVERSATION_SHARE_REVOKED,
        conversation,
        actorUserId: actingUserId,
        actorName,
        targetUserIds: [targetAgentId],
      }).catch(() => {});
    }
  }

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});
  return { revoked: true };
}

/**
 * Demande d'assistance / escalade sans modifier le responsable principal.
 */
export async function requestConversationAssistance(
  workspaceId,
  conversationId,
  actingUserId,
  userRole,
  { message = "" } = {}
) {
  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    actingUserId,
    userRole,
    { requireContribute: true }
  );

  const requester = await prisma.user.findUnique({
    where: { id: actingUserId },
    select: { firstName: true, lastName: true },
  });
  const requesterName = requester ? `${requester.firstName} ${requester.lastName}`.trim() : "Conseiller";
  const noteContent = message?.trim()
    ? `[Demande d'assistance] ${message.trim()}`
    : "[Demande d'assistance] Intervention demandée auprès de la supervision.";

  const note = await prisma.conversationMessage.create({
    data: {
      conversationId: conversation.id,
      senderId: actingUserId,
      senderType: "INTERNAL_NOTE",
      senderName: requesterName,
      content: noteContent,
      isInternalNote: true,
    },
  });

  publishPulseEventSafe(workspaceId, {
    type: PULSE_EVENT_TYPES.HELP_REQUESTED,
    conversationId: conversation.id,
    messageId: note.id,
    customerName: conversation.customerName,
    assignedAgentId: conversation.assignedAgentId,
    requestedById: actingUserId,
    requestedByName: requesterName,
    contentPreview: noteContent,
  });

  notifyConversationEvent(workspaceId, {
    eventType: NOTIFICATION_TYPES.CONVERSATION_HELP_REQUESTED,
    conversation,
    actorUserId: actingUserId,
    actorName: requesterName,
    preview: message?.trim() || "Intervention demandée auprès de la supervision.",
    messageId: note.id,
  }).catch(() => {});

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId: actingUserId,
    actorType: "HUMAN",
    category: "CONVERSATION",
    action: AUDIT_ACTIONS.CONVERSATION_HELP_REQUESTED,
    entityType: "CONVERSATION",
    entityId: conversation.id,
    severity: "WARNING",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    details: {
      customerName: conversation.customerName,
      assignedAgentId: conversation.assignedAgentId || null,
      requestedByName: requesterName,
    },
  });

  const supervisors = await prisma.membership.findMany({
    where: {
      workspaceId,
      status: "ACTIVE",
      role: { in: [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER] },
      userId: { not: actingUserId },
    },
    select: { userId: true },
    take: 15,
  });

  if (supervisors.length > 0) {
    dispatchConversationCollaborationAlertJob({
      workspaceId,
      conversationId: conversation.id,
      eventType: "HELP_REQUESTED",
      targetUserIds: supervisors.map((s) => s.userId),
      actorName: requesterName,
      customerName: conversation.customerName,
      reason: message?.trim() || "Intervention demandée",
    }).catch(() => {});
  }

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});
  return { note, conversationId: conversation.id, assignedAgentId: conversation.assignedAgentId };
}

/**
 * Met à jour le statut d'une conversation (ACTIVE, WAITING_CUSTOMER, RESOLVED, CLOSED).
 * Lorsqu'une conversation est clôturée/résolue, déclenche le rééquilibrage de la file d'attente.
 */
export async function updateConversationStatus(workspaceId, conversationId, actingUserId, userRole, status) {
  if (!["ACTIVE", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"].includes(status)) {
    const error = new Error("Statut de conversation invalide.");
    error.status = 400;
    throw error;
  }

  const { conversation, effectiveRole } = await authorizeConversationAccess(
    workspaceId,
    conversationId,
    actingUserId,
    userRole,
    { requireContribute: true }
  );

  const updated = await prisma.conversation.update({
    where: { id: conversation.id },
    data: { status },
  });

  if (status !== conversation.status) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId: actingUserId,
      actorType: "HUMAN",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.CONVERSATION_STATUS_CHANGED,
      entityType: "CONVERSATION",
      entityId: conversation.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { status: conversation.status },
      newValue: { status },
      details: { customerName: conversation.customerName },
    });
  }

  publishPulseEventSafe(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
    conversationId: updated.id,
    customerName: updated.customerName,
    status: updated.status,
    assignedAgentId: updated.assignedAgentId,
  });

  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  if (["RESOLVED", "CLOSED"].includes(status) && !["RESOLVED", "CLOSED"].includes(conversation.status)) {
    triggerWorkspaceQueueRebalance(workspaceId).catch(() => {});
  }

  return updated;
}

/**
 * Update Agent Profile (advisor-only availability, capacity, notifications, phone)
 */
export async function updateAgentProfile(workspaceId, userId, profileData = {}) {
  const { availability, presence, maxCapacity, autoAssignmentEnabled, phone, title, notificationEmail, notificationApp } = profileData;

  if (presence !== undefined) {
    const err = new Error("La présence est détectée automatiquement par Zalisk et ne peut pas être modifiée manuellement.");
    err.status = 403;
    throw err;
  }

  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: { status: true, role: true },
  });

  if (!membership || membership.status !== "ACTIVE") {
    const err = new Error("Adhésion inactive ou introuvable sur cet espace de travail.");
    err.status = 403;
    throw err;
  }

  const role = membership.role || ROLES.AGENT;

  if (autoAssignmentEnabled !== undefined && ![ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(role)) {
    const err = new Error("Seul un responsable autorisé peut modifier la participation à l'attribution automatique.");
    err.status = 403;
    throw err;
  }

  const data = {};
  if (availability !== undefined) {
    if (!["AVAILABLE", "BUSY", "DND"].includes(availability)) {
      const err = new Error("Statut de disponibilité invalide (AVAILABLE, BUSY ou DND attendu).");
      err.status = 400;
      throw err;
    }
    data.availability = availability;
  }
  if (maxCapacity !== undefined) {
    const parsedCap = Number(maxCapacity);
    if (!Number.isFinite(parsedCap) || parsedCap < 1 || parsedCap > 30) {
      const err = new Error("La capacité maximale doit être comprise entre 1 et 30 dossiers.");
      err.status = 400;
      throw err;
    }
    data.maxCapacity = Math.round(parsedCap);
  }
  if (typeof autoAssignmentEnabled === "boolean") {
    data.autoAssignmentEnabled = autoAssignmentEnabled;
  }
  if (typeof phone === "string") {
    data.phone = phone.trim();
  }
  if (typeof title === "string") {
    data.title = title.trim();
  }
  if (typeof notificationEmail === "boolean") {
    data.notificationEmail = notificationEmail;
  }
  if (typeof notificationApp === "boolean") {
    data.notificationApp = notificationApp;
  }

  const existingProfile = await prisma.agentProfile.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { availability: true, maxCapacity: true, autoAssignmentEnabled: true },
  });

  const updated = await prisma.agentProfile.upsert({
    where: {
      workspaceId_userId: { workspaceId, userId },
    },
    create: {
      workspaceId,
      userId,
      availability: "AVAILABLE",
      maxCapacity: 10,
      autoAssignmentEnabled: getDefaultAutoAssignmentForRole(role),
      ...data,
    },
    update: data,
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
      skills: {
        include: { skill: true },
      },
    },
  });

  if (data.availability !== undefined && existingProfile?.availability !== updated.availability) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "PRESENCE",
      action: AUDIT_ACTIONS.AGENT_AVAILABILITY_CHANGED,
      entityType: "AGENT_PROFILE",
      entityId: updated.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { availability: existingProfile?.availability || "AVAILABLE" },
      newValue: { availability: updated.availability },
    });
  }
  if (data.maxCapacity !== undefined && existingProfile?.maxCapacity !== updated.maxCapacity) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "TEAM",
      action: AUDIT_ACTIONS.AGENT_CAPACITY_CHANGED,
      entityType: "AGENT_PROFILE",
      entityId: updated.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { maxCapacity: existingProfile?.maxCapacity ?? 10 },
      newValue: { maxCapacity: updated.maxCapacity },
      details: { targetUserId: userId },
    });
  }
  if (
    typeof data.autoAssignmentEnabled === "boolean" &&
    existingProfile?.autoAssignmentEnabled !== updated.autoAssignmentEnabled
  ) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "TEAM",
      action: AUDIT_ACTIONS.AGENT_AUTO_ASSIGN_TOGGLED,
      entityType: "AGENT_PROFILE",
      entityId: updated.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { autoAssignmentEnabled: existingProfile?.autoAssignmentEnabled ?? getDefaultAutoAssignmentForRole(role) },
      newValue: { autoAssignmentEnabled: updated.autoAssignmentEnabled },
      details: { targetUserId: userId },
    });
  }

  await cacheService.del(`workspace:${workspaceId}:agents`).catch(() => {});

  if (
    data.availability === "AVAILABLE" ||
    data.autoAssignmentEnabled === true ||
    typeof data.maxCapacity === "number"
  ) {
    triggerWorkspaceQueueRebalance(workspaceId).catch(() => {});
  }

  const presenceInfo = await getUserPresence({ workspaceId, userId });

  return {
    ...updated,
    skills: (updated.skills || []).filter((s) => s.skill && s.skill.isActive !== false),
    availability: normalizeAvailability(updated.availability),
    presence: presenceInfo.state,
    presenceInfo,
    accountStatus: membership.status,
    role,
  };
}
