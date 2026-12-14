import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";
import { ROLES, PERMISSIONS, hasWorkspacePermission } from "../security/permissions.js";
import { publishPulseEvent, PULSE_EVENT_TYPES } from "./pulseEventService.js";
import { getControlCenterAlerts } from "./controlCenterService.js";

/**
 * Registre extensible des types de notifications Zalisk.
 * L'ajout futur des types de la « Boîte interne » (INTERNAL_MESSAGE_CREATED,
 * HANDOFF_PROPOSED, HANDOFF_ACCEPTED, HANDOFF_DECLINED, INTERNAL_CALL_MISSED)
 * ne nécessitera aucune migration de schéma Prisma.
 */
export const NOTIFICATION_TYPES = {
  // Conversations & Pulse
  CONVERSATION_CREATED: "CONVERSATION_CREATED",
  CONVERSATION_ASSIGNED: "CONVERSATION_ASSIGNED",
  CONVERSATION_REASSIGNED: "CONVERSATION_REASSIGNED",
  CONVERSATION_UNASSIGNED: "CONVERSATION_UNASSIGNED",
  CONVERSATION_MESSAGE: "CONVERSATION_MESSAGE",
  CONVERSATION_SHARED: "CONVERSATION_SHARED",
  CONVERSATION_SHARE_REVOKED: "CONVERSATION_SHARE_REVOKED",
  CONVERSATION_HELP_REQUESTED: "CONVERSATION_HELP_REQUESTED",

  // Demandes clients / Tickets
  TICKET_CREATED: "TICKET_CREATED",
  TICKET_ASSIGNED: "TICKET_ASSIGNED",
  TICKET_REASSIGNED: "TICKET_REASSIGNED",
  TICKET_SHARED: "TICKET_SHARED",
  TICKET_SHARE_REVOKED: "TICKET_SHARE_REVOKED",
  TICKET_CUSTOMER_REPLY: "TICKET_CUSTOMER_REPLY",
  TICKET_AGENCY_VISIT_SCHEDULED: "TICKET_AGENCY_VISIT_SCHEDULED",
  TICKET_AGENCY_ARRIVAL: "TICKET_AGENCY_ARRIVAL",
  TICKET_RESOLVED: "TICKET_RESOLVED",
  TICKET_REOPENED: "TICKET_REOPENED",
  TICKET_AUTO_CLOSED: "TICKET_AUTO_CLOSED",
  TICKET_PENDING_ALERT: "TICKET_PENDING_ALERT",
  TICKET_URGENT_ALERT: "TICKET_URGENT_ALERT",

  // Centre de contrôle V3
  CONTROL_CENTER_EVENT: "CONTROL_CENTER_EVENT",
  CONTROL_CENTER_ALERT: "CONTROL_CENTER_ALERT",

  // Supervision IA & Coordination Agents
  AI_CONVERSATION_STARTED: "AI_CONVERSATION_STARTED",
  AI_CONVERSATION_COMPLETED: "AI_CONVERSATION_COMPLETED",
  AI_HUMAN_REQUESTED: "AI_HUMAN_REQUESTED",
  AI_HANDOFF_REQUIRED: "AI_HANDOFF_REQUIRED",
  AI_HANDOFF_PROPOSED: "AI_HANDOFF_PROPOSED",
  AI_HANDOFF_ACCEPTED: "AI_HANDOFF_ACCEPTED",
  AI_HANDOFF_DECLINED: "AI_HANDOFF_DECLINED",
  AI_WAITING_ASSIGNMENT: "AI_WAITING_ASSIGNMENT",
  AI_HUMAN_TAKEOVER: "AI_HUMAN_TAKEOVER",
  AI_SENSITIVE_ALERT: "AI_SENSITIVE_ALERT",
  AI_HANDOFF_NO_CANDIDATE: "AI_HANDOFF_NO_CANDIDATE",
  AI_HANDOFF_ERROR: "AI_HANDOFF_ERROR",
};

const SUPERVISOR_ROLES = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER];

const CONTROL_CENTER_NOTIFIABLE_ACTIONS = new Set([
  "SECURITY_LOGIN_LOCKOUT",
  "SECURITY_UNRECOGNIZED_DEVICE",
  "TEAM_PERMISSION_GRANTED",
  "TEAM_PERMISSION_REVOKED",
  "MEMBER_SUSPENDED",
  "CONVERSATION_UNASSIGNED_QUEUE",
  "CONVERSATION_HELP_REQUESTED",
  "AUDIT_RETENTION_UPDATED",
  "AI_HANDOFF_NO_CANDIDATE",
  "AI_HANDOFF_ERROR",
]);

