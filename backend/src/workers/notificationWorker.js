import { Worker } from "bullmq";
import { createBullMQConnection, BULLMQ_PREFIX } from "../config/bullmqRedis.js";
import { QUEUE_NAMES } from "../queues/queueManager.js";
import { NOTIFICATION_JOB_TYPES } from "../jobs/notificationJobs.js";
import { prisma } from "../lib/prisma.js";
import { getRedisClient, isRedisReady } from "../config/redis.js";
import {
  sendInvitationEmail,
  sendNotificationAlertEmail,
  sendTicketCustomerEmail,
  RateLimitError,
  maskEmail,
} from "../services/zavuService.js";
import { sendWebPushToSubscriptions } from "../services/pushNotificationService.js";
import { ensureTicketTrackingToken, CLIENT_STATUS_LABELS } from "../services/ticketLifecycleService.js";
import { generateQrPngBuffer } from "../utils/qrPng.js";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { triggerAuditRelayAsync } from "../services/activityAuditService.js";

/**
 * Stratégie de backoff personnalisée pour BullMQ.
 * Respecte le délai Retry-After (HTTP 429) ou applique un backoff exponentiel.
 */
export const notificationBackoffStrategy = (attemptsMade, type, err, job) => {
  if (err instanceof RateLimitError || err?.name === "RateLimitError" || err?.status === 429) {
    if (err.retryAfterMs && err.retryAfterMs > 0) {
      return err.retryAfterMs;
    }
    return 60000;
  }
  return Math.round(Math.pow(2, Math.max(0, attemptsMade - 1)) * 2000 + Math.random() * 500);
};

/**
 * Nettoie de manière cohérente l'état de dispatch d'une invitation déjà acceptée.
 * Garantit que l'invitation ne reste pas bloquée en SENDING, ne repasse jamais en PENDING,
 * et ne sera jamais réexpédiée.
 */
export async function cleanupAcceptedInvitationDispatchState({
  invitationId,
  workspaceId,
  invitation,
  tx = prisma,
}) {
  if (invitation) {
    invitation.dispatchLockedBy = null;
    if (invitation.dispatchStatus === "SENDING") {
      invitation.dispatchStatus = "SENT";
    }
  }

  try {
    await tx.workspaceInvitation.updateMany({
      where: { id: invitationId, workspaceId, acceptedAt: { not: null } },
      data: {
        dispatchLockedBy: null,
        dispatchStatus: "SENT",
      },
    });
  } catch (_) {}
}

async function checkAndSetEmailCooldown(cooldownKey, ttlSeconds = 900) {
  if (!isRedisReady()) return false;
  try {
    const redis = getRedisClient();
    const exists = await redis.get(cooldownKey);
    if (exists) return true; // throttled
    await redis.set(cooldownKey, "1", "EX", ttlSeconds);
    return false;
  } catch {
    return false;
  }
}

async function processCustomerReplyAlertJob(job) {
  const { workspaceId, conversationId, messageId, senderName, contentPreview } = job.data;

  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, workspaceId },
    include: {
      workspace: { select: { id: true, name: true, slug: true } },
    },
  });

  if (!conversation || !conversation.workspace) {
    return { success: false, reason: "CONVERSATION_NOT_FOUND" };
  }

  const companyName = conversation.workspace.name;
  const targetUrl = `/entreprises/${conversation.workspace.slug}?conv=${conversationId}`;
  const fullUrl = `${env.FRONTEND_URL}${targetUrl}`;

  const pushSubs = await prisma.pushSubscription.findMany({
    where: {
      workspaceId,
      conversationId,
      recipientType: "CUSTOMER",
    },
  });

  let pushResult = { sent: 0, failed: 0, removed: 0 };
  if (pushSubs.length > 0) {
    pushResult = await sendWebPushToSubscriptions(pushSubs, {
      title: `${companyName} vous a répondu`,
      body: contentPreview || `${senderName || "Un conseiller"} vient de vous répondre.`,
      url: targetUrl,
      tag: `zalisk-msg-${messageId}`,
      icon: "/icons/icon-192x192.png",
    });
  }

  let emailSent = false;
  if (pushResult.sent === 0 && conversation.customerEmail) {
    const throttled = await checkAndSetEmailCooldown(
      `zadesk:notif:email:customer:${conversationId}`,
      900
    );
    if (!throttled) {
      const emailRes = await sendNotificationAlertEmail({
        to: conversation.customerEmail,
        subject: `Nouvelle réponse de ${companyName} — Zalisk`,
        heading: `Bonjour ${conversation.customerName || ""},\n\nLe service client de ${companyName} a répondu à votre demande :`,
        body: `« ${contentPreview || "Consultez votre fil de discussion en ligne."} »`,
        ctaLabel: "Voir la réponse et continuer l'échange",
        ctaUrl: fullUrl,
        workspaceName: companyName,
      });
      emailSent = Boolean(emailRes?.success);
    }
  }

  return { success: true, pushResult, emailSent };
}