function truncateText(text, maxLen = 140) {
  if (!text || typeof text !== "string") return null;
  const clean = text
    .replace(/\n?<!--ZALISK_ATTACHMENTS:[\s\S]*?-->\s*/g, "")
    .replace(/\n?<!--ZALISK_REPLY:[\s\S]*?-->\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return null;
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

export function serializeNotification(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    type: row.type,
    category: row.category,
    severity: row.severity,
    title: row.title,
    body: row.body || null,
    actorUserId: row.actorUserId || null,
    actorName: row.actorName || null,
    entityType: row.entityType || null,
    entityId: row.entityId || null,
    conversationId: row.conversationId || null,
    ticketId: row.ticketId || null,
    auditLogId: row.auditLogId || null,
    pulseNodeId: row.pulseNodeId || null,
    actionUrl: row.actionUrl || null,
    requiresToast: Boolean(row.requiresToast),
    dedupeKey: row.dedupeKey || null,
    metadata: row.metadata || null,
    isRead: Boolean(row.isRead),
    readAt: row.readAt instanceof Date ? row.readAt.toISOString() : row.readAt || null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
  };
}

/**
 * Persiste une notification pour un destinataire unique (avec déduplication PostgreSQL)
 * puis la diffuse sur le flux SSE global existant (strictement ciblé sur targetUserId).
 */
export async function createAndDispatchNotification({
  workspaceId,
  userId,
  type,
  category = "CONVERSATION",
  severity = "INFO",
  title,
  body = null,
  actorUserId = null,
  actorName = null,
  entityType = null,
  entityId = null,
  conversationId = null,
  ticketId = null,
  auditLogId = null,
  pulseNodeId = null,
  actionUrl = null,
  requiresToast = false,
  dedupeKey = null,
  metadata = null,
}) {
  if (!workspaceId || !userId || !type || !title) return null;

  // Vérification d'isolation & d'adhésion ACTIVE avant toute persistance
  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: { status: true, role: true, delegatedPermissions: true },
  });
  if (!membership || membership.status !== "ACTIVE") {
    return null;
  }

  // Garde stricte : les notifications du Centre de contrôle exigent VIEW_TEAM_ACTIVITY
  if (
    category === "CONTROL_CENTER" &&
    !hasWorkspacePermission(membership, PERMISSIONS.VIEW_TEAM_ACTIVITY)
  ) {
    return null;
  }

  let createdRow = null;
  try {
    createdRow = await prisma.workspaceNotification.create({
      data: {
        workspaceId,
        userId,
        type,
        category,
        severity,
        title: String(title).slice(0, 180),
        body: truncateText(body, 240),
        actorUserId: actorUserId || null,
        actorName: actorName ? String(actorName).slice(0, 120) : null,
        entityType: entityType || null,
        entityId: entityId || null,
        conversationId: conversationId || null,
        ticketId: ticketId || null,
        auditLogId: auditLogId || null,
        pulseNodeId: pulseNodeId || null,
        actionUrl: actionUrl || null,
        requiresToast: Boolean(requiresToast),
        dedupeKey: dedupeKey ? String(dedupeKey).slice(0, 180) : null,
        metadata: metadata || undefined,
      },
    });
  } catch (err) {
    // P2002 = violation contrainte unique (workspaceId, userId, dedupeKey) -> déduplication garantie
    if (err?.code === "P2002") {
      return null;
    }
    logger.warn(`[Notifications] Erreur création notification: ${err.message}`);
    return null;
  }

  const serialized = serializeNotification(createdRow);

  // Diffusion temps réel via le flux SSE global existant (ciblé strictement sur targetUserId)
  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.NOTIFICATION_CREATED,
    targetUserId: userId,
    requiresControlCenterPerm: category === "CONTROL_CENTER",
    notification: serialized,
  }).catch((e) => {
    logger.warn(`[Notifications] Échec diffusion SSE: ${e.message}`);
  });

  return serialized;
}

/**
 * Résout les membres actifs autorisés à recevoir une notification pour une conversation donnée,
 * en respectant strictement l'affectation, les partages non expirés et les rôles.
 */
async function resolveAuthorizedConversationRecipients(
  workspaceId,
  conversationId,
  { includeSupervisors = false, excludeUserId = null, explicitUserIds = null } = {}
) {
  const now = new Date();
  const recipientIds = new Set();

  if (Array.isArray(explicitUserIds) && explicitUserIds.length > 0) {
    for (const uid of explicitUserIds) {
      if (uid && uid !== excludeUserId) recipientIds.add(uid);
    }
    return Array.from(recipientIds);
  }

  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, workspaceId },
    select: {
      assignedAgentId: true,
      shares: {
        where: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { agentId: true },
      },
    },
  });

  if (!conv) return [];

  if (conv.assignedAgentId && conv.assignedAgentId !== excludeUserId) {
    recipientIds.add(conv.assignedAgentId);
  }

  for (const s of conv.shares || []) {
    if (s.agentId && s.agentId !== excludeUserId) {
      recipientIds.add(s.agentId);
    }
  }

  if (includeSupervisors) {
    const supervisors = await prisma.membership.findMany({
      where: {
        workspaceId,
        status: "ACTIVE",
        role: { in: SUPERVISOR_ROLES },
        ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
      },
      select: { userId: true },
      take: 25,
    });
    for (const sup of supervisors) {
      recipientIds.add(sup.userId);
    }
  }

  return Array.from(recipientIds);
}

/**
 * Crée et diffuse les notifications persistantes pour les événements Conversations / Pulse.
 */
export async function notifyConversationEvent(
  workspaceId,
  {
    eventType,
    conversation,
    actorUserId = null,
    actorName = null,
    preview = null,
    targetUserIds = null,
    reason = null,
    accessLevel = null,
    messageId = null,
    isInternalNote = false,
    assignedAgentName = null,
  }
) {
  if (!workspaceId || !conversation?.id || !eventType) return [];

  const convId = conversation.id;
  const customerName = conversation.customerName || "Client";
  const actionUrl = `/app/conversations?id=${encodeURIComponent(convId)}`;
  const cleanPreview = truncateText(preview, 120);

  let recipients = [];
  let title = "";
  let body = cleanPreview;
  let severity = "INFO";
  let requiresToast = false;
  let category = "CONVERSATION";
  let pulseNodeId = convId;
  let dedupePrefix = `${eventType}:${convId}`;

  switch (eventType) {
    case NOTIFICATION_TYPES.CONVERSATION_CREATED: {
      // Nouvelle conversation : responsable attribué + superviseurs (OWNER/ADMIN/MANAGER)
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        includeSupervisors: true,
        excludeUserId: actorUserId,
      });
      category = "PULSE";
      requiresToast = true;
      dedupePrefix = `conv-created:${convId}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_ASSIGNED: {
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        explicitUserIds: targetUserIds || (conversation.assignedAgentId ? [conversation.assignedAgentId] : []),
        excludeUserId: actorUserId,
      });
      title = `Conversation attribuée : ${customerName}`;
      body = cleanPreview || `Vous êtes responsable de l'échange avec ${customerName}.`;
      category = "PULSE";
      requiresToast = true;
      dedupePrefix = `conv-assigned:${convId}:${conversation.assignedAgentId || "auto"}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_REASSIGNED: {
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        explicitUserIds: targetUserIds || (conversation.assignedAgentId ? [conversation.assignedAgentId] : []),
        excludeUserId: actorUserId,
      });
      title = `Conversation transférée : ${customerName}`;
      body = reason
        ? `${actorName || "Un superviseur"} vous a transféré ce dossier : ${reason}`
        : `${actorName || "Un superviseur"} vous a transféré l'échange avec ${customerName}.`;
      category = "PULSE";
      requiresToast = true;
      dedupePrefix = `conv-reassigned:${convId}:${Date.now()}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_UNASSIGNED: {
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        includeSupervisors: true,
        excludeUserId: actorUserId,
      });
      title = `Conversation en file d'attente : ${customerName}`;
      body = cleanPreview || "Aucun conseiller disponible — attribution requise.";
      severity = "WARNING";
      category = "PULSE";
      requiresToast = true;
      dedupePrefix = `conv-unassigned:${convId}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_SHARED: {
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        explicitUserIds: targetUserIds || [],
        excludeUserId: actorUserId,
      });
      title = `Conversation partagée : ${customerName}`;
      body =
        accessLevel === "CONTRIBUTE"
          ? `${actorName || "Un collègue"} vous a donné un accès en contribution.`
          : `${actorName || "Un collègue"} vous a partagé ce dossier en lecture seule.`;
      category = "PULSE";
      requiresToast = true;
      dedupePrefix = `conv-shared:${convId}:${(targetUserIds || []).join(",")}:${Date.now()}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_SHARE_REVOKED: {
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        explicitUserIds: targetUserIds || [],
        excludeUserId: actorUserId,
      });
      title = `Partage retiré : ${customerName}`;
      body = `${actorName || "Un superviseur"} a retiré votre accès partagé à cette conversation.`;
      category = "PULSE";
      requiresToast = false;
      pulseNodeId = null; // Ne propose plus l'accès direct au nœud après révocation
      dedupePrefix = `conv-share-revoked:${convId}:${Date.now()}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_HELP_REQUESTED: {
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        includeSupervisors: true,
        excludeUserId: actorUserId,
      });
      title = `Demande d'assistance : ${customerName}`;
      body = cleanPreview || `${actorName || "Un conseiller"} demande une intervention sur ce dossier.`;
      severity = "WARNING";
      category = "PULSE";
      requiresToast = true;
      dedupePrefix = messageId ? `conv-help:${messageId}` : `conv-help:${convId}:${Date.now()}`;
      break;
    }

    case NOTIFICATION_TYPES.CONVERSATION_MESSAGE: {
      // Pour un message client : notifie le responsable + agents partagés (et superviseurs uniquement si non attribuée)
      const isUnassigned = !conversation.assignedAgentId;
      recipients = await resolveAuthorizedConversationRecipients(workspaceId, convId, {
        includeSupervisors: isUnassigned,
        excludeUserId: actorUserId,
      });
      title = isInternalNote
        ? `Note interne · ${customerName}`
        : `Nouveau message de ${customerName}`;
      body = cleanPreview || (isInternalNote ? "Nouvelle note interne ajoutée." : "Nouveau message reçu.");
      requiresToast = !isInternalNote;
      dedupePrefix = messageId ? `conv-msg:${messageId}` : `conv-msg:${convId}:${Date.now()}`;
      break;
    }

    default:
      return [];
  }

  const results = [];
  for (const uid of recipients) {
    let userTitle = title;
    let userBody = body;
    let userActionUrl =
      eventType === NOTIFICATION_TYPES.CONVERSATION_SHARE_REVOKED ? "/app/conversations" : actionUrl;

    if (eventType === NOTIFICATION_TYPES.CONVERSATION_CREATED) {
      const isMine = conversation.assignedAgentId === uid;
      userTitle = isMine
        ? `Nouvelle conversation attribuée : ${customerName}`
        : `Nouvelle conversation : ${customerName}`;
      userBody = cleanPreview
        ? isMine
          ? cleanPreview
          : assignedAgentName
          ? `Attribuée à ${assignedAgentName} · ${cleanPreview}`
          : `En file d'attente · ${cleanPreview}`
        : isMine
        ? `Vous êtes responsable de l'échange avec ${customerName}.`
        : assignedAgentName
        ? `Attribuée automatiquement à ${assignedAgentName}.`
        : "En attente d'attribution dans la file.";
    }

    const created = await createAndDispatchNotification({
      workspaceId,
      userId: uid,
      type: eventType,
      category,
      severity,
      title: userTitle,
      body: userBody,
      actorUserId,
      actorName,
      entityType: "CONVERSATION",
      entityId: convId,
      conversationId: convId,
      pulseNodeId,
      actionUrl: userActionUrl,
      requiresToast,
      dedupeKey: `${dedupePrefix}:${uid}`,
      metadata: {
        customerName,
        category: conversation.category || null,
        assignedAgentId: conversation.assignedAgentId || null,
        assignedAgentName: assignedAgentName || null,
        isInternalNote: Boolean(isInternalNote),
      },
    });
    if (created) results.push(created);
  }

  return results;
}