async function processAgentMessageAlertJob(job) {
  const {
    workspaceId,
    conversationId,
    messageId,
    customerName,
    assignedAgentId,
    contentPreview,
    isNewConversation,
  } = job.data;

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, name: true },
  });
  if (!workspace) {
    return { success: false, reason: "WORKSPACE_NOT_FOUND" };
  }

  let targetUserIds = [];
  if (assignedAgentId) {
    const activeShares = await prisma.conversationShare.findMany({
      where: {
        conversationId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { agentId: true },
    });
    targetUserIds = [...new Set([assignedAgentId, ...activeShares.map((s) => s.agentId)])];
  } else {
    // Unassigned conversations are only visible to supervision roles in REST: never leak preview content to AGENTs
    const supervisorMembers = await prisma.membership.findMany({
      where: {
        workspaceId,
        status: "ACTIVE",
        role: { in: ["OWNER", "ADMIN", "MANAGER"] },
      },
      select: { userId: true },
      take: 15,
    });
    targetUserIds = supervisorMembers.map((m) => m.userId);
  }

  if (targetUserIds.length === 0) {
    return { success: true, recipients: 0 };
  }

  // Toujours vérifier que les destinataires ont une adhésion ACTIVE (exclut suspendus / archivés)
  const activeMemberships = await prisma.membership.findMany({
    where: {
      workspaceId,
      userId: { in: targetUserIds },
      status: "ACTIVE",
    },
    select: { userId: true },
  });
  const activeUserIds = activeMemberships.map((m) => m.userId);
  if (activeUserIds.length === 0) {
    return { success: true, recipients: 0 };
  }

  const [users, profiles, allSubs] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: activeUserIds } },
      select: { id: true, email: true, firstName: true },
    }),
    prisma.agentProfile.findMany({
      where: { workspaceId, userId: { in: activeUserIds } },
      select: { userId: true, notificationApp: true, notificationEmail: true },
    }),
    prisma.pushSubscription.findMany({
      where: { workspaceId, recipientType: "AGENT", userId: { in: activeUserIds } },
    }),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.userId, p]));
  const subsByUser = new Map();
  for (const sub of allSubs) {
    if (!subsByUser.has(sub.userId)) subsByUser.set(sub.userId, []);
    subsByUser.get(sub.userId).push(sub);
  }

  const targetUrl = `/app/conversations?id=${conversationId}`;
  const fullUrl = `${env.FRONTEND_URL}${targetUrl}`;

  let totalPushSent = 0;
  let totalEmailsSent = 0;

  for (const u of users) {
    const profile = profileMap.get(u.id);
    const allowPush = profile ? profile.notificationApp !== false : true;
    const allowEmail = profile ? profile.notificationEmail !== false : true;
    const userSubs = subsByUser.get(u.id) || [];

    let userPushSent = 0;
    if (allowPush && userSubs.length > 0) {
      const res = await sendWebPushToSubscriptions(userSubs, {
        title: isNewConversation
          ? `Nouveau client · ${customerName}`
          : `${customerName} vous a écrit`,
        body: contentPreview || "Nouveau message client sur Zalisk.",
        url: targetUrl,
        tag: `zalisk-msg-${messageId}`,
        icon: "/icons/icon-192x192.png",
      });
      userPushSent = res.sent;
      totalPushSent += res.sent;
    }

    if (userPushSent === 0 && allowEmail && u.email) {
      const throttled = await checkAndSetEmailCooldown(
        `zadesk:notif:email:agent:${u.id}:${conversationId}`,
        900
      );
      if (!throttled) {
        const emailRes = await sendNotificationAlertEmail({
          to: u.email,
          subject: `[${workspace.name}] ${
            isNewConversation ? `Nouvelle demande de ${customerName}` : `Nouveau message de ${customerName}`
          }`,
          heading: `Bonjour ${u.firstName || "Conseiller"},\n\nLe client ${customerName} attend votre réponse sur ${workspace.name} :`,
          body: `« ${contentPreview || "Nouveau message reçu."} »`,
          ctaLabel: "Répondre dans Zalisk",
          ctaUrl: fullUrl,
          workspaceName: workspace.name,
        });
        if (emailRes?.success) totalEmailsSent += 1;
      }
    }
  }

  return { success: true, totalPushSent, totalEmailsSent };
}