/**
 * Notifie les changements d'affectation / partage sur les Demandes clients (Tickets).
 */
export async function notifyTicketEvent(
  workspaceId,
  { eventType, ticket, actorUserId = null, actorName = null, targetUserId = null, reason = null, accessLevel = null }
) {
  if (!workspaceId || !ticket?.id || !targetUserId || targetUserId === actorUserId) return null;

  const ref = ticket.reference || "Ticket";
  const actionUrl = `/app/tickets?ticketId=${encodeURIComponent(ticket.id)}`;
  let title = `Demande mise à jour (${ref})`;
  let body = ticket.title || "Consultez le dossier pour plus de détails.";

  if (eventType === NOTIFICATION_TYPES.TICKET_ASSIGNED) {
    title = `Demande attribuée : ${ref}`;
    body = `${actorName || "Un collègue"} vous a confié « ${ticket.title} ».`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_REASSIGNED) {
    title = `Demande transférée : ${ref}`;
    body = reason
      ? `${actorName || "Un superviseur"} vous a transféré « ${ticket.title} » (${reason}).`
      : `${actorName || "Un superviseur"} vous a transféré « ${ticket.title} ».`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_SHARED) {
    title = `Demande partagée : ${ref}`;
    body = `${actorName || "Un collègue"} a partagé « ${ticket.title} » (${
      accessLevel === "CONTRIBUTE" ? "contribution" : "lecture seule"
    }).`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_CUSTOMER_REPLY) {
    title = `Réponse client sur ${ref}`;
    body = reason || `${ticket.customerName || "Le client"} a ajouté des informations sur « ${ticket.title} ».`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_AGENCY_ARRIVAL) {
    title = `Client arrivé en agence : ${ref}`;
    body = reason || `${ticket.customerName || "Le client"} s'est présenté à l'accueil pour « ${ticket.title} ».`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_AGENCY_VISIT_SCHEDULED) {
    title = `Visite en agence prévue : ${ref}`;
    body = reason || `Le dossier « ${ticket.title} » prévoit un accueil en agence.`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_REOPENED) {
    title = `Résolution contestée — ${ref} rouvert`;
    body = reason
      ? `Le client a contesté la résolution de « ${ticket.title} » : ${reason}`
      : `Le client a contesté la résolution de « ${ticket.title} ».`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_AUTO_CLOSED) {
    title = `Dossier clôturé automatiquement : ${ref}`;
    body = `« ${ticket.title} » a été clôturé après expiration du délai de confirmation.`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_RESOLVED) {
    title = `Résolution confirmée : ${ref}`;
    body = reason || `Le client a confirmé la résolution de « ${ticket.title} ».`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_PENDING_ALERT) {
    title = `Ticket en attente d'affectation : ${ref}`;
    body = reason || `« ${ticket.title} » attend un responsable disponible.`;
  } else if (eventType === NOTIFICATION_TYPES.TICKET_URGENT_ALERT) {
    title = `Ticket urgent : ${ref}`;
    body = reason || `« ${ticket.title} » est marqué urgent et requiert une attention prioritaire.`;
  }

  const severity =
    eventType === NOTIFICATION_TYPES.TICKET_REOPENED ||
    eventType === NOTIFICATION_TYPES.TICKET_URGENT_ALERT ||
    eventType === NOTIFICATION_TYPES.TICKET_PENDING_ALERT ||
    ticket.priority === "URGENT"
      ? "WARNING"
      : "INFO";

  return createAndDispatchNotification({
    workspaceId,
    userId: targetUserId,
    type: eventType,
    category: "TICKET",
    severity,
    title,
    body,
    actorUserId,
    actorName,
    entityType: "TICKET",
    entityId: ticket.id,
    ticketId: ticket.id,
    conversationId: ticket.conversationId || null,
    pulseNodeId: ticket.conversationId || null,
    actionUrl,
    requiresToast: true,
    dedupeKey: `${eventType}:${ticket.id}:${targetUserId}:${Date.now()}`,
    metadata: { reference: ref, priority: ticket.priority || null },
  });
}

/**
 * Diffuse une notification ticket ciblée vers le responsable et/ou les superviseurs actifs du workspace,
 * dans le strict respect des rôles et de l'isolation multi-tenant.
 */
export async function notifyTicketStakeholders(
  workspaceId,
  {
    eventType,
    ticket,
    actorUserId = null,
    actorName = null,
    reason = null,
    extraTargetUserIds = [],
    includeAssignedAgent = true,
    includeSupervisors = false,
  }
) {
  if (!workspaceId || !ticket?.id) return [];
  const recipientIds = new Set();

  if (includeAssignedAgent && ticket.assignedAgentId) {
    recipientIds.add(ticket.assignedAgentId);
  }
  for (const uid of extraTargetUserIds || []) {
    if (uid) recipientIds.add(uid);
  }

  if (includeSupervisors) {
    const supervisors = await prisma.membership.findMany({
      where: {
        workspaceId,
        status: "ACTIVE",
        role: { in: SUPERVISOR_ROLES },
      },
      select: { userId: true },
    });
    for (const sup of supervisors) {
      recipientIds.add(sup.userId);
    }
  }

  if (actorUserId) {
    recipientIds.delete(actorUserId);
  }

  const results = [];
  for (const targetUserId of recipientIds) {
    const notif = await notifyTicketEvent(workspaceId, {
      eventType,
      ticket,
      actorUserId,
      actorName,
      targetUserId,
      reason,
    }).catch(() => null);
    if (notif) results.push(notif);
  }
  return results;
}

/**
 * Diffuse les mises à jour de badge Centre de contrôle & génère des notifications
 * persistantes pour les événements de supervision/sécurité/alertes importants,
 * uniquement vers les détenteurs de VIEW_TEAM_ACTIVITY.
 */
export async function notifyControlCenterAuditEvent(workspaceId, auditRow) {
  if (!workspaceId || !auditRow?.id) return;

  // 1. Signal temps réel léger pour actualiser la pastille Centre de contrôle dans la Sidebar
  // (filtré strictement dans isAgentAuthorizedForPulseEvent sur VIEW_TEAM_ACTIVITY)
  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.CONTROL_CENTER_BADGE_UPDATED,
    requiresControlCenterPerm: true,
    auditLogId: auditRow.id,
    commitSeq: auditRow.commitSeq ? String(auditRow.commitSeq) : null,
    severity: auditRow.severity || "INFO",
    action: auditRow.action,
  }).catch(() => {});

  // 2. Notification persistante dans le centre global uniquement pour les événements importants
  // (évite le bruit des heartbeats/connexions ordinaires et respecte l'isolation stricte)
  const isImportant =
    auditRow.severity === "WARNING" ||
    auditRow.severity === "CRITICAL" ||
    CONTROL_CENTER_NOTIFIABLE_ACTIONS.has(auditRow.action);

  if (!isImportant) return;

  // Éviter le doublon avec les notifications dédiées Conversations (déjà créées par notifyConversationEvent)
  if (
    auditRow.action === "CONVERSATION_HELP_REQUESTED" ||
    auditRow.action === "CONVERSATION_UNASSIGNED_QUEUE"
  ) {
    return;
  }

  const memberships = await prisma.membership.findMany({
    where: {
      workspaceId,
      status: "ACTIVE",
      role: { in: [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER] },
    },
    select: { userId: true, role: true, status: true, delegatedPermissions: true },
  });

  const authorizedSupervisors = memberships.filter(
    (m) =>
      hasWorkspacePermission(m, PERMISSIONS.VIEW_TEAM_ACTIVITY) &&
      m.userId !== auditRow.userId
  );

  if (authorizedSupervisors.length === 0) return;

  const isAlert = auditRow.severity === "WARNING" || auditRow.severity === "CRITICAL";
  const titleMap = {
    SECURITY_LOGIN_LOCKOUT: "Alerte sécurité : blocage de connexion",
    SECURITY_UNRECOGNIZED_DEVICE: "Nouvel appareil détecté",
    TEAM_PERMISSION_GRANTED: "Délégation Centre de contrôle accordée",
    TEAM_PERMISSION_REVOKED: "Délégation Centre de contrôle révoquée",
    MEMBER_SUSPENDED: "Accès collaborateur suspendu",
    AUDIT_RETENTION_UPDATED: "Politique de rétention mise à jour",
  };
  const title =
    titleMap[auditRow.action] ||
    (isAlert ? `Alerte Centre de contrôle (${auditRow.category})` : `Événement équipe (${auditRow.category})`);

  const body =
    auditRow.severity === "CRITICAL"
      ? "Intervention recommandée dans le Centre de contrôle."
      : "Consultez le Centre de contrôle pour les détails vérifiés.";

  for (const sup of authorizedSupervisors) {
    await createAndDispatchNotification({
      workspaceId,
      userId: sup.userId,
      type: isAlert ? NOTIFICATION_TYPES.CONTROL_CENTER_ALERT : NOTIFICATION_TYPES.CONTROL_CENTER_EVENT,
      category: "CONTROL_CENTER",
      severity: auditRow.severity || "INFO",
      title,
      body,
      actorUserId: auditRow.userId || null,
      entityType: "AUDIT_LOG",
      entityId: auditRow.id,
      auditLogId: auditRow.id,
      actionUrl: isAlert ? "/app/control-center?tab=alerts" : "/app/control-center",
      requiresToast: auditRow.severity === "CRITICAL",
      dedupeKey: `cc-audit:${auditRow.id}:${sup.userId}`,
      metadata: {
        action: auditRow.action,
        auditCategory: auditRow.category,
        commitSeq: auditRow.commitSeq ? String(auditRow.commitSeq) : null,
      },
    });
  }
}