async function processConversationCollaborationAlertJob(job) {
  const { workspaceId, conversationId, eventType, targetUserIds = [], actorName, customerName, reason } = job.data;

  if (!workspaceId || !conversationId || !Array.isArray(targetUserIds) || targetUserIds.length === 0) {
    return { success: true, recipients: 0 };
  }

  const [workspace, activeMemberships] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true } }),
    prisma.membership.findMany({
      where: { workspaceId, userId: { in: targetUserIds }, status: "ACTIVE" },
      select: { userId: true },
    }),
  ]);

  if (!workspace || activeMemberships.length === 0) {
    return { success: true, recipients: 0 };
  }

  const activeUserIds = activeMemberships.map((m) => m.userId);
  const [users, profiles, allSubs] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: activeUserIds } },
      select: { id: true, email: true, firstName: true },
    }),
    prisma.agentProfile.findMany({
      where: { workspaceId, userId: { in: activeUserIds } },
      select: { userId: true, notificationApp: true, notificationEmail: true },
    }),
    prisma.pushSubscription.findMany({
      where: { workspaceId, recipientType: "AGENT", userId: { in: activeUserIds } },
    }),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.userId, p]));
  const subsByUser = new Map();
  for (const sub of allSubs) {
    if (!subsByUser.has(sub.userId)) subsByUser.set(sub.userId, []);
    subsByUser.get(sub.userId).push(sub);
  }

  let title = `${workspace.name} · Mise à jour conversation`;
  let body = `Conversation avec ${customerName || "Client"}`;

  if (eventType === "CONVERSATION_ASSIGNED") {
    title = `Nouvelle conversation attribuée · ${customerName}`;
    body = reason || "Une conversation client vous a été attribuée.";
  } else if (eventType === "CONVERSATION_REASSIGNED") {
    title = `Conversation réattribuée · ${customerName}`;
    body = reason ? `${actorName} vous a réattribué ce dossier (${reason}).` : `${actorName} vous a réattribué ce dossier.`;
  } else if (eventType === "CONVERSATION_SHARED") {
    title = `Conversation partagée · ${customerName}`;
    body = reason || `${actorName} a partagé cette conversation avec vous.`;
  } else if (eventType === "HELP_REQUESTED") {
    title = `Demande d'assistance · ${customerName}`;
    body = reason ? `${actorName} demande de l'aide : « ${reason} »` : `${actorName} demande une intervention sur ce dossier.`;
  } else if (eventType === "CONVERSATION_UNASSIGNED") {
    title = `File d'attente SAV · ${customerName}`;
    body = "Aucune disponibilité immédiate : conversation en attente d'attribution.";
  }

  const targetUrl = `/app/conversations?id=${conversationId}`;
  const fullUrl = `${env.FRONTEND_URL}${targetUrl}`;

  let totalPushSent = 0;
  let totalEmailsSent = 0;

  for (const u of users) {
    const profile = profileMap.get(u.id);
    const allowPush = profile ? profile.notificationApp !== false : true;
    const allowEmail = profile ? profile.notificationEmail !== false : true;
    const userSubs = subsByUser.get(u.id) || [];

    let userPushSent = 0;
    if (allowPush && userSubs.length > 0) {
      const res = await sendWebPushToSubscriptions(userSubs, {
        title,
        body,
        url: targetUrl,
        tag: `zalisk-collab-${conversationId}-${eventType}`,
        icon: "/icons/icon-192x192.png",
      });
      userPushSent = res.sent;
      totalPushSent += res.sent;
    }

    if (userPushSent === 0 && allowEmail && u.email) {
      const throttled = await checkAndSetEmailCooldown(
        `zadesk:notif:collab:${u.id}:${conversationId}:${eventType}`,
        300
      );
      if (!throttled) {
        const emailRes = await sendNotificationAlertEmail({
          to: u.email,
          subject: `[${workspace.name}] ${title}`,
          heading: `Bonjour ${u.firstName || "Conseiller"},`,
          body,
          ctaLabel: "Ouvrir la conversation dans Zalisk",
          ctaUrl: fullUrl,
          workspaceName: workspace.name,
        });
        if (emailRes?.success) totalEmailsSent += 1;
      }
    }
  }

  return { success: true, totalPushSent, totalEmailsSent };
}