/**
 * Liste paginée des notifications persistantes de l'utilisateur connecté.
 */
export async function listUserNotifications(
  workspaceId,
  userId,
  { unreadOnly = false, category = null, limit = 30, beforeCreatedAt = null, sinceCreatedAt = null } = {}
) {
  const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
  const cleanCategory = category ? String(category).trim().toUpperCase() : null;
  const where = {
    workspaceId,
    userId,
    ...(unreadOnly ? { isRead: false } : {}),
    ...(cleanCategory && cleanCategory !== "ALL"
      ? cleanCategory === "CRITICAL_ALERT"
        ? { OR: [{ category: "CRITICAL_ALERT" }, { severity: "CRITICAL" }] }
        : { category: cleanCategory }
      : {}),
  };

  if (beforeCreatedAt) {
    const d = new Date(beforeCreatedAt);
    if (!Number.isNaN(d.getTime())) {
      where.createdAt = { ...(where.createdAt || {}), lt: d };
    }
  }
  if (sinceCreatedAt) {
    const d = new Date(sinceCreatedAt);
    if (!Number.isNaN(d.getTime())) {
      where.createdAt = { ...(where.createdAt || {}), gt: d };
    }
  }

  const [rows, unreadCount] = await Promise.all([
    prisma.workspaceNotification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: parsedLimit + 1,
    }),
    prisma.workspaceNotification.count({
      where: { workspaceId, userId, isRead: false },
    }),
  ]);

  const hasMore = rows.length > parsedLimit;
  const items = hasMore ? rows.slice(0, parsedLimit) : rows;

  return {
    notifications: items.map(serializeNotification),
    unreadCount,
    hasMore,
  };
}

/**
 * Marque explicitement une notification comme lue (jamais appelé automatiquement à l'ouverture d'un module).
 */
export async function markNotificationRead(workspaceId, userId, notificationId) {
  const existing = await prisma.workspaceNotification.findFirst({
    where: { id: notificationId, workspaceId, userId },
  });
  if (!existing) {
    const err = new Error("Notification introuvable.");
    err.status = 404;
    throw err;
  }

  const updated = existing.isRead
    ? existing
    : await prisma.workspaceNotification.update({
        where: { id: existing.id },
        data: { isRead: true, readAt: new Date() },
      });

  const unreadCount = await prisma.workspaceNotification.count({
    where: { workspaceId, userId, isRead: false },
  });

  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.NOTIFICATION_READ,
    targetUserId: userId,
    notificationId: updated.id,
    unreadCount,
  }).catch(() => {});

  return { notification: serializeNotification(updated), unreadCount };
}

/**
 * Marque explicitement toutes les notifications de l'utilisateur comme lues.
 */
export async function markAllNotificationsRead(workspaceId, userId) {
  const now = new Date();
  const res = await prisma.workspaceNotification.updateMany({
    where: { workspaceId, userId, isRead: false },
    data: { isRead: true, readAt: now },
  });

  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.NOTIFICATION_READ_ALL,
    targetUserId: userId,
    unreadCount: 0,
  }).catch(() => {});

  return { markedCount: res.count, unreadCount: 0 };
}

/**
 * Construit le filtre Prisma exact des conversations accessibles pour (workspaceId, userId, effectiveRole).
 */
function buildAccessibleActiveConversationsWhere(workspaceId, userId, effectiveRole) {
  const isSupervisor = SUPERVISOR_ROLES.includes(effectiveRole);
  const now = new Date();
  const where = {
    workspaceId,
    status: { notIn: ["RESOLVED", "CLOSED"] },
  };
  if (!isSupervisor) {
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
  }
  return where;
}

/**
 * Calcule côté PostgreSQL l'état de non-lecture par conversation pour un utilisateur connecté :
 * - Ne compte que les conversations accessibles (affectations + partages non expirés)
 * - Ne compte JAMAIS les messages envoyés par l'utilisateur lui-même (senderId === userId)
 * - Ne confond pas conversation nouvellement créée (sans message client/interne d'autrui) et non lue
 * - Respecte un marquage explicite « non lu » (markedUnread === true)
 */
export async function computeConversationUnreadMapForUser(workspaceId, userId, effectiveRole, conversationIds = null) {
  const where = buildAccessibleActiveConversationsWhere(workspaceId, userId, effectiveRole);
  if (Array.isArray(conversationIds)) {
    if (conversationIds.length === 0) return { unreadMap: {}, unreadConversationsCount: 0 };
    where.id = { in: conversationIds };
  }

  const conversations = await prisma.conversation.findMany({
    where,
    select: {
      id: true,
      readStates: {
        where: { userId },
        select: { lastReadAt: true, markedUnread: true },
        take: 1,
      },
      messages: {
        where: {
          OR: [
            { senderType: "CUSTOMER" },
            {
              AND: [
                { isInternalNote: true },
                { OR: [{ senderId: null }, { senderId: { not: userId } }] },
              ],
            },
          ],
        },
        select: { id: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 25,
      },
    },
  });

  const unreadMap = {};
  let unreadConversationsCount = 0;

  for (const conv of conversations) {
    const readState = conv.readStates?.[0] || null;
    const lastReadMs = readState?.lastReadAt ? new Date(readState.lastReadAt).getTime() : 0;

    let unreadMsgCount = 0;
    for (const msg of conv.messages || []) {
      const msgMs = new Date(msg.createdAt).getTime();
      if (lastReadMs === 0 || msgMs > lastReadMs) {
        unreadMsgCount += 1;
      }
    }

    if (unreadMsgCount === 0 && readState?.markedUnread) {
      unreadMsgCount = 1;
    }

    if (unreadMsgCount > 0) {
      unreadMap[conv.id] = {
        unreadCount: unreadMsgCount,
        lastReadAt: readState?.lastReadAt ? readState.lastReadAt.toISOString() : null,
        markedUnread: Boolean(readState?.markedUnread),
      };
      unreadConversationsCount += 1;
    } else if (readState?.lastReadAt) {
      unreadMap[conv.id] = {
        unreadCount: 0,
        lastReadAt: readState.lastReadAt.toISOString(),
        markedUnread: false,
      };
    }
  }

  return { unreadMap, unreadConversationsCount };
}

/**
 * Marque une conversation comme lue en base pour l'utilisateur courant (après vérification d'accès).
 */
export async function markConversationReadForUser(
  workspaceId,
  userId,
  effectiveRole,
  conversationId,
  { lastReadMessageId = null } = {}
) {
  const now = new Date();
  const state = await prisma.conversationReadState.upsert({
    where: { userId_conversationId: { userId, conversationId } },
    create: {
      workspaceId,
      userId,
      conversationId,
      lastReadAt: now,
      lastReadMessageId: lastReadMessageId || null,
      markedUnread: false,
    },
    update: {
      lastReadAt: now,
      ...(lastReadMessageId ? { lastReadMessageId } : {}),
      markedUnread: false,
    },
  });

  const { unreadConversationsCount } = await computeConversationUnreadMapForUser(
    workspaceId,
    userId,
    effectiveRole
  );

  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_READ_UPDATED,
    targetUserId: userId,
    conversationId,
    unread: false,
    lastReadAt: state.lastReadAt.toISOString(),
    unreadConversationsCount,
  }).catch(() => {});

  return {
    conversationId,
    lastReadAt: state.lastReadAt.toISOString(),
    unreadConversationsCount,
  };
}

/**
 * Marque explicitement une conversation comme non lue en base pour l'utilisateur courant.
 */
export async function markConversationUnreadForUser(
  workspaceId,
  userId,
  effectiveRole,
  conversationId
) {
  const state = await prisma.conversationReadState.upsert({
    where: { userId_conversationId: { userId, conversationId } },
    create: {
      workspaceId,
      userId,
      conversationId,
      lastReadAt: new Date(0),
      markedUnread: true,
    },
    update: {
      markedUnread: true,
    },
  });

  const { unreadConversationsCount } = await computeConversationUnreadMapForUser(
    workspaceId,
    userId,
    effectiveRole
  );

  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_READ_UPDATED,
    targetUserId: userId,
    conversationId,
    unread: true,
    unreadConversationsCount,
  }).catch(() => {});

  return {
    conversationId,
    markedUnread: state.markedUnread,
    unreadConversationsCount,
  };
}

/**
 * Calcule les indicateurs de pastille du Centre de contrôle (strictement protégé par VIEW_TEAM_ACTIVITY).
 * Ne compte JAMAIS tout l'historique : utilise le curseur lastSeenCommitSeq (ou fenêtre 24h initiale).
 * Ne modifie JAMAIS l'acquittement des alertes.
 */