/**
 * Processor for NOTIFICATIONS_QUEUE jobs.
 * Enforces strict multi-tenant boundary checks, idempotency, resilient state transitions,
 * and zero secret exposure in logs.
 */
function formatEmailDateFr(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Sends transactional customer ticket emails via Resend (`sendNotificationAlertEmail`).
 * Strictly isolated by workspace, resolves tracking URL directly from PostgreSQL (never stored in Redis),
 * and skips/throttles duplicate rapid public updates.
 */
export async function processTicketCustomerEmailJob(job) {
  const {
    workspaceId,
    ticketId,
    eventType,
    messagePreview = null,
    resolutionSummary = null,
    autoCloseAt = null,
  } = job.data || {};

  if (!workspaceId || !ticketId || !eventType) {
    return { success: false, reason: "MISSING_PARAMS" };
  }

  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId },
    include: {
      workspace: {
        select: {
          id: true,
          name: true,
          slug: true,
          supportPhone: true,
          supportEmail: true,
          openingHours: true,
        },
      },
      recommendedEstablishment: {
        select: { name: true, address: true, city: true, openingHours: true, phone: true },
      },
      selectedEstablishment: {
        select: { name: true, address: true, city: true, openingHours: true, phone: true },
      },
    },
  });

  if (!ticket || !ticket.workspace) {
    return { success: false, reason: "TICKET_NOT_FOUND" };
  }

  const recipient = String(ticket.customerEmail || "").trim();
  if (!recipient) {
    return { success: true, skipped: true, reason: "NO_CUSTOMER_EMAIL" };
  }

  // Cooldown anti-spam for rapid public replies (3 minutes)
  if (eventType === "TICKET_PUBLIC_REPLY") {
    const throttled = await checkAndSetEmailCooldown(
      `zadesk:notif:email:ticket:${ticket.id}:public_reply`,
      180
    );
    if (throttled) {
      return { success: true, skipped: true, reason: "COOLDOWN_ACTIVE" };
    }
  }

  const companyName = ticket.workspace.name || "Service Client";
  const trackingCreds = await ensureTicketTrackingToken(ticket).catch(() => null);
  const baseUrl = String(env.FRONTEND_URL || "http://localhost").replace(/\/$/, "");
  const trackingUrl = trackingCreds?.trackingPath ? `${baseUrl}${trackingCreds.trackingPath}` : null;
  const activeEst = ticket.selectedEstablishment || ticket.recommendedEstablishment || null;
  const ticketMeta =
    ticket.metadata && typeof ticket.metadata === "object" && !Array.isArray(ticket.metadata)
      ? ticket.metadata
      : {};
  const alreadyRated = Boolean(ticketMeta.satisfaction?.score);

  const handlingModeLabel =
    ticket.handlingMode === "IN_AGENCY"
      ? "En agence"
      : ticket.handlingMode === "HYBRID"
      ? "Hybride (distance & agence)"
      : "À distance";
  const statusLabel = CLIENT_STATUS_LABELS[ticket.status] || ticket.status;
  const openedAtLabel = formatEmailDateFr(ticket.createdAt);
  const deadlineText = formatEmailDateFr(autoCloseAt || ticket.autoCloseAt);

  let subject = `[${companyName}] Mise à jour de votre dossier ${ticket.reference}`;
  let eventHeadline = "Mise à jour de votre dossier";
  let introText = `L'équipe ${companyName} a publié une mise à jour sur votre dossier.`;
  let ctaLabel = "Suivre mon dossier";
  let highlightLabel = null;
  let highlightText = null;
  let showQrInEmail = true;
  let showCsatBlock = false;
  let plainTextLines = [];

  if (eventType === "TICKET_CREATED") {
    subject = `[${companyName}] Votre demande est enregistrée — Dossier ${ticket.reference}`;
    eventHeadline = "Votre demande a bien été enregistrée";
    introText =
      "Notre équipe a ouvert un dossier de suivi dédié. Vous pouvez suivre son avancement, envoyer un message ou ajouter des documents à tout moment sans créer de compte.";
    ctaLabel = "Suivre mon dossier";
    showQrInEmail = true;
  } else if (eventType === "TICKET_INFO_REQUESTED") {
    subject = `[${companyName}] Information complémentaire demandée — ${ticket.reference}`;
    eventHeadline = "Une précision est attendue de votre part";
    introText =
      "Notre équipe a besoin d'une information complémentaire pour poursuivre le traitement de votre dossier.";
    ctaLabel = "Répondre sur mon espace de suivi";
    highlightLabel = "Demande de notre équipe";
    highlightText = messagePreview || "Merci de nous transmettre les informations complémentaires demandées.";
    showQrInEmail = false;
    plainTextLines = [highlightText];
  } else if (eventType === "TICKET_AGENCY_INSTRUCTIONS") {
    subject = `[${companyName}] Prise en charge en agence — Dossier ${ticket.reference}`;
    eventHeadline = "Votre prise en charge en agence est prête";
    introText =
      "Présentez simplement votre QR code ou votre référence à l'accueil afin que l'équipe reprenne votre dossier sans que vous ayez à tout réexpliquer.";
    ctaLabel = "Voir mon dossier et mes agences";
    showQrInEmail = true;
  } else if (eventType === "TICKET_RESOLVED") {
    subject = `[${companyName}] Votre dossier ${ticket.reference} est déclaré résolu`;
    eventHeadline = "Votre problème a été déclaré résolu";
    introText =
      "Vérifiez que tout est en ordre : vous pouvez confirmer la résolution en un clic ou contester si le problème persiste pour rouvrir immédiatement ce même dossier.";
    ctaLabel = "Confirmer ou contester la résolution";
    highlightLabel = "Résumé de la résolution";
    highlightText = resolutionSummary || ticket.resolutionSummary || "Votre dossier a été traité par notre équipe.";
    showQrInEmail = false;
    showCsatBlock = false;
    plainTextLines = [highlightText, deadlineText ? `Clôture automatique prévue le ${deadlineText}.` : null].filter(Boolean);
  } else if (eventType === "TICKET_AUTO_CLOSE_REMINDER") {
    subject = `[${companyName}] Rappel avant clôture automatique — Dossier ${ticket.reference}`;
    eventHeadline = "Rappel avant clôture automatique";
    introText =
      "Votre dossier a été déclaré résolu. Si le problème n'est pas entièrement réglé, vous pouvez encore le rouvrir en un clic avant sa clôture automatique.";
    ctaLabel = "Confirmer ou contester maintenant";
    highlightLabel = "Échéance de clôture";
    highlightText = deadlineText
      ? `Sans retour de votre part, ce dossier sera clôturé automatiquement le ${deadlineText}.`
      : "Sans retour de votre part, ce dossier sera prochainement clôturé automatiquement.";
    showQrInEmail = false;
    plainTextLines = [highlightText];
  } else if (eventType === "TICKET_CLOSED") {
    subject = `[${companyName}] Dossier ${ticket.reference} clôturé — Votre avis compte`;
    eventHeadline = "Votre dossier est désormais clôturé";
    introText =
      "Merci d'avoir fait confiance à notre équipe. Vous pouvez consulter l'historique complet à tout moment depuis votre espace de suivi.";
    ctaLabel = "Consulter l'historique du dossier";
    showQrInEmail = false;
    showCsatBlock = !alreadyRated;
  } else {
    subject = `[${companyName}] Nouveau message sur votre dossier ${ticket.reference}`;
    eventHeadline = `Nouveau message de ${companyName}`;
    introText = "Un conseiller a ajouté une mise à jour publique sur votre dossier de suivi.";
    ctaLabel = "Lire et répondre";
    highlightLabel = "Message de notre équipe";
    highlightText = messagePreview || null;
    showQrInEmail = false;
    plainTextLines = [messagePreview].filter(Boolean);
  }

  let qrPngBuffer = null;
  if (showQrInEmail) {
    try {
      qrPngBuffer = generateQrPngBuffer(`zalisk:ticket:${ticket.reference}`, { scale: 6, margin: 3 });
    } catch (qrErr) {
      logger.warn(`[Worker:Notifications] QR PNG generation skipped for ${ticket.reference}: ${qrErr.message}`);
    }
  }

  const emailRes = await sendTicketCustomerEmail({
    to: recipient,
    subject,
    companyName,
    companySupportEmail: ticket.workspace.supportEmail || null,
    companySupportPhone: ticket.workspace.supportPhone || null,
    companyOpeningHours: ticket.workspace.openingHours || null,
    customerName: ticket.customerName || "",
    eventHeadline,
    introText,
    ticketReference: ticket.reference,
    ticketTitle: ticket.title,
    statusLabel,
    handlingModeLabel,
    openedAtLabel,
    highlightLabel,
    highlightText,
    deadlineText: eventType === "TICKET_RESOLVED" ? deadlineText : null,
    agency:
      activeEst && (ticket.handlingMode === "IN_AGENCY" || ticket.handlingMode === "HYBRID" || eventType === "TICKET_AGENCY_INSTRUCTIONS")
        ? activeEst
        : null,
    trackingUrl,
    ctaLabel,
    qrPngBuffer,
    showCsatBlock,
    plainTextLines,
  });

  if (!emailRes.success && emailRes.temporary) {
    if (emailRes.status === 429) {
      throw new RateLimitError(emailRes.error || "Rate limit fournisseur email", emailRes.retryAfterMs || 60000);
    }
    throw new Error(emailRes.error || "Erreur temporaire d'envoi email ticket");
  }

  logger.info(
    `[Worker:Notifications] Email ticket (${eventType}) -> ${maskEmail(recipient)} | ref=${ticket.reference} | success=${Boolean(
      emailRes.success
    )} | simulated=${Boolean(emailRes.data?.simulated)}`
  );

  return {
    success: Boolean(emailRes.success),
    reference: ticket.reference,
    eventType,
    simulated: Boolean(emailRes.data?.simulated),
    providerId: emailRes.data?.id || null,
  };
}