export async function getControlCenterBadgeForUser(workspaceId, userId, membership) {
  if (!membership || !hasWorkspacePermission(membership, PERMISSIONS.VIEW_TEAM_ACTIVITY)) {
    return {
      allowed: false,
      unseenEventsCount: 0,
      unacknowledgedAlertsCount: 0,
      latestCommitSeq: "0",
    };
  }

  const [cursorRow, latestAgg, alertsData] = await Promise.all([
    prisma.controlCenterReadCursor.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    }),
    prisma.auditLog.aggregate({
      where: { workspaceId, commitSeq: { not: null } },
      _max: { commitSeq: true },
    }),
    getControlCenterAlerts(workspaceId, membership.role, { limit: 50, includeAcknowledged: false }),
  ]);

  const latestSeqBig = latestAgg._max.commitSeq ? BigInt(latestAgg._max.commitSeq) : 0n;
  const lastSeenBig = cursorRow?.lastSeenCommitSeq ? BigInt(cursorRow.lastSeenCommitSeq) : 0n;

  let unseenEventsCount = 0;
  if (lastSeenBig > 0n) {
    unseenEventsCount = await prisma.auditLog.count({
      where: {
        workspaceId,
        commitSeq: { not: null, gt: lastSeenBig },
      },
    });
  } else if (latestSeqBig > 0n) {
    // Premier accès sans curseur : fenêtre glissante 24h uniquement (jamais tout l'historique)
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    unseenEventsCount = await prisma.auditLog.count({
      where: {
        workspaceId,
        commitSeq: { not: null },
        createdAt: { gte: since24h },
      },
    });
  }

  const unacknowledgedAlertsCount =
    (alertsData?.activeOperationalAlerts?.unassignedConversationsCount || 0) +
    (alertsData?.activeOperationalAlerts?.pendingHelpRequestsCount || 0) +
    (alertsData?.historicalAlertEvents?.filter((e) => !e.acknowledged).length || 0);

  return {
    allowed: true,
    unseenEventsCount: Math.min(unseenEventsCount, 999),
    unacknowledgedAlertsCount,
    latestCommitSeq: String(latestSeqBig),
  };
}

/**
 * Avance le curseur de consultation des événements du Centre de contrôle pour l'utilisateur.
 * Ne touche JAMAIS aux acquittements d'alertes (AuditAlertAcknowledgement).
 */
export async function markControlCenterEventsSeen(workspaceId, userId, membership, upToCommitSeq = null) {
  if (!membership || !hasWorkspacePermission(membership, PERMISSIONS.VIEW_TEAM_ACTIVITY)) {
    const err = new Error("Accès refusé au Centre de contrôle.");
    err.status = 403;
    throw err;
  }

  const latestAgg = await prisma.auditLog.aggregate({
    where: { workspaceId, commitSeq: { not: null } },
    _max: { commitSeq: true },
  });
  const dbMaxSeq = latestAgg._max.commitSeq ? BigInt(latestAgg._max.commitSeq) : 0n;

  let targetSeq = dbMaxSeq;
  if (upToCommitSeq && /^\d+$/.test(String(upToCommitSeq))) {
    const parsed = BigInt(upToCommitSeq);
    targetSeq = parsed > dbMaxSeq ? dbMaxSeq : parsed;
  }

  const existing = await prisma.controlCenterReadCursor.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
  const currentSeq = existing?.lastSeenCommitSeq ? BigInt(existing.lastSeenCommitSeq) : 0n;
  const finalSeq = targetSeq > currentSeq ? targetSeq : currentSeq;

  await prisma.controlCenterReadCursor.upsert({
    where: { workspaceId_userId: { workspaceId, userId } },
    create: {
      workspaceId,
      userId,
      lastSeenCommitSeq: finalSeq,
    },
    update: {
      lastSeenCommitSeq: finalSeq,
    },
  });

  const badge = await getControlCenterBadgeForUser(workspaceId, userId, membership);

  await publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.CONTROL_CENTER_BADGE_UPDATED,
    targetUserId: userId,
    requiresControlCenterPerm: true,
    badge,
  }).catch(() => {});

  return badge;
}

/**
 * Résumé unifié des compteurs temps réel de la Workspace pour l'utilisateur connecté.
 */
export async function getWorkspaceBadgesSummary(workspaceId, userId) {
  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: { status: true, role: true, delegatedPermissions: true },
  });

  if (!membership || membership.status !== "ACTIVE") {
    const err = new Error("Accès refusé à cet espace de travail.");
    err.status = 403;
    throw err;
  }

  const [unreadNotificationsCount, convUnread, controlCenter] = await Promise.all([
    prisma.workspaceNotification.count({
      where: { workspaceId, userId, isRead: false },
    }),
    computeConversationUnreadMapForUser(workspaceId, userId, membership.role),
    getControlCenterBadgeForUser(workspaceId, userId, membership),
  ]);

  return {
    unreadNotificationsCount,
    unreadConversationsCount: convUnread.unreadConversationsCount,
    controlCenter,
  };
}