export async function processNotificationJob(job) {
  if (job?.name === NOTIFICATION_JOB_TYPES.CUSTOMER_REPLY_ALERT) {
    return processCustomerReplyAlertJob(job);
  }
  if (job?.name === NOTIFICATION_JOB_TYPES.AGENT_MESSAGE_ALERT) {
    return processAgentMessageAlertJob(job);
  }
  if (job?.name === NOTIFICATION_JOB_TYPES.CONVERSATION_COLLABORATION_ALERT) {
    return processConversationCollaborationAlertJob(job);
  }
  if (job?.name === NOTIFICATION_JOB_TYPES.TICKET_CUSTOMER_EMAIL) {
    return processTicketCustomerEmailJob(job);
  }

  const startTime = Date.now();
  const { workspaceId, invitationId, email, role, invitedById } = job.data;
  const workerInstanceId = `worker-${process.pid}-${Date.now()}`;
  const now = new Date();

  logger.info(`[Worker:Notifications] Début traitement job ${job.id} (${job.name})`, {
    workspaceId,
    invitationId,
    recipient: maskEmail(email),
  });

  // 1. Contrôle multi-tenant strict & lecture préalable
  const invitation = await prisma.workspaceInvitation.findFirst({
    where: {
      id: invitationId,
      workspaceId,
    },
    include: {
      workspace: { select: { id: true, name: true } },
      invitedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  if (!invitation) {
    const crossTenantCheck = await prisma.workspaceInvitation.findUnique({
      where: { id: invitationId },
      select: { workspaceId: true },
    });

    if (crossTenantCheck && crossTenantCheck.workspaceId !== workspaceId) {
      const errorMsg = `[SECURITY_VIOLATION] Tentative d'accès cross-tenant: invitation ${invitationId} appartient à ${crossTenantCheck.workspaceId}, pas à ${workspaceId}`;
      logger.error(errorMsg);
      throw new Error(errorMsg);
    }

    logger.warn(`[Worker:Notifications] Invitation ${invitationId} introuvable pour workspace ${workspaceId}. Job ignoré.`);
    return { success: false, reason: "INVITATION_NOT_FOUND" };
  }

  // 2. CORRECTION 1 — Idempotency Check & Nettoyage d'état si déjà acceptée
  if (invitation.acceptedAt) {
    logger.info(`[Worker:Notifications] L'invitation ${invitationId} a déjà été acceptée.`);
    await cleanupAcceptedInvitationDispatchState({
      invitationId,
      workspaceId,
      invitation,
    });
    return { success: true, reason: "ALREADY_ACCEPTED" };
  }

  // Vérification d'expiration
  if (now > new Date(invitation.expiresAt)) {
    logger.warn(`[Worker:Notifications] L'invitation ${invitationId} a expiré.`);
    try {
      await prisma.workspaceInvitation.updateMany({
        where: { id: invitationId, workspaceId, dispatchStatus: { not: "SENT" } },
        data: {
          dispatchStatus: "FAILED",
          dispatchError: "EXPIRED_BEFORE_DISPATCH",
          dispatchLockedBy: null,
        },
      });
    } catch (_) {}
    return { success: false, reason: "INVITATION_EXPIRED" };
  }

  // Idempotence : si l'invitation a déjà le statut SENT
  if (invitation.dispatchStatus === "SENT") {
    logger.info(`[Worker:Notifications] L'invitation ${invitationId} a déjà le statut SENT.`);
    return { success: true, reason: "ALREADY_SENT", alreadyDispatched: true };
  }

  // 3. Robust Idempotency Check for Retries (AuditLog)
  const existingAudit = await prisma.auditLog.findFirst({
    where: {
      workspaceId,
      entityId: invitationId,
      action: "INVITATION_EMAIL_DISPATCHED",
    },
  });

  if (existingAudit) {
    logger.info(`[Worker:Notifications] Email d'invitation déjà expédié pour ${invitationId} (AuditLog #${existingAudit.id}). Idempotence assurée sans re-dispatch.`);
    try {
      await prisma.workspaceInvitation.updateMany({
        where: { id: invitationId, workspaceId },
        data: { dispatchStatus: "SENT", dispatchLockedBy: null },
      });
    } catch (_) {}
    return {
      success: true,
      invitationId,
      email,
      alreadyDispatched: true,
      auditLogId: existingAudit.id,
      durationMs: Date.now() - startTime,
    };
  }

  // 4. Réservation conditionnelle (SENDING)
  try {
    const lockResult = await prisma.workspaceInvitation.updateMany({
      where: {
        id: invitationId,
        workspaceId,
        acceptedAt: null,
        expiresAt: { gt: now },
        OR: [
          { dispatchStatus: "PENDING" },
          { dispatchStatus: null },
          {
            dispatchStatus: "SENDING",
            dispatchStartedAt: { lt: new Date(Date.now() - 5 * 60 * 1000) },
          },
        ],
      },
      data: {
        dispatchStatus: "SENDING",
        dispatchStartedAt: now,
        dispatchLockedBy: workerInstanceId,
        dispatchAttempts: { increment: 1 },
      },
    });

    if (lockResult.count === 0 && invitation.dispatchStatus === "SENDING" && invitation.dispatchLockedBy !== workerInstanceId) {
      logger.warn(`[Worker:Notifications] Invitation ${invitationId} verrouillée par un autre worker (${invitation.dispatchLockedBy}).`);
      return { success: true, reason: "CONCURRENT_DISPATCH_LOCKED" };
    }
  } catch (_) {}

  // 5. Expédition externe via Zavu
  const inviteLink = `${env.FRONTEND_URL}/invite/${invitation.token}`;
  const inviterName = invitation.invitedBy
    ? `${invitation.invitedBy.firstName} ${invitation.invitedBy.lastName}`.trim()
    : "L'équipe Zadesk";

  const emailRes = await sendInvitationEmail({
    to: email,
    inviterName,
    workspaceName: invitation.workspace?.name || "Zadesk",
    inviteLink,
    role: invitation.role,
  });

  // 6. Gestion des réponses d'échec
  if (!emailRes.success) {
    // 6.1 Quota Zavu (HTTP 429) : échec temporaire avec respect de Retry-After
    if (emailRes.status === 429) {
      const retryAfterMs = emailRes.retryAfterMs || 60000;
      try {
        await prisma.workspaceInvitation.updateMany({
          where: { id: invitationId, workspaceId },
          data: {
            dispatchStatus: "PENDING",
            nextRetryAt: new Date(Date.now() + retryAfterMs),
            dispatchLockedBy: null,
            dispatchError: "[HTTP 429] Quota Zavu atteint",
          },
        });
      } catch (_) {}
      throw new RateLimitError("Quota Zavu atteint (HTTP 429)", retryAfterMs);
    }

    // 6.2 Erreurs permanentes 4xx (hors 429) : échec définitif, pas de retry
    if (emailRes.status >= 400 && emailRes.status < 500) {
      try {
        await prisma.workspaceInvitation.updateMany({
          where: { id: invitationId, workspaceId },
          data: {
            dispatchStatus: "FAILED",
            dispatchLockedBy: null,
            dispatchError: `[Permanent HTTP ${emailRes.status}] ${emailRes.error}`,
          },
        });
      } catch (_) {}
      return {
        success: false,
        reason: "PERMANENT_CLIENT_ERROR",
        status: emailRes.status,
      };
    }

    // 6.3 Erreurs temporaires 5xx ou coupures réseau : retentative avec backoff
    const backoffMs = Math.round(Math.pow(2, (invitation.dispatchAttempts || 1)) * 2000);
    try {
      await prisma.workspaceInvitation.updateMany({
        where: { id: invitationId, workspaceId },
        data: {
          dispatchStatus: "PENDING",
          nextRetryAt: new Date(Date.now() + backoffMs),
          dispatchLockedBy: null,
          dispatchError: `[HTTP ${emailRes.status}] ${emailRes.error}`,
        },
      });
    } catch (_) {}
    throw new Error(`[TransientError] Zavu indisponible (${emailRes.status}): ${emailRes.error}`);
  }

  // 7. CORRECTION 2 — Contrôle explicite de postState après l'envoi
  let postState;
  if (job && job._testPostState !== undefined) {
    postState = job._testPostState;
  } else {
    postState = await prisma.workspaceInvitation.findUnique({
      where: { id: invitationId },
      select: { id: true, acceptedAt: true, dispatchLockedBy: true },
    });
  }

  if (!postState) {
    logger.warn(`[Worker:Notifications] Invitation ${invitationId} introuvable post-envoi (postState null).`);
    try {
      await prisma.workspaceInvitation.updateMany({
        where: { id: invitationId, workspaceId, dispatchLockedBy: workerInstanceId },
        data: { dispatchLockedBy: null },
      });
    } catch (_) {}
    return { success: false, reason: "INVITATION_NOT_FOUND_POST_DISPATCH" };
  }

  let validUserId = null;
  if (invitedById) {
    const userExists = await prisma.user.findUnique({
      where: { id: invitedById },
      select: { id: true },
    });
    if (userExists) validUserId = userExists.id;
  }

  // Cas où l'invitation a été acceptée PENDANT l'appel HTTP Zavu
  if (postState.acceptedAt !== null && postState.acceptedAt !== undefined) {
    logger.info(`[Worker:Notifications] Invitation ${invitationId} acceptée pendant l'envoi externe.`);
    try {
      await prisma.workspaceInvitation.updateMany({
        where: { id: invitationId, workspaceId },
        data: {
          dispatchStatus: "SENT",
          dispatchLockedBy: null,
          dispatchError: null,
        },
      });
    } catch (_) {}

    const auditPost = await prisma.auditLog.create({
      data: {
        workspaceId,
        userId: validUserId,
        action: "INVITATION_EMAIL_DISPATCHED_POST_ACCEPTANCE",
        entityType: "WORKSPACE_INVITATION",
        entityId: invitationId,
        details: {
          recipientEmail: maskEmail(email),
          role: invitation.role,
          sentStatus: emailRes.status,
        },
      },
    });

    triggerAuditRelayAsync(workspaceId);

    return {
      success: true,
      reason: "ACCEPTED_DURING_HTTP_CALL",
      invitationId,
      email,
      auditLogId: auditPost.id,
      durationMs: Date.now() - startTime,
    };
  }

  // 8. Cas nominal standard : enregistrement de l'état SENT et de l'AuditLog
  try {
    await prisma.workspaceInvitation.updateMany({
      where: { id: invitationId, workspaceId },
      data: {
        dispatchStatus: "SENT",
        dispatchLockedBy: null,
        dispatchError: null,
      },
    });
  } catch (_) {}

  const audit = await prisma.auditLog.create({
    data: {
      workspaceId,
      userId: validUserId,
      action: "INVITATION_EMAIL_DISPATCHED",
      entityType: "WORKSPACE_INVITATION",
      entityId: invitationId,
      details: {
        recipientEmail: maskEmail(email),
        role: invitation.role,
        sentStatus: emailRes.status,
      },
    },
  });

  triggerAuditRelayAsync(workspaceId);

  const durationMs = Date.now() - startTime;
  logger.info(`[Worker:Notifications] Email d'invitation traité pour ${maskEmail(email)} en ${durationMs}ms`);

  return {
    success: true,
    invitationId,
    email,
    auditLogId: audit.id,
    durationMs,
  };
}

/**
 * Creates and initializes the Notifications Worker.
 * @returns {Worker}
 */
export function createNotificationWorker(connectionOverrides = {}) {
  const connection = createBullMQConnection("worker-notifications");

  const worker = new Worker(
    QUEUE_NAMES.NOTIFICATIONS,
    processNotificationJob,
    {
      connection,
      prefix: BULLMQ_PREFIX,
      concurrency: 5,
      settings: {
        backoffStrategies: {
          custom: notificationBackoffStrategy,
        },
      },
    }
  );

  worker.on("completed", (job, result) => {
    logger.info(`[Worker:Notifications] Job complété avec succès`, { jobId: job.id, result });
  });

  worker.on("failed", (job, err) => {
    logger.error(`[Worker:Notifications] Job échoué (tentative ${job?.attemptsMade}/${job?.opts?.attempts}): ${err.message}`, err);
  });

  return worker;
}
